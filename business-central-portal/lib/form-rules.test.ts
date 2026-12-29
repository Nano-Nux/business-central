import { describe, expect, it } from "vitest";
import { fieldProblem, takenValues, type FieldState } from "./form-rules";

const field = (part: Partial<FieldState>): FieldState => ({
  type: "text",
  value: "",
  required: false,
  minLength: -1,
  ...part,
});

describe("form rules shared with the server", () => {
  it("refuses blank required text", () => {
    expect(fieldProblem(field({ required: true, value: "  " }))).not.toBe("");
    expect(fieldProblem(field({ required: true, value: "Tea" }))).toBe("");
  });

  it("limits new passwords by bytes, not sign-in passwords", () => {
    const long = "ก".repeat(25);
    expect(fieldProblem(field({ type: "password", value: long, minLength: 8 }))).not.toBe("");
    expect(fieldProblem(field({ type: "password", value: long }))).toBe("");
  });

  it("keeps dates in order and percentages within 100", () => {
    const date = { value: "2026-01-01", notBefore: "2026-02-01" };
    expect(fieldProblem(field(date))).not.toBe("");
    expect(fieldProblem(field({ ...date, notBefore: "" }))).toBe("");
    expect(fieldProblem(field({ value: "101", percentOf: "PERCENTAGE" }))).not.toBe("");
    expect(fieldProblem(field({ value: "101", percentOf: "FIXED_AMOUNT" }))).toBe("");
  });

  it("refuses a value another record uses, but not the edited record's own", () => {
    const units = [{ id: "1", code: "PCS" }];
    const code = (unit: { code: string }) => unit.code;
    expect(fieldProblem(field({ value: " pcs ", taken: takenValues(units, code) }))).not.toBe("");
    expect(fieldProblem(field({ value: "PCS", taken: takenValues(units, code, "1") }))).toBe("");
  });
});
