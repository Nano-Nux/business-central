/**
 * One saved copy of a shop's products, variants, POS rows, stock rows and unique
 * stock items. Every screen that reads one of those lists is answered from this
 * copy, so a table needs one call instead of one call for each screen or row.
 *
 * The server keeps deciding what is current: a check sends the fingerprint of the
 * saved copy and receives a short "not changed" answer. Changes that are still
 * waiting to be sent are added on top of the copy and never written into it.
 *
 * An older server has no shared list; the separate calls are then used.
 */
import {
  getCachedResource,
  isIndexedDbAvailable,
  listOperations,
  putCachedResource,
  readUnsent,
  type OfflineOperation,
  type OfflineScope,
} from "./offline-db";
import type {
  ApiEnvelope,
  CatalogImage,
  Product,
  Session,
  StockAsset,
  StorageItem,
  Variant,
} from "./types";

type Row = { id: string };
type PosRow = Row & {
  product_id?: string;
  quantity_on_hand?: string;
  price?: string;
  images?: CatalogImage[];
};

export type SharedData = {
  products: Product[];
  variants: Variant[];
  pos: PosRow[];
  storage: StorageItem[];
  assets: StockAsset[];
};

type SharedPage = SharedData & { fingerprint: string };
type Saved = { pages: SharedPage[] };
type Fetch = <T>(path: string) => Promise<ApiEnvelope<T>>;

const SECTIONS = ["products", "variants", "pos", "storage", "assets"] as const;
/** The server's largest page. */
const PAGE_SIZE = 500;
const PARALLEL_PAGES = 4;
/** A server without the shared list is asked again after this long. */
const RETRY_UNSUPPORTED_MS = 10 * 60_000;

type State = {
  data: SharedData;
  pages: SharedPage[];
  checkedAt: number;
  generation: number;
};

const states = new Map<string, State>();
const checks = new Map<string, { generation: number; done: Promise<State | null> }>();
let generation = 0;
let unsupportedUntil = 0;
/** Until then changes are announced, so a saved copy stays good without asking. */
let watchedUntil = 0;

/** The next read asks the server again, for example after this device saved something. */
export function invalidateSharedCatalog() {
  generation += 1;
}

export function watchSharedCatalog(until: number) {
  watchedUntil = until;
}

export function resetSharedCatalog() {
  watchedUntil = 0;
  states.clear();
  checks.clear();
  generation = 0;
  unsupportedUntil = 0;
}

if (typeof window !== "undefined" && window.addEventListener) {
  window.addEventListener("bc-resource-refresh", invalidateSharedCatalog);
  window.addEventListener("online", invalidateSharedCatalog);
}

type Request =
  | { kind: "products" | "pos" | "assets" | "storage"; shop: string; query: URLSearchParams }
  | { kind: "variants"; productId: string; query: URLSearchParams };

const PAGING = ["page_index", "page_size"];
const LISTS: Record<string, { kind: "products" | "pos" | "assets" | "storage"; also: string[] }> = {
  "/catalog/products": { kind: "products", also: [] },
  "/pos/catalog": { kind: "pos", also: [] },
  "/inventory/assets": { kind: "assets", also: [] },
  "/inventory/storage": { kind: "storage", also: ["query", "filter", "sort"] },
};

/** Which part of the shared copy answers a path, or null when the server must. */
export function sharedRequest(path: string): Request | null {
  const url = new URL(path, "http://resource.local");
  const names = [...url.searchParams.keys()];
  const only = (allowed: string[]) => names.every((name) => allowed.includes(name));
  const list = LISTS[url.pathname];
  if (list) {
    if (!only([...PAGING, "shop_id", ...list.also])) return null;
    return { kind: list.kind, shop: url.searchParams.get("shop_id") ?? "", query: url.searchParams };
  }
  const variants = url.pathname.match(/^\/catalog\/products\/([^/]+)\/variants$/);
  if (variants && only(PAGING))
    return { kind: "variants", productId: variants[1], query: url.searchParams };
  return null;
}

function session() {
  try {
    return JSON.parse(localStorage.getItem("bc.session") ?? "null") as Session | null;
  } catch {
    return null;
  }
}

function currentScope(): OfflineScope | null {
  const user = session()?.user;
  return user?.merchant_id && user.membership_id
    ? { merchantId: user.merchant_id, membershipId: user.membership_id }
    : null;
}

