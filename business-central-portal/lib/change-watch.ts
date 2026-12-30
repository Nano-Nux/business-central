/**
 * Asks the server which data sets changed, and tells the screens to read only
 * those again, so that what other devices do appears within about 20 seconds.
 * It asks while the app is visible and online, when the person returns to it,
 * after this device saved something and before a payment.
 */
import { apiPage } from "./api";
import { usingFullyOfflineNativeDatabase } from "./native-database";
import { invalidateSharedCatalog, watchSharedCatalog } from "./shared-catalog";
import { invalidateSharedLists, watchSharedLists } from "./shared-lists";

export const CHECK_EVERY_MS = 20_000;
/** Saves made together lead to one check. */
const AFTER_SAVE_MS = 1_500;
/** A server without this check is asked again after this long. */
const RETRY_UNSUPPORTED_MS = 10 * 60_000;

export type DataSet =
  "catalog" | "stock" | "history" | "lists" | "customers" | "sales" | "repairs";

const PATH_SETS: Array<[RegExp, DataSet[]]> = [
  [/^\/(catalog\/products|pos\/catalog|inventory\/storage|inventory\/assets)/, ["catalog", "stock"]],
  [/^\/pricing\/price-lists\/[^/]+\/prices/, ["lists", "catalog"]],
  [/^\/inventory\/(movements|stock-conversions)/, ["history"]],
  [/^\/(transaction-history|invoices|reports)/, ["sales", "history"]],
  [/^\/customers/, ["customers"]],
  [/^\/(repairs\/orders|repairs\/devices|services\/orders)/, ["repairs"]],
  [
    /^\/(catalog|units|unit-conversions|pricing|promotions|payment-type|shops|users|roles|deliveries|custom-themes|repairs\/presets|services\/catalog|services\/forms|inventory\/locations|inventory\/stock-conversion-rules)/,
    ["lists"],
  ],
];

/** The data sets a list shows. */
export function setsOfPath(path: string): DataSet[] {
  return PATH_SETS.find(([pattern]) => pattern.test(path))?.[1] ?? [];
}

let known: { account: string; versions: Record<string, string> } | null = null;
let checking: Promise<void> | null = null;
let unsupportedUntil = 0;

export function resetChangeWatch() {
  known = null;
  checking = null;
  unsupportedUntil = 0;
}

async function check(account: string) {
  try {
    const versions = (await apiPage<{ versions?: Record<string, string> }>("/changes")).data
      ?.versions;
    if (!versions) {
      unsupportedUntil = Date.now() + RETRY_UNSUPPORTED_MS;
      return;
    }
    const before = known?.account === account ? known.versions : null;
    known = { account, versions };
    // While the answers keep coming, the saved copy needs no check of its own.
    watchSharedCatalog(Date.now() + CHECK_EVERY_MS * 2);
    watchSharedLists(Date.now() + CHECK_EVERY_MS * 2);
    if (!before) {
      invalidateSharedCatalog();
      invalidateSharedLists();
      return;
    }
    const sets = Object.keys(versions).filter((set) => versions[set] !== before[set]) as DataSet[];
    if (!sets.length) return;
    if (sets.includes("catalog") || sets.includes("stock")) invalidateSharedCatalog();
    if (sets.includes("lists") || sets.includes("customers")) invalidateSharedLists();
    window.dispatchEvent(new CustomEvent("bc-data-changed", { detail: { sets } }));
  } catch (error) {
    watchSharedCatalog(0);
    watchSharedLists(0);
    if ((error as { status?: number }).status === 404)
      unsupportedUntil = Date.now() + RETRY_UNSUPPORTED_MS;
    // Without a connection or permission the screens keep their own behaviour.
  }
}

/** Asks now, unless the app is hidden, offline or keeps its data on the device only. */
export function checkForChanges(account = known?.account ?? ""): Promise<void> {
  if (
    !account ||
    usingFullyOfflineNativeDatabase() ||
    Date.now() < unsupportedUntil ||
    (typeof navigator !== "undefined" && navigator.onLine === false) ||
    (typeof document !== "undefined" && document.visibilityState === "hidden")
  )
    return Promise.resolve();
  checking ??= check(account).finally(() => {
    checking = null;
  });
  return checking;
}

/** Watches for one signed-in account. Returns how to stop. */
export function watchChanges(account: string) {
  const now = () => void checkForChanges(account);
  let afterSave: number | undefined;
  const saved = () => {
    window.clearTimeout(afterSave);
    afterSave = window.setTimeout(now, AFTER_SAVE_MS);
  };
  const visibility = () => {
    if (document.visibilityState === "visible") now();
    else watchSharedCatalog(0);
  };
  const offline = () => watchSharedCatalog(0);
  now();
  const timer = window.setInterval(now, CHECK_EVERY_MS);
  document.addEventListener("visibilitychange", visibility);
  window.addEventListener("online", now);
  window.addEventListener("offline", offline);
  window.addEventListener("bc-saved", saved);
  return () => {
    window.clearInterval(timer);
    window.clearTimeout(afterSave);
    document.removeEventListener("visibilitychange", visibility);
    window.removeEventListener("online", now);
    window.removeEventListener("offline", offline);
    window.removeEventListener("bc-saved", saved);
    watchSharedCatalog(0);
    watchSharedLists(0);
  };
}
