import { ApiError, backgroundPage, NetworkUnavailableError } from "./api";
import { batchableRead } from "./batch-reads";
import {
  cachedResourcePaths,
  getMetadata,
  listOperations,
  putCachedResource,
  putMetadata,
  type OfflineScope,
} from "./offline-db";
import type { ApiEnvelope } from "./types";
import { reportQuery } from "./report-periods";
import { loadResourcePages, wantsWholeList } from "./resource-pages";
import { forShop } from "./shop-path";

const PARALLEL = 3;
/** Reads started together that go to the server as one call. */
const TOGETHER = 30;
/** The server gives the details of this many sales or stock movements at once. */
const BULK = 50;
// Per-record details are limited, so a large shop does not download for hours.
const DETAIL_LIMIT = 100;
const PRODUCT_LIMIT = 1000;
const HISTORY_RANGES = ["30", "1", "7", "90", "all"];
const STORAGE_PAGES = 20;
export const DOWNLOAD_STATE = "offline-download";
const SAVED_RECORDS = "offline-download-records";
// The details of a record are read again when its row in a list changed, and all
// of them now and then for changes that a list does not show.
const EVERY_RECORD_AFTER_MS = 4 * 60 * 60_000;

type SavedRecords = { shopId: string; at: number; rows: Record<string, string> };

export type DownloadState = { shopId: string; at: string; complete: boolean };

type Task = {
  path: string;
  /** Set when the screen saves this list under another name. */
  key?: string;
  /** A single record, not a list. */
  single?: boolean;
  every?: boolean;
  /** The record whose details this is. */
  record?: string;
};

type Row = { id?: string; service_order_id?: string };

function shortHash(text: string) {
  let hash = 5381;
  for (let index = 0; index < text.length; index += 1) {
    hash = (Math.imul(hash, 33) ^ text.charCodeAt(index)) >>> 0;
  }
  return `${hash.toString(36)}.${text.length}`;
}

/** What every list says about each record, in short. */
function rowHashes(rows: Map<string, Row[]>) {
  const hashes = new Map<string, string>();
  for (const [, found] of [...rows].sort(([left], [right]) => left.localeCompare(right)))
    for (const row of found)
      if (row.id)
        hashes.set(row.id, shortHash(`${hashes.get(row.id) ?? ""}${JSON.stringify(row)}`));
  return hashes;
}

async function hasUnsentChanges(scope: OfflineScope) {
  return (await listOperations(scope)).some((operation) =>
    ["PENDING", "SYNCING", "FAILED", "BLOCKED"].includes(operation.status),
  );
}

function historyTask(shopId: string, range: string): Task {
  const params = new URLSearchParams({ page_index: "0", page_size: "100" });
  const filters = ["event_type:TRANSACTION"];
  if (range !== "all") {
    const to = new Date();
    const from = new Date(to);
    if (range === "1") from.setHours(0, 0, 0, 0);
    else from.setDate(from.getDate() - Number(range));
    filters.push(`from:${from.toISOString()}`, `to:${to.toISOString()}`);
  }
  filters.push(`shop_id:${shopId}`);
  params.set("filter", filters.join(","));
  return {
    path: `/transaction-history?${params.toString()}`,
    key: `transaction-history:orders:all:${shopId}:${range}:`,
    every: range !== "all",
  };
}

/** The reports as each tab first shows them, saved under the Reports screen's names. */
function reportTasks(shopId: string): Task[] {
  // Without a date range every tab reads the same data.
  const query = reportQuery("day", "", "", shopId);
  const prefix = `reports:v2:${shopId}:${query}`;
  const page = `${query}&page_index=0&page_size=100`;
  return [
    { path: `/reports/sales-summary${query}`, key: `${prefix}:summary`, single: true },
    { path: `/reports/sales-by-day${page}`, key: `${prefix}:days`, every: true },
    { path: `/reports/top-products${page}`, key: `${prefix}:top`, every: true },
  ];
}

function storagePath(shopId: string, page: number) {
  return `/inventory/storage?${new URLSearchParams({
    page_index: String(page),
    page_size: "10",
    shop_id: shopId,
    sort: "product_name:asc",
  })}`;
}