function currentShop() {
  const assigned = session()?.user?.shop_id;
  if (assigned) return assigned;
  try {
    return localStorage.getItem("bc.current-shop") ?? "";
  } catch {
    return "";
  }
}

const savedName = (shop: string) => `shared-catalog:${shop}`;
const stateKey = (scope: OfflineScope, shop: string) =>
  `${scope.merchantId}:${scope.membershipId}:${shop}`;

function joined(pages: SharedPage[]): SharedData {
  const data = {} as SharedData;
  for (const section of SECTIONS) {
    // A row added while the pages are read can push another row onto two pages.
    const rows = new Map<string, Row>();
    for (const page of pages) for (const row of page[section] ?? []) rows.set(row.id, row);
    (data[section] as Row[]) = [...rows.values()];
  }
  return data;
}

async function savedState(scope: OfflineScope, shop: string): Promise<State | null> {
  const known = states.get(stateKey(scope, shop));
  if (known) return known;
  if (!isIndexedDbAvailable()) return null;
  const saved = await getCachedResource<Saved>(scope, savedName(shop)).catch(() => null);
  if (!saved?.data?.pages?.length) return null;
  return {
    data: joined(saved.data.pages),
    pages: saved.data.pages,
    checkedAt: 0,
    generation: -1,
  };
}

class Unsupported extends Error {}

async function readPage(
  fetch: Fetch,
  shop: string,
  index: number,
  previous: SharedPage | undefined,
) {
  const query = new URLSearchParams({ page_index: String(index), page_size: String(PAGE_SIZE) });
  if (shop) query.set("shop_id", shop);
  if (previous) query.set("fingerprint", previous.fingerprint);
  const response = await fetch<SharedPage & { not_modified?: boolean }>(
    `/catalog/shared-list?${query}`,
  );
  const answer = response?.data;
  const pages = (response?.meta as { total_pages?: number } | undefined)?.total_pages ?? 1;
  if (answer?.not_modified && previous) return { page: previous, pages, changed: false };
  if (typeof answer?.fingerprint !== "string" || !SECTIONS.every((s) => Array.isArray(answer[s])))
    throw new Unsupported();
  return { page: answer as SharedPage, pages, changed: true };
}

async function check(scope: OfflineScope, shop: string, fetch: Fetch): Promise<State | null> {
  const startedAt = generation;
  const before = await savedState(scope, shop);
  const first = await readPage(fetch, shop, 0, before?.pages[0]);
  const results = [first];
  for (let start = 1; start < first.pages; start += PARALLEL_PAGES) {
    const indexes = Array.from(
      { length: Math.min(PARALLEL_PAGES, first.pages - start) },
      (_, offset) => start + offset,
    );
    results.push(
      ...(await Promise.all(
        indexes.map((index) => readPage(fetch, shop, index, before?.pages[index])),
      )),
    );
  }
  const changed =
    results.some((result) => result.changed) || results.length !== (before?.pages.length ?? 0);
  const pages = results.map((result) => result.page);
  const state: State = {
    pages,
    data: changed || !before ? joined(pages) : before.data,
    checkedAt: Date.now(),
    generation: startedAt,
  };
  states.set(stateKey(scope, shop), state);
  if (changed && isIndexedDbAvailable())
    await putCachedResource<Saved>(scope, savedName(shop), { pages }).catch(() => undefined);
  return state;
}

/** The saved copy, checked with the server unless that happened a moment ago. */
async function current(scope: OfflineScope, shop: string, fetch: Fetch, maxAge: number) {
  const key = stateKey(scope, shop);
  const state = states.get(key);
  const allowed = Date.now() < watchedUntil ? Math.max(maxAge, 5 * 60_000) : maxAge;
  if (state && state.generation === generation && Date.now() - state.checkedAt < allowed)
    return state;
  let running = checks.get(key);
  if (!running || running.generation !== generation) {
    const done = check(scope, shop, fetch).finally(() => {
      if (checks.get(key)?.done === done) checks.delete(key);
    });
    running = { generation, done };
    checks.set(key, running);
  }
  return running.done;
}

const WAITING = ["PENDING", "SYNCING", "FAILED", "BLOCKED"];

