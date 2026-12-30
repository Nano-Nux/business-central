import { describe, expect, it } from "vitest";
import type { ApiEnvelope } from "./types";
import { loadResourcePages, wantsWholeList } from "./resource-pages";

describe("complete resource reads", () => {
  it("treats a request for 100 or more first rows as the whole list", () => {
    expect(wantsWholeList("/pos/catalog?page_index=0&page_size=200")).toBe(true);
    expect(wantsWholeList("/shops?page_index=0&page_size=100")).toBe(true);
    expect(wantsWholeList("/transaction-history?page_index=0&page_size=25")).toBe(false);
    expect(wantsWholeList("/transaction-history?page_index=2&page_size=100")).toBe(false);
    expect(wantsWholeList("/payment-types?active_only=true")).toBe(false);
  });

  it("keeps the order of many pages and drops a row that moved between pages", async () => {
    const read = async <T>(path: string): Promise<ApiEnvelope<T>> => {
      const index = Number(new URL(path, "http://test.local").searchParams.get("page_index"));
      const data = index === 3 ? [{ id: "row-2" }, { id: "row-3" }] : [{ id: `row-${index}` }];
      return { data: data as T, meta: { total_pages: 9 } };
    };
    const result = await loadResourcePages<{ id: string }>("/x?page_index=0", true, read);
    expect(result.data.map((row) => row.id)).toEqual(
      Array.from({ length: 9 }, (_, index) => `row-${index}`),
    );
  });

  it("includes later stock pages and preserves the product filter", async () => {
    const paths: string[] = [];
    const read = async <T>(path: string): Promise<ApiEnvelope<T>> => {
      paths.push(path);
      const url = new URL(path, "http://test.local");
      expect(url.searchParams.get("filter")).toBe("product_name:Tea & milk");
      const index = Number(url.searchParams.get("page_index"));
      return { data: [{ id: `variant-${index}` }] as T, meta: { total_pages: 3 } };
    };
    const result = await loadResourcePages<{ id: string }>(
      "/inventory/storage?page_index=0&page_size=100&filter=product_name%3ATea+%26+milk",
      true,
      read,
    );
    expect(result.data.map((item) => item.id)).toEqual(["variant-0", "variant-1", "variant-2"]);
    expect(paths).toHaveLength(3);
    expect(paths.every((path) => path.includes("page_size=500"))).toBe(true);
  });

  it("rejects an incomplete stock read when a later page fails", async () => {
    let calls = 0;
    const read = async <T>(): Promise<ApiEnvelope<T>> => {
      if (calls++) throw new Error("Stock unavailable");
      return { data: [] as T, meta: { total_pages: 2 } };
    };
    await expect(loadResourcePages("/inventory/storage", true, read)).rejects.toThrow(
      "Stock unavailable",
    );
  });
});