function listTasks(shopId: string): Task[] {
  const shop = encodeURIComponent(shopId);
  const perShop = [
    "/catalog/products?page_index=0&page_size=100",
    "/pos/catalog?page_index=0&page_size=200",
    "/pos/catalog?page_index=0&page_size=500",
    "/inventory/stock-conversion-rules",
  ].map((path) => ({ path: forShop(path, shopId) }));
  const shared = [
    "/catalog/attributes?page_index=0&page_size=100",
    "/catalog/brands?page_index=0&page_size=200",
    "/catalog/categories?page_index=0&page_size=200",
    "/catalog/products?page_index=0&page_size=100",
    "/customers?page_index=0&page_size=500",
    "/inventory/locations?page_index=0&page_size=100",
    "/inventory/locations?page_index=0&page_size=200",
    "/payment-type-categories",
    "/payment-types",
    "/payment-types?active_only=true",
    "/pricing/price-lists?page_index=0&page_size=100",
    "/promotions?page_index=0&page_size=100",
    "/promotions?page_index=0&page_size=100&filter=is_active:true",
    "/repairs/devices?page_index=0&page_size=200",
    "/roles",
    "/services/catalog?page_index=0&page_size=100",
    "/services/catalog?page_index=0&page_size=100&filter=is_active:true",
    "/services/forms/definitions?page_index=0&page_size=200&filter=is_active:true",
    "/services/forms/definitions?page_index=0&page_size=200&filter=service_type:REPAIR",
    "/shops?page_index=0&page_size=100",
    "/unit-conversions?page_index=0&page_size=100",
    "/units?page_index=0&page_size=100",
    "/users?page=1&page_size=100",
  ].map((path) => ({ path }));
  return [
    ...shared,
    ...perShop,
    { path: `/shops/${shopId}/deliveries?page_index=0&page_size=100` },
    { path: `/inventory/assets?page_index=0&page_size=500&shop_id=${shop}` },
    { path: `/inventory/storage?page_index=0&page_size=500&shop_id=${shop}` },
    { path: `/inventory/movements?page_index=0&page_size=200&shop_id=${shop}` },
    { path: `/inventory/stock-conversions?shop_id=${shop}&page_index=0&page_size=100` },
    { path: `/repairs/orders?page_index=0&page_size=100&filter=shop_id:${shop}` },
    { path: `/repairs/presets?shop_id=${shop}&preset_type=ISSUE&page_index=0&page_size=200` },
    { path: `/repairs/presets?shop_id=${shop}&preset_type=CONDITION&page_index=0&page_size=200` },
    ...HISTORY_RANGES.map((range) => historyTask(shopId, range)),
    ...reportTasks(shopId),
  ];
}

function detailTasks(shopId: string, rows: Map<string, Row[]>): Task[] {
  const of = (test: (path: string) => boolean) =>
    [...rows].filter(([path]) => test(path)).flatMap(([, found]) => found);
  const ids = (found: Row[], limit: number) =>
    [...new Set(found.flatMap((row) => (row.id ? [row.id] : [])))].slice(0, limit);
  const tasks: Task[] = [];
  for (const id of ids(
    of((path) => path.startsWith("/catalog/products?")),
    PRODUCT_LIMIT,
  ))
    tasks.push({ path: `/catalog/products/${id}/variants?page_index=0&page_size=100`, record: id });
  for (const id of ids(
    of((path) => path.startsWith("/pricing/price-lists?")),
    DETAIL_LIMIT,
  )) {
    const path = `/pricing/price-lists/${id}/prices?page_index=0&page_size=200`;
    tasks.push({ path, record: id }, { path: forShop(path, shopId), record: id });
  }
  for (const id of ids(
    of((path) => path.startsWith("/promotions?")),
    DETAIL_LIMIT,
  ))
    for (const part of ["codes", "products"])
      tasks.push({ path: `/promotions/${id}/${part}?page_index=0&page_size=100`, record: id });
  const repairs = of((path) => path.startsWith("/repairs/orders?")).slice(0, DETAIL_LIMIT);
  for (const repair of repairs) {
    for (const part of [
      "approvals",
      "diagnostics",
      "images",
      "parts",
      "payments",
      "warranties",
      "work-items",
    ])
      tasks.push({
        path: `/repairs/orders/${repair.id}/${part}?page_index=0&page_size=100`,
        record: repair.id,
      });
    if (repair.service_order_id)
      tasks.push({
        path: `/services/orders/${repair.service_order_id}/items?page_index=0&page_size=100`,
        record: repair.id,
      });
  }
  for (const id of ids(
    of((path) => path.startsWith("/transaction-history?")),
    DETAIL_LIMIT,
  )) {
    tasks.push({
      path: `/transaction-history/${id}`,
      key: `transaction-history-detail:${id}`,
      single: true,
      record: id,
    });
    tasks.push({ path: `/invoices/${id}`, single: true, record: id });
  }
  for (const id of ids(
    of((path) => path.startsWith("/customers?")),
    PRODUCT_LIMIT,
  ))
    tasks.push({ path: `/customers/${encodeURIComponent(id)}`, single: true, record: id });
  for (const id of ids(
    of((path) => path.startsWith("/inventory/movements?")),
    DETAIL_LIMIT,
  ))
    tasks.push({
      path: `/inventory/movements/${id}`,
      key: `stock-movement-detail:${id}`,
      single: true,
      record: id,
    });
  return tasks;
}