/** Shows changes of this device that the server has not received yet. */
export function withUnsent(
  data: SharedData,
  shop: string,
  operations: OfflineOperation[],
  entities: Array<{ entityType: string; entityId: string; payload: unknown }> = [],
): SharedData {
  const waiting = operations.filter((operation) => WAITING.includes(operation.status));
  if (!waiting.length) return data;
  let { products, variants, pos, storage } = data;
  const merge = <T extends Row>(rows: T[], id: string, change: object) =>
    rows.map((row) => (row.id === id ? { ...row, ...change } : row));
  const without = <T extends Row>(rows: T[], id: string) => rows.filter((row) => row.id !== id);
  const listed = (productId: unknown) => products.some((product) => product.id === productId);
  for (const operation of waiting) {
    const { entityType, entityId: id, operationType } = operation;
    const payload = operation.payload as Record<string, unknown>;
    if (entityType === "CATALOG_PRODUCT") {
      if (operationType === "DELETE") {
        products = without(products, id);
        variants = variants.filter((row) => row.product_id !== id);
        pos = pos.filter((row) => row.product_id !== id);
        storage = storage.filter((row) => row.product_id !== id);
      } else if (operationType === "UPDATE") products = merge(products, id, payload);
      else {
        const { shop_id: owner, ...fields } = payload;
        if (!shop || !owner || owner === shop)
          products = [...without(products, id), { ...fields, id, category_names: [] } as never];
      }
    } else if (entityType === "CATALOG_VARIANT") {
      if (operationType === "DELETE") {
        variants = without(variants, id);
        pos = without(pos, id);
        storage = without(storage, id);
      } else if (operationType === "UPDATE") {
        variants = merge(variants, id, payload);
        pos = merge(pos, id, payload);
      } else if (listed(payload.product_id)) {
        const sku = String(payload.sku ?? "").trim() || `OPT-${id.replaceAll("-", "")}`;
        const row = { ...payload, id, sku } as never;
        variants = [...without(variants, id), row];
        pos = [...without(pos, id), row];
      }
    } else if (entityType === "PRODUCT_PRICE") {
      pos = pos.map((row) =>
        row.id === payload.variant_id
          ? {
              ...row,
              price: operationType === "DELETE" ? undefined : String(payload.amount),
            }
          : row,
      );
    } else if (entityType === "STOCK_RECEIPT" && operation.shopId === shop) {
      // Storage adds pending stock itself and marks it as pending.
      pos = pos.map((row) =>
        row.id === payload.variant_id
          ? {
              ...row,
              quantity_on_hand: (
                Number(row.quantity_on_hand || 0) + Number(payload.quantity || 0)
              ).toFixed(3),
            }
          : row,
      );
    } else if (entityType === "CATALOG_IMAGE") {
      const entity = entities.find(
        (item) => item.entityType === entityType && item.entityId === id,
      );
      const image = entity?.payload as (CatalogImage & { is_deleted?: boolean }) | undefined;
      if (!image) continue;
      const apply = <T extends Row & { images?: CatalogImage[] }>(rows: T[], owner?: string) =>
        owner
          ? merge(rows, owner, { images: image.is_deleted ? [] : [image] } as Partial<T>)
          : rows;
      products = apply(products, image.product_id);
      variants = apply(variants, image.variant_id);
      pos = apply(pos, image.variant_id);
    }
  }
  return { ...data, products, variants, pos, storage };
}

function filterPairs(raw: string) {
  const filters = new Map<string, string>();
  for (const part of raw.split(/[,;]/)) {
    const at = part.includes("=") ? part.indexOf("=") : part.indexOf(":");
    const name = part.slice(0, at).trim().toLowerCase();
    if (at > 0 && name) filters.set(name, part.slice(at + 1).trim());
  }
  return filters;
}

const STORAGE_FIELDS = [
  "catalog",
  "product_name",
  "variant_name",
  "brand",
  "unit",
  "stock_count",
  "sell_price",
  "original_price",
  "profit",
  "expired_date",
  "manufacture_date",
] as const;
const NUMBERS = ["stock_count", "sell_price", "original_price", "profit"];

function storageValue(item: StorageItem, field: (typeof STORAGE_FIELDS)[number]) {
  const value = item[field] ?? "";
  return field.endsWith("_date") ? value.slice(0, 10) : value;
}

