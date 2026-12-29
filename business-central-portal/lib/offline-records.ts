import { api } from "./api";
import { isServerUnreachable } from "./attempt-key";
import { queueDeferredMutation, type DeferredRequest } from "./offline-deferred";
import {
  getCachedResource,
  listOperations,
  putCachedResource,
  updateCachedLists,
  type OfflineScope,
} from "./offline-db";
import { randomUuid } from "./random-uuid";

type Row = { id: string } & Record<string, unknown>;

export type RecordChange = {
  entityType:
    | "BRAND"
    | "PAYMENT_TYPE"
    | "REPAIR_PRESET"
    | "CUSTOMER"
    | "REPAIR_APPROVAL"
    | "REPAIR_WARRANTY"
    | "CUSTOM_THEME"
    | "FORM_FIELD"
    | "BARCODE"
    | "SERIALIZED_RECEIPT"
    | "STOCK_CONVERSION"
    | "TRANSACTION_CORRECTION"
    | "PACK_SIZE"
    | "PROFILE";
  /** Sent with the change both now and later. */
  headers?: Record<string, string>;
  /** Such as /catalog/brands. */
  collection: string;
  method: DeferredRequest["method"];
  /** The record being changed or removed. */
  id?: string;
  body?: Record<string, unknown>;
  /** The saved lists that show this record, and whether each one still should. */
  lists: (path: string) => boolean;
  shows?: (path: string, row: Row) => boolean;
};

/**
 * Sends a change to the server, or keeps it on this device when the server
 * cannot be reached. A new record gets its ID here, so sending it twice cannot
 * create it twice.
 */
export async function saveRecord(
  scope: OfflineScope | null,
  change: RecordChange,
): Promise<"saved" | "queued"> {
  const id = change.id ?? (change.body?.id as string | undefined) ?? randomUuid();
  const path = change.method === "POST" ? change.collection : `${change.collection}/${id}`;
  const body = change.method === "POST" ? { ...change.body, id } : change.body;
  try {
    await api(path, {
      method: change.method,
      ...(change.headers ? { headers: change.headers } : {}),
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return "saved";
  } catch (error) {
    if (!scope || !isServerUnreachable(error)) throw error;
  }
  const pendingCreate = (await listOperations(scope)).find(
    (operation) =>
      operation.entityType === change.entityType &&
      operation.entityId === id &&
      operation.operationType === "CREATE" &&
      ["PENDING", "FAILED", "BLOCKED"].includes(operation.status),
  );
  const now = new Date().toISOString();
  await queueDeferredMutation(
    scope,
    {
      entityType: change.entityType,
      entityId: id,
      operationType:
        change.method === "POST" ? "CREATE" : change.method === "PATCH" ? "UPDATE" : "DELETE",
      dependencyOperationId: change.method === "POST" ? undefined : pendingCreate?.operationId,
      request: {
        path,
        method: change.method,
        ...(change.headers ? { headers: change.headers } : {}),
        ...(body ? { body } : {}),
      },
    },
    { id, ...body },
  );
  // The edit screen reads the record on its own, not from a list.
  if (change.method === "PATCH") {
    const single = await getCachedResource<Row>(scope, path);
    if (single) await putCachedResource(scope, path, { ...single.data, ...body });
  }
  for (const listed of await matchingLists(scope, change.lists)) {
    await updateCachedLists<Row>(
      scope,
      (candidate) => candidate === listed,
      (rows) => {
        const existing = rows.find((row) => row.id === id);
        const others = rows.filter((row) => row.id !== id);
        if (change.method === "DELETE") return others;
        const next = { created_at: now, ...existing, ...body, id, updated_at: now } as Row;
        if (change.shows && !change.shows(listed, next)) return others;
        if (!existing) return [...rows, next];
        return rows.map((row) => (row.id === id ? next : row));
      },
    );
  }
  return "queued";
}

async function matchingLists(scope: OfflineScope, matches: (path: string) => boolean) {
  const found: string[] = [];
  await updateCachedLists<Row>(
    scope,
    (path) => {
      if (matches(path)) found.push(path);
      return false;
    },
    (rows) => rows,
  );
  return found;
}
