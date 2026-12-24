import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, NetworkUnavailableError } from "./api";
import { isServerUnreachable, isUnclearResult, withAttemptKey } from "./attempt-key";

describe("one key for one payment", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const keys: string[] = [];
  const attempt = (request: unknown, failure?: Error) =>
    withAttemptKey("payment", request, async (key) => {
      keys.push(key);
      if (failure) throw failure;
      return key;
    }).catch(() => undefined);

  it("repeats the key only while the first result is unclear", async () => {
    keys.length = 0;
    const lost = new NetworkUnavailableError("lost");
    await attempt({ amount: "5" }, lost);
    await attempt({ amount: "5" }, new ApiError(502, "BAD_GATEWAY", "restart"));
    await attempt({ amount: "5" });
    expect(new Set(keys).size).toBe(1);

    // The payment was confirmed, so the next one is a new payment.
    await attempt({ amount: "5" });
    expect(keys[3]).not.toBe(keys[0]);
  });

  it("uses a new key for another amount, after a refusal and after a long pause", async () => {
    keys.length = 0;
    const lost = new NetworkUnavailableError("lost");
    await attempt({ amount: "5" }, lost);
    await attempt({ amount: "6" }, lost);
    await attempt({ amount: "7" }, new ApiError(400, "VALIDATION_ERROR", "no"));
    await attempt({ amount: "7" }, lost);
    vi.advanceTimersByTime(16 * 60 * 1000);
    await attempt({ amount: "5" });
    expect(new Set(keys).size).toBe(5);
  });

  it("tells an unclear result from a refusal", () => {
    const failed = new ApiError(500, "INTERNAL_ERROR", "failed");
    expect([isUnclearResult(failed), isServerUnreachable(failed)]).toEqual([true, false]);
    const down = new ApiError(503, "UNAVAILABLE", "down");
    expect([isUnclearResult(down), isServerUnreachable(down)]).toEqual([true, true]);
    expect(isUnclearResult(new ApiError(409, "CONFLICT", "no"))).toBe(false);
  });
});
