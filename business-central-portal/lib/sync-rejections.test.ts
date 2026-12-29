import { describe, expect, it } from "vitest";
import type { OfflineOperation } from "./offline-db";
import { rejectedChanges, rejectionReason } from "./sync-rejections";

const operation = (status: OfflineOperation["status"], retryCount = 0) =>
  ({ status, retryCount }) as OfflineOperation;

describe("rejected changes", () => {
  it("lists refusals, and failures only after the last retry", () => {
    const all = [
      operation("PENDING"),
      operation("SYNCED"),
      operation("FAILED", 1),
      operation("FAILED", 5),
      operation("REJECTED"),
      operation("CONFLICT"),
      operation("BLOCKED"),
    ];
    expect(rejectedChanges(all, 5)).toEqual(all.slice(3));
  });

  it("shows the message without the code", () => {
    expect(rejectionReason({ lastError: "DUPLICATE: The product already exists." })).toBe(
      "The product already exists.",
    );
    expect(rejectionReason({})).toBe("The server rejected this change.");
  });
});
