import { describe, expect, it } from "vitest";
import { keepIfEqual } from "./keep-if-equal";

describe("keeping unchanged data", () => {
  it("returns the same object when the content is the same", () => {
    const current = { id: "1", roles: [{ code: "owner" }] };
    expect(keepIfEqual(current, { id: "1", roles: [{ code: "owner" }] })).toBe(current);
  });

  it("returns the new object when anything differs", () => {
    const next = { id: "1", roles: [{ code: "staff" }] };
    expect(keepIfEqual({ id: "1", roles: [{ code: "owner" }] }, next)).toBe(next);
    expect(keepIfEqual<typeof next | null>(null, next)).toBe(next);
  });
});
