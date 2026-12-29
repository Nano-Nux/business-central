import {
  getMetadata,
  putMetadata,
  readUnsent,
  writeUnsent,
  type OfflineOperation,
  type OfflineScope,
} from "./offline-db";

const FORMAT = "business-central-unsent-changes";
const ID_MAP = "deferred-id-map";

type Backup = {
  format: typeof FORMAT;
  version: 1;
  exportedAt: string;
  merchantId: string;
  membershipId: string;
  operations: OfflineOperation[];
  entities: Parameters<typeof writeUnsent>[2];
  idMap: Record<string, string>;
};

export async function createBackup(scope: OfflineScope) {
  const { operations, entities } = await readUnsent(scope);
  const backup: Backup = {
    format: FORMAT,
    version: 1,
    exportedAt: new Date().toISOString(),
    merchantId: scope.merchantId,
    membershipId: scope.membershipId,
    operations,
    entities,
    idMap: (await getMetadata<Record<string, string>>(scope, ID_MAP)) ?? {},
  };
  return { text: JSON.stringify(backup), count: operations.length };
}

/**
 * Restores unsent changes from a file. Changes keep their original IDs, so one
 * that the server already has is not saved twice.
 */
export async function restoreBackup(scope: OfflineScope, text: string) {
  let backup: Partial<Backup>;
  try {
    backup = JSON.parse(text) as Partial<Backup>;
  } catch {
    throw new Error("This file is not a backup of unsent changes.");
  }
  if (backup.format !== FORMAT || backup.version !== 1 || !Array.isArray(backup.operations)) {
    throw new Error("This file is not a backup of unsent changes.");
  }
  if (backup.merchantId !== scope.merchantId || backup.membershipId !== scope.membershipId) {
    throw new Error("This backup belongs to another account. Sign in with that account.");
  }
  const idMap = (await getMetadata<Record<string, string>>(scope, ID_MAP)) ?? {};
  await putMetadata(scope, ID_MAP, { ...backup.idMap, ...idMap });
  return writeUnsent(scope, backup.operations, backup.entities ?? []);
}
