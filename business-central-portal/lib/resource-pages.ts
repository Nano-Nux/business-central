import type { ApiEnvelope } from "./types";

const PARALLEL_PAGES = 4;

/**
 * The server returns at most 100 rows at a time. A screen that asks for the
 * first 100 or more rows wants the whole list, so the other pages are read too.
 */
export function wantsWholeList(path: string) {
  const query = new URL(path, "http://resource.local").searchParams;
  return Number(query.get("page_size") ?? 0) >= 100 && Number(query.get("page_index") ?? 0) === 0;
}

export async function loadResourcePages<T>(
  path: string,
  allPages: boolean,
  read: <V>(path: string) => Promise<ApiEnvelope<V>>,
): Promise<ApiEnvelope<T[]>> {
  const first = await read<T[]>(path);
  if (!allPages) return first;
  const data = [...first.data];
  const url = new URL(path, "http://resource.local");
  const start = Number(url.searchParams.get("page_index") ?? 0);
  const paths: string[] = [];
  for (let index = start + 1; index < (first.meta?.total_pages ?? 1); index++) {
    url.searchParams.set("page_index", String(index));
    paths.push(`${url.pathname}${url.search}`);
  }
  for (let offset = 0; offset < paths.length; offset += PARALLEL_PAGES) {
    const pages = await Promise.all(
      paths.slice(offset, offset + PARALLEL_PAGES).map((next) => read<T[]>(next)),
    );
    for (const page of pages) data.push(...page.data);
  }
  return { ...first, data: paths.length > 0 ? withoutRepeats(data) : data };
}

/** A row added while the pages are read can push another row onto two pages. */
function withoutRepeats<T>(rows: T[]) {
  const seen = new Set<string>();
  return rows.filter((row) => {
    const id = (row as { id?: unknown } | null)?.id;
    if (typeof id !== "string") return true;
    const asset = (row as { stock_asset_id?: unknown }).stock_asset_id;
    const key = `${id}:${typeof asset === "string" ? asset : ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
