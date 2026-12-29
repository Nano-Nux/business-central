import { describe, expect, it } from "vitest";
import { matchCatalogBarcode } from "./offline-barcode";

const items = [
  { sku: "W1", barcode: "111", barcodes: ["111", "222"] },
  { sku: "G1", barcode: undefined },
];

describe("offline barcode lookup", () => {
  it("matches any barcode, then the SKU, and nothing else", () => {
    expect(matchCatalogBarcode(items, " 222 ")).toEqual([items[0]]);
    expect(matchCatalogBarcode(items, "g1")).toEqual([items[1]]);
    expect(matchCatalogBarcode(items, "11")).toEqual([]);
  });
});
