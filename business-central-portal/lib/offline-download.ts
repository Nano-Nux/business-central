import { apiPage, ApiError, NetworkUnavailableError } from "./api";
import { listOperations, putCachedResource, putMetadata, type OfflineScope } from "./offline-db";
import { reportQuery } from "./report-periods";
import { loadResourcePages, wantsWholeList } from "./resource-pages";
import { forShop } from "./shop-path";

const PARALLEL = 4;
// Per-record details are limited, so a large shop does not download for hours.
const DETAIL_LIMIT = 100;
const PRODUCT_LIMIT = 1000;
const HISTORY_RANGES = ["30", "1", "7", "90", "all"];
const STORAGE_PAGES = 20;
export const DOWNLOAD_STATE = "offline-download";

export type DownloadState = { shopId: string; at: string; complete: boolean };

type Task = {
  path: string;
  /** Set when the screen saves this list under another name. */
  key?: string;
  /** A single record, not a list. */
  single?: boolean;
  every?: boolean;
};

type Row = { id?: string; service_order_id?: string };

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
    tasks.push({ path: `/catalog/products/${id}/variants?page_index=0&page_size=100` });
  for (const id of ids(
    of((path) => path.startsWith("/pricing/price-lists?")),
    DETAIL_LIMIT,
  )) {
    const path = `/pricing/price-lists/${id}/prices?page_index=0&page_size=200`;
    tasks.push({ path }, { path: forShop(path, shopId) });
  }
  for (const id of ids(
    of((path) => path.startsWith("/promotions?")),
    DETAIL_LIMIT,
  ))
    for (const part of ["codes", "products"])
      tasks.push({ path: `/promotions/${id}/${part}?page_index=0&page_size=100` });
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
      tasks.push({ path: `/repairs/orders/${repair.id}/${part}?page_index=0&page_size=100` });
    if (repair.service_order_id)
      tasks.push({
        path: `/services/orders/${repair.service_order_id}/items?page_index=0&page_size=100`,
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
    });
    tasks.push({ path: `/invoices/${id}`, single: true });
  }
  for (const id of ids(
    of((path) => path.startsWith("/customers?")),
    PRODUCT_LIMIT,
  ))
    tasks.push({ path: `/customers/${encodeURIComponent(id)}`, single: true });
  for (const id of ids(
    of((path) => path.startsWith("/inventory/movements?")),
    DETAIL_LIMIT,
  ))
    tasks.push({
      path: `/inventory/movements/${id}`,
      key: `stock-movement-detail:${id}`,
      single: true,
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

  async function save(task: Task) {
    try {
      const all = !task.single && (task.every || wantsWholeList(task.path));
      const response = await loadResourcePages<Row>(task.path, all, apiPage);
      if (await hasUnsentChanges(scope)) {
        stopped = true;
        return;
      }
      await putCachedResource(scope, task.key ?? task.path, response.data, response.meta);
      if (!task.single && Array.isArray(response.data)) rows.set(task.path, response.data);
    } catch (error) {
      if (error instanceof NetworkUnavailableError) throw error;
      // A list this account may not read, or a record without one, is not missing.
      if (!(error instanceof ApiError) || ![400, 403, 404].includes(error.status)) complete = false;
    } finally {
      done += 1;
      onProgress(done, total);
    }
  }
  async function run(tasks: Task[]) {
    total += tasks.length;
    let next = 0;
    await Promise.all(
      Array.from({ length: PARALLEL }, async () => {
        while (!stopped && next < tasks.length) await save(tasks[next++]);
      }),
    );
  }

  await run(listTasks(shopId));
  await run(detailTasks(shopId, rows));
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
