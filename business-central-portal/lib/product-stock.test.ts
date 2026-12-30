import { describe, expect, it } from "vitest";
import { stockByProduct } from "./product-stock";
import type { Product, StorageItem } from "./types";

const product = (id: string, name: string) => ({ id, name }) as Product;
const item = (id: string, name: string, productID?: string) =>
  ({ id, product_name: name, product_id: productID }) as StorageItem;
const ids = (items?: StorageItem[]) => items?.map((entry) => entry.id);

describe("stockByProduct", () => {
  it("groups variants by product id, even when names are shared", () => {
    const grouped = stockByProduct(
      [product("a", "Cable"), product("b", "Cable")],
      [item("1", "Cable", "a"), item("2", "Cable", "b"), item("3", "Cable", "a")],
    );
    expect(ids(grouped.get("a"))).toEqual(["1", "3"]);
    expect(ids(grouped.get("b"))).toEqual(["2"]);
  });

  it("falls back to a name that only one product has", () => {
    const grouped = stockByProduct(
      [product("a", "Mouse"), product("b", "Cable"), product("c", "Cable")],
      [item("1", "Mouse"), item("2", "Cable")],
    );
    expect(ids(grouped.get("a"))).toEqual(["1"]);
    expect(grouped.has("b")).toBe(false);
    expect(grouped.has("c")).toBe(false);
  });
});
