/**
 * The small lists that forms and filters need (categories, brands, units,
 * payment types and the like) and the customer list are read once and shared by
 * every screen. The first screen that needs one of them brings the others along
 * in the same call. The change check, a save on this device or a reconnection
 * makes the next screen read them again.
 */
import { batchedRead } from "./batch-reads";
import type { ApiEnvelope } from "./types";

type Fetch = <T>(path: string) => Promise<ApiEnvelope<T>>;

// Only lists whose changes the server's change check counts.
const SHARED =
  /^\/(catalog\/(categories|brands|attributes)|units|unit-conversions|inventory\/locations|inventory\/stock-conversion-rules|payment-types|payment-type-categories|pricing\/price-lists|promotions|services\/catalog|services\/forms\/definitions|repairs\/presets|customers)(\?|$)/;

/** Asked for together, in the exact form the screens use. */
const BASICS = [
  "/catalog/categories?page_index=0&page_size=500",
  "/catalog/brands?page_index=0&page_size=500",
  "/catalog/attributes?page_index=0&page_size=500",
  "/units?page_index=0&page_size=500",
  "/unit-conversions?page_index=0&page_size=500",
  "/inventory/locations?page_index=0&page_size=500",
  "/pricing/price-lists?page_index=0&page_size=500",
  "/payment-types?active_only=true",
];

const entries = new Map<string, { answer: Promise<ApiEnvelope<unknown>>; at: number }>();
let watchedUntil = 0;
const WATCHED_AGE = 5 * 60_000;

export function sharedList(path: string) {
  return SHARED.test(path);
}

/** While the change check runs, a kept list needs no check of its own. */
export function watchSharedLists(until: number) {
  watchedUntil = until;
}

export function invalidateSharedLists() {
  entries.clear();
}

export function resetSharedLists() {
  entries.clear();
  watchedUntil = 0;
}

/** Nothing of one account or merchant is shown to another one. */
function account() {
  if (typeof localStorage === "undefined") return "";
  try {
    const user = (JSON.parse(localStorage.getItem("bc.session") ?? "null") as {
      user?: { merchant_id?: string; membership_id?: string };
    } | null)?.user;
    return `${user?.merchant_id ?? ""}:${user?.membership_id ?? ""}`;
  } catch {
    return "";
  }
}

function start(key: string, path: string, fetch: Fetch) {
  const answer = batchedRead<unknown>(path, fetch);
  const entry = { answer, at: Date.now() };
  entries.set(key, entry);
  // A list that could not be read is asked for again the next time.
  answer.catch(() => {
    if (entries.get(key) === entry) entries.delete(key);
  });
  return answer;
}

export function readSharedList<T>(
  path: string,
  fetch: Fetch,
  maxAge: number,
): Promise<ApiEnvelope<T>> {
  const owner = account();
  const age = Date.now() < watchedUntil ? Math.max(maxAge, WATCHED_AGE) : maxAge;
  const entry = entries.get(`${owner} ${path}`);
  if (entry && Date.now() - entry.at <= age) {
    // Each screen gets its own copy, so that one cannot change another's rows.
    return entry.answer.then((answer) => structuredClone(answer) as ApiEnvelope<T>);
  }
  const answer = start(`${owner} ${path}`, path, fetch);
  if (BASICS.includes(path)) {
    for (const basic of BASICS) {
      if (!entries.has(`${owner} ${basic}`)) void start(`${owner} ${basic}`, basic, fetch);
    }
  }
  return answer.then((value) => structuredClone(value) as ApiEnvelope<T>);
}

if (typeof window !== "undefined" && window.addEventListener) {
  window.addEventListener("bc-resource-refresh", invalidateSharedLists);
  window.addEventListener("online", invalidateSharedLists);
}
