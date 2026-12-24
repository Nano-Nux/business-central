import { describe, expect, it } from "vitest";
import { forShop, isListOfShop } from "./shop-path";

describe("shop paths", () => {
  it("adds the shop to a path with or without a query", () => {
    expect(forShop("/catalog/products?page_index=0", "a")).toBe(
      "/catalog/products?page_index=0&shop_id=a",
    );
    expect(forShop("/inventory/stock-conversion-rules", "a")).toBe(
      "/inventory/stock-conversion-rules?shop_id=a",
    );
  });

  it("keeps idle paths idle and paths without a shop unchanged", () => {
    expect(forShop("", "a")).toBe("");
    expect(forShop("/x", undefined)).toBe("/x");
  });

  it("recognises the lists of one shop", () => {
    expect(isListOfShop("/pos/catalog?shop_id=a", "a")).toBe(true);
    expect(isListOfShop("/pos/catalog?shop_id=b", "a")).toBe(false);
    expect(isListOfShop("/pos/catalog?page_index=0", "a")).toBe(true);
  });
});
