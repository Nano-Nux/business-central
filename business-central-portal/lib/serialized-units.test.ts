import { describe, expect, it } from "vitest";
import { parseSerializedUnits } from "./serialized-units";

describe("parseSerializedUnits", () => {
  it("uses a lone serial number as the asset tag", () => {
    expect(parseSerializedUnits("SN1\n\nTAG2, SN2, 885", true)).toEqual([
      { asset_tag: "SN1", serial_number: "SN1", barcode: undefined },
      { asset_tag: "TAG2", serial_number: "SN2", barcode: "885" },
    ]);
  });

  it("refuses what the server refuses", () => {
    expect(() => parseSerializedUnits("A\nA", false)).toThrow("distinct");
    expect(() => parseSerializedUnits("TAG, , 885", true)).toThrow("serial number");
    expect(() => parseSerializedUnits("x".repeat(256), false)).toThrow("255");
    expect(() => parseSerializedUnits("", false)).toThrow("between 1 and 500");
  });
});