/**
 * Saves what the screens read, so they also open for records that nobody has
 * looked at on this device. Returns false when something could not be saved.
 */
export async function downloadShopData(
  scope: OfflineScope,
  shopId: string,
  onProgress: (done: number, total: number) => void = () => undefined,
) {
  // Saved lists include changes that are not sent yet. The server's copy does
  // not, so it must not replace them.
  if (await hasUnsentChanges(scope)) return null;
  const rows = new Map<string, Row[]>();
  let complete = true;
  let done = 0;
  let total = 0;
  let stopped = false;
  // Several screens save the same list under different names.
  const reads = new Map<string, Promise<ApiEnvelope<unknown>>>();
  function readOnce<T>(path: string) {
    let pending = reads.get(path);
    if (!pending) {
      pending = backgroundPage<unknown>(path);
      reads.set(path, pending);
    }
    return pending as Promise<ApiEnvelope<T>>;
  }

  async function save(task: Task) {
    try {
      const all = !task.single && (task.every || wantsWholeList(task.path));
      const response = await loadResourcePages<Row>(task.path, all, readOnce);
      if (await hasUnsentChanges(scope)) {
        stopped = true;
        return false;
      }
      await putCachedResource(scope, task.key ?? task.path, response.data, response.meta);
      if (!task.single && Array.isArray(response.data)) rows.set(task.path, response.data);
      return true;
    } catch (error) {
      if (error instanceof NetworkUnavailableError) throw error;
      // A list this account may not read, or a record without one, is not missing.
      if (!(error instanceof ApiError) || ![400, 403, 404].includes(error.status)) {
        complete = false;
        return false;
      }
      return true;
    } finally {
      done += 1;
      onProgress(done, total);
    }
  }
  async function run(tasks: Task[], onSaved: (task: Task) => void = () => undefined) {
    total += tasks.length;
    const finish = async (task: Task) => {
      if ((await save(task)) && task.record) onSaved(task);
    };
    const grouped = tasks.filter((task) => batchableRead(task.path));
    for (let start = 0; start < grouped.length && !stopped; start += TOGETHER)
      await Promise.all(grouped.slice(start, start + TOGETHER).map(finish));
    const single = tasks.filter((task) => !batchableRead(task.path));
    let next = 0;
    await Promise.all(
      Array.from({ length: PARALLEL }, async () => {
        while (!stopped && next < single.length) await finish(single[next++]);
      }),
    );
  }

  /**
   * Saves many records from few answers. Returns the records that still have to
   * be read one by one: an older server, or a record outside the answer.
   */
  async function saveMany(
    tasks: Task[],
    address: (ids: string[]) => string,
    idOf: (item: Record<string, unknown>) => unknown,
    onSaved: (task: Task) => void,
    size = BULK,
  ) {
    const left: Task[] = [];
    for (let start = 0; start < tasks.length && !stopped; start += size) {
      const group = tasks.slice(start, start + size);
      const found = new Map<unknown, unknown>();
      try {
        const answer = await backgroundPage<Record<string, unknown>[]>(
          address(group.map((task) => task.record!)),
        );
        for (const item of answer.data ?? []) found.set(idOf(item), item);
      } catch (error) {
        if (error instanceof NetworkUnavailableError) throw error;
      }
      if (await hasUnsentChanges(scope)) stopped = true;
      if (stopped) break;
      for (const task of group) {
        const item = found.get(task.record);
        if (!item) {
          left.push(task);
          continue;
        }
        await putCachedResource(scope, task.key ?? task.path, item, {});
        total += 1;
        done += 1;
        onProgress(done, total);
        onSaved(task);
      }
    }
    return left;
  }

  await run(listTasks(shopId));
  reads.clear();

  const previous = await getMetadata<SavedRecords>(scope, SAVED_RECORDS).catch(() => null);
  const known =
    previous?.shopId === shopId && Date.now() - previous.at < EVERY_RECORD_AFTER_MS
      ? previous
      : { shopId, at: Date.now(), rows: {} };
  const hashes = rowHashes(rows);
  // A corrected sale removes saved details that are no longer right.
  const saved = await cachedResourcePaths(scope).catch(() => new Set<string>());
  const current: Record<string, string> = {};
  const changed = detailTasks(shopId, rows).filter((task) => {
    const hash = hashes.get(task.record ?? "");
    const unchanged = hash && known.rows[task.path] === hash && saved.has(task.key ?? task.path);
    if (!unchanged) return true;
    current[task.path] = hash;
    return false;
  });
  const onSaved = (task: Task) => {
    const hash = hashes.get(task.record ?? "");
    if (hash) current[task.path] = hash;
    reads.delete(task.path);
  };
  const starting = (prefix: string) => changed.filter((task) => task.path.startsWith(prefix));
  const sales = starting("/transaction-history/");
  const movements = starting("/inventory/movements/");
  const invoices = starting("/invoices/");
  const customers = starting("/customers/");
  const inBulk = new Set([...sales, ...movements, ...invoices, ...customers]);
  try {
    const left = [
      ...(await saveMany(
        sales,
        (ids) => `/transaction-history-details?ids=${ids.join(",")}`,
        (item) => (item.entry as Row | undefined)?.id,
        onSaved,
      )),
      ...(await saveMany(
        movements,
        (ids) => `/inventory/movement-details?ids=${ids.join(",")}`,
        (item) => (item.movement as Row | undefined)?.id,
        onSaved,
      )),
      // A row of the invoice list is the whole invoice.
      ...(await saveMany(
        invoices,
        () => `/invoices?page_index=0&page_size=500&filter=shop_id:${encodeURIComponent(shopId)}`,
        (item) => item.id,
        onSaved,
        Math.max(1, invoices.length),
      )),
    ];
    // A row of the customer list holds everything the customer's own page reads.
    const customerRows = new Map(
      [...rows]
        .filter(([path]) => path.startsWith("/customers?"))
        .flatMap(([, found]) => found.map((row) => [row.id, row] as const)),
    );
    for (const task of customers) {
      await putCachedResource(scope, task.path, customerRows.get(task.record), {});
      total += 1;
      done += 1;
      onProgress(done, total);
      onSaved(task);
    }
    await run([...changed.filter((task) => !inBulk.has(task)), ...left], onSaved);
  } finally {
    // Also after a lost connection, so the next attempt continues from here.
    await putMetadata(scope, SAVED_RECORDS, { ...known, rows: current }).catch(() => undefined);
  }
  // The storage table is read one page at a time.
  for (let page = 0; page < STORAGE_PAGES && !stopped; page++) {
    const path = storagePath(shopId, page);
    total += 1;
    await save({ path });
    if ((rows.get(path)?.length ?? 0) < 10) break;
  }
  if (stopped) return null;
  const state: DownloadState = { shopId, at: new Date().toISOString(), complete };
  await putMetadata(scope, DOWNLOAD_STATE, state);
  return state;
}
