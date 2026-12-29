import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getCachedResource, listOperations, putCachedResource } from "./offline-db";
import { saveRecord } from "./offline-records";

const scope = { merchantId: "merchant-records", membershipId: "owner-records" };

describe("records saved while offline", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the change, shows it in saved lists, and picks the new ID", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
    await putCachedResource(scope, "/payment-types", []);
    await putCachedResource(scope, "/payment-types?active_only=true", []);
    const change = {
      entityType: "PAYMENT_TYPE" as const,
      collection: "/payment-types",
      lists: (path: string) => path === "/payment-types" || path.startsWith("/payment-types?"),
      shows: (path: string, row: Record<string, unknown>) =>
        !path.includes("active_only") || row.is_active === true,
    };

    await expect(
      saveRecord(scope, { ...change, method: "POST", body: { name: "Wallet", is_active: false } }),
    ).resolves.toBe("queued");

    const [operation] = await listOperations(scope);
    expect(operation.payload).toMatchObject({ id: operation.entityId, name: "Wallet" });
    expect((await getCachedResource(scope, "/payment-types"))?.data).toMatchObject([
      { id: operation.entityId, name: "Wallet" },
    ]);
    expect((await getCachedResource(scope, "/payment-types?active_only=true"))?.data).toEqual([]);
  });
});