/** Sorts, searches and filters stock rows as the server does. */
export function storageRows(rows: StorageItem[], query: URLSearchParams) {
  const [key, direction] = (query.get("sort") ?? "").trim().toLowerCase().split(":");
  const field = STORAGE_FIELDS.find((name) => name === key);
  const search = (query.get("query") ?? "").trim().toLowerCase();
  const filters = filterPairs(query.get("filter") ?? "");
  let result = rows.filter((item) => {
    const values = new Map<string, string>(
      STORAGE_FIELDS.map((name) => [name, storageValue(item, name).toLowerCase()]),
    );
    if (search && ![...values.values()].some((value) => value.includes(search))) return false;
    for (const [name, wanted] of filters) {
      const value = values.get(name);
      if (value !== undefined && !value.includes(wanted.toLowerCase())) return false;
    }
    return true;
  });
  if (field) {
    const sign = direction === "desc" ? -1 : 1;
    result = [...result].sort((left, right) => {
      const a = storageValue(left, field);
      const b = storageValue(right, field);
      if (NUMBERS.includes(field) && a !== "" && b !== "") return sign * (Number(a) - Number(b));
      const x = a.toLowerCase();
      const y = b.toLowerCase();
      return x === y ? 0 : sign * (x < y ? -1 : 1);
    });
  }
  return result;
}

function pageOf<T>(rows: T[], query: URLSearchParams) {
  const index = Math.max(0, Number(query.get("page_index") ?? 0) || 0);
  const wanted = Number(query.get("page_size") ?? 0) || 0;
  const size = wanted < 1 ? 10 : Math.min(wanted, PAGE_SIZE);
  return {
    data: rows.slice(index * size, (index + 1) * size),
    meta: {
      page_index: index,
      page_size: size,
      total: rows.length,
      total_pages: Math.ceil(rows.length / size),
    },
  };
}

async function answer<T>(
  scope: OfflineScope,
  shop: string,
  state: State,
  request: Request,
): Promise<ApiEnvelope<T> | null> {
  // The saved projections are only read while something waits to be sent.
  const waiting =
    isIndexedDbAvailable() &&
    (await listOperations(scope).catch(() => [])).some((item) => WAITING.includes(item.status));
  const unsent = waiting ? await readUnsent(scope).catch(() => null) : null;
  const data = unsent
    ? withUnsent(state.data, shop, unsent.operations, unsent.entities)
    : state.data;
  let rows: unknown[];
  if (request.kind === "variants") {
    // A product of another shop's list is not in this copy.
    if (!data.products.some((product) => product.id === request.productId)) return null;
    rows = data.variants.filter((variant) => variant.product_id === request.productId);
  } else if (request.kind === "storage") rows = storageRows(data.storage, request.query);
  else rows = data[request.kind];
  return pageOf(rows, request.query) as unknown as ApiEnvelope<T>;
}

/**
 * Answers a list from the shared copy, or null when the path or the server does
 * not support it and the caller has to use the separate call.
 */
export async function readShared<T>(
  path: string,
  fetch: Fetch,
  maxAge: number,
): Promise<ApiEnvelope<T> | null> {
  const request = sharedRequest(path);
  const scope = request && currentScope();
  if (!request || !scope || Date.now() < unsupportedUntil) return null;
  const shop = request.kind === "variants" ? currentShop() : request.shop;
  try {
    const state = await current(scope, shop, fetch, maxAge);
    return state ? await answer<T>(scope, shop, state, request) : null;
  } catch (error) {
    if (error instanceof Error && error.name === "NetworkUnavailableError") throw error;
    const status = (error as { status?: number }).status;
    if (error instanceof Unsupported || status === 404 || status === 405) {
      unsupportedUntil = Date.now() + RETRY_UNSUPPORTED_MS;
    }
    // The separate call answers, or reports why it cannot.
    return null;
  }
}

/** The answer from the saved copy alone, for a list this device never saved by itself. */
export async function readSavedShared<T>(path: string): Promise<ApiEnvelope<T> | null> {
  const request = sharedRequest(path);
  const scope = request && currentScope();
  if (!request || !scope) return null;
  const shop = request.kind === "variants" ? currentShop() : request.shop;
  const state = await savedState(scope, shop).catch(() => null);
  return state ? answer<T>(scope, shop, state, request) : null;
}
