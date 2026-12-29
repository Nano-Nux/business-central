import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { createBackup, restoreBackup } from "./offline-backup";
import { discardOfflineOperation, listOperations, queueOperationWithEntity } from "./offline-db";

const scope = { merchantId: "merchant-backup", membershipId: "owner-backup" };

describe("backup of unsent changes", () => {
  it("restores a lost change once, and only for the same account", async () => {
    const saved = await queueOperationWithEntity(
      scope,
      { entityType: "DELIVERY", entityId: "d1", operationType: "CREATE", payload: { name: "A" } },
      { id: "d1", name: "A" },
    );
    const { text, count } = await createBackup(scope);
    expect(count).toBe(1);
    await discardOfflineOperation(scope, saved);

    await expect(restoreBackup(scope, text)).resolves.toBe(1);
    await expect(restoreBackup(scope, text)).resolves.toBe(0);
    expect((await listOperations(scope)).map((item) => item.operationId)).toEqual([
      saved.operationId,
    ]);
    await expect(restoreBackup({ ...scope, membershipId: "other" }, text)).rejects.toThrow(
      "another account",
    );
    await expect(restoreBackup(scope, "not json")).rejects.toThrow("not a backup");
  });
});
