import type { ApiEnvelope } from "./types";
import { randomUuid } from "./random-uuid";
import { usingFullyOfflineNativeDatabase } from "./native-database";
import { nativeLocalApi } from "./native-local-api";

export const PORTAL_OFFLINE_SCHEMA_VERSION = 1;
const DATABASE_NAME = "business-central-portal-offline";
const DATABASE_VERSION = 1;

const STORES = {
  resources: "resources",
  entities: "entities",
  operations: "operations",
  metadata: "metadata",
} as const;

export type OfflineScope = {
  merchantId: string;
  membershipId: string;
};

export type OfflineOperationStatus =
  "PENDING" | "SYNCING" | "SYNCED" | "FAILED" | "REJECTED" | "CONFLICT" | "BLOCKED";

export type OfflineOperation = {
  operationId: string;
  serverOperationId?: string;
  scopeKey: string;
  merchantId: string;
  membershipId: string;
  shopId?: string;
  entityType: string;
  entityId: string;
  operationType: "CREATE" | "UPDATE" | "DELETE";
  payload: Record<string, unknown>;
  payloadHash: string;
  baseVersion?: number;
  clientCreatedAt: string;
  dependencyOperationId?: string;
  status: OfflineOperationStatus;
  retryCount: number;
  /** Attempts in which this change itself failed, not the connection. */
  failedAttempts?: number;
  nextRetryAt?: string;
  lastError?: string;
  serverPayload?: Record<string, unknown>;
  serverVersion?: number;
};

type CachedResource<T> = {
  key: string;
  scopeKey: string;
  path: string;
  data: T;
  meta?: ApiEnvelope<unknown>["meta"];
  cachedAt: string;
};

export type CachedResourceResult<T> = {
  data: T;
  meta?: ApiEnvelope<unknown>["meta"];
  cachedAt: string;
};

export type CachedEntity<T> = {
  key: string;
  scopeKey: string;
  entityType: string;
  entityId: string;
  payload: T;
  version: number;
  cachedAt: string;
};

type MetadataRecord<T> = {
  key: string;
  scopeKey: string;
  name: string;
  value: T;
  updatedAt: string;
};

export type QueueOperationInput = {
  operationId?: string;
  shopId?: string;
  entityType: string;
  entityId: string;
  operationType: "CREATE" | "UPDATE" | "DELETE";
  payload: Record<string, unknown>;
  baseVersion?: number;
  dependencyOperationId?: string;
};

export function offlineScopeKey(scope: OfflineScope) {
  return `${scope.merchantId}:${scope.membershipId}`;
}

export function isIndexedDbAvailable() {
  return typeof indexedDB !== "undefined";
}

function resourceKey(scope: OfflineScope, path: string) {
  return `${offlineScopeKey(scope)}:resource:${path}`;
}

function entityKey(scope: OfflineScope, entityType: string, entityId: string) {
  return `${offlineScopeKey(scope)}:entity:${entityType}:${entityId}`;
}

function metadataKey(scope: OfflineScope, name: string) {
  return `${offlineScopeKey(scope)}:metadata:${name}`;
}

function openDatabase(): Promise<IDBDatabase> {
  if (!isIndexedDbAvailable()) {
    return Promise.reject(new Error("Offline browser storage is unavailable."));
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORES.resources)) {
        const store = database.createObjectStore(STORES.resources, {
          keyPath: "key",
        });
        store.createIndex("byScope", "scopeKey", { unique: false });
      }
      if (!database.objectStoreNames.contains(STORES.entities)) {
        const store = database.createObjectStore(STORES.entities, {
          keyPath: "key",
        });
        store.createIndex("byScope", "scopeKey", { unique: false });
        store.createIndex("byScopeType", ["scopeKey", "entityType"], {
          unique: false,
        });
      }
      if (!database.objectStoreNames.contains(STORES.operations)) {
        const store = database.createObjectStore(STORES.operations, {
          keyPath: "operationId",
        });
        store.createIndex("byScope", "scopeKey", { unique: false });
        store.createIndex("byScopeStatusCreated", ["scopeKey", "status", "clientCreatedAt"], {
          unique: false,
        });
      }
      if (!database.objectStoreNames.contains(STORES.metadata)) {
        const store = database.createObjectStore(STORES.metadata, {
          keyPath: "key",
        });
        store.createIndex("byScope", "scopeKey", { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () =>
      reject(new Error("Offline storage upgrade is blocked by another tab."));
  });
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("Offline transaction aborted."));
  });
}

function canonicalJson(value: unknown): string {
  if (value === undefined) return "null";
  if (typeof value === "number" && !Number.isFinite(value)) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object)
    .sort()
    .filter((key) => object[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`)
    .join(",")}}`;
}

export async function payloadHash(payload: Record<string, unknown>) {
  const bytes = new TextEncoder().encode(canonicalJson(payload));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function putCachedResource<T>(
  scope: OfflineScope,
  path: string,
  data: T,
  meta?: ApiEnvelope<unknown>["meta"],
) {
  const database = await openDatabase();
  const transaction = database.transaction(STORES.resources, "readwrite");
  transaction.objectStore(STORES.resources).put({
    key: resourceKey(scope, path),
    scopeKey: offlineScopeKey(scope),
    path,
    data,
    meta,
    cachedAt: new Date().toISOString(),
  } satisfies CachedResource<T>);
  await transactionDone(transaction);
  database.close();
}

export async function getCachedResource<T>(
  scope: OfflineScope,
  path: string,
): Promise<CachedResourceResult<T> | null> {
  const database = await openDatabase();
  const transaction = database.transaction(STORES.resources, "readonly");
  const row = (await requestResult(
    transaction.objectStore(STORES.resources).get(resourceKey(scope, path)),
  )) as CachedResource<T> | undefined;
  await transactionDone(transaction);
  database.close();
  return row ? { data: row.data, meta: row.meta, cachedAt: row.cachedAt } : null;
}

export async function listCachedResources<T>(scope: OfflineScope) {
  const database = await openDatabase();
  const transaction = database.transaction(STORES.resources, "readonly");
  const rows = (await requestResult(
    transaction
      .objectStore(STORES.resources)
      .index("byScope")
      .getAll(IDBKeyRange.only(offlineScopeKey(scope))),
  )) as Array<CachedResource<T>>;
  await transactionDone(transaction);
  database.close();
  return rows.map((row) => ({
    path: row.path,
    data: row.data,
    meta: row.meta,
    cachedAt: row.cachedAt,
  }));
}

/** The names of everything saved, without reading the saved data. */
export async function cachedResourcePaths(scope: OfflineScope) {
  const database = await openDatabase();
  const transaction = database.transaction(STORES.resources, "readonly");
  const keys = (await requestResult(
    transaction
      .objectStore(STORES.resources)
      .index("byScope")
      .getAllKeys(IDBKeyRange.only(offlineScopeKey(scope))),
  )) as string[];
  await transactionDone(transaction);
  database.close();
  const prefix = resourceKey(scope, "");
  return new Set(keys.map((key) => key.slice(prefix.length)));
}

/** Applies one change to every cached list whose path is accepted. */
export async function updateCachedLists<T>(
  scope: OfflineScope,
  matches: (path: string) => boolean,
  update: (items: T[]) => T[],
) {
  const resources = await listCachedResources<T[]>(scope).catch(() => []);
  await Promise.all(
    resources
      .filter((resource) => matches(resource.path) && Array.isArray(resource.data))
      .map((resource) =>
        putCachedResource(scope, resource.path, update(resource.data), resource.meta).catch(
          () => undefined,
        ),
      ),
  );
}

export async function putCachedEntity<T>(
  scope: OfflineScope,
  entityType: string,
  entityId: string,
  payload: T,
  version = 0,
) {
  const database = await openDatabase();
  const transaction = database.transaction(STORES.entities, "readwrite");
  transaction.objectStore(STORES.entities).put({
    key: entityKey(scope, entityType, entityId),
    scopeKey: offlineScopeKey(scope),
    entityType,
    entityId,
    payload,
    version,
    cachedAt: new Date().toISOString(),
  } satisfies CachedEntity<T>);
  await transactionDone(transaction);
  database.close();
}

export async function getCachedEntities<T>(
  scope: OfflineScope,
  entityType: string,
): Promise<Array<CachedEntity<T>>> {
  const database = await openDatabase();
  const transaction = database.transaction(STORES.entities, "readonly");
  const index = transaction.objectStore(STORES.entities).index("byScopeType");
  const rows = (await requestResult(
    index.getAll(IDBKeyRange.only([offlineScopeKey(scope), entityType])),
  )) as Array<CachedEntity<T>>;
  await transactionDone(transaction);
  database.close();
  return rows;
}

export async function getEntityVersion(scope: OfflineScope, entityType: string, entityId: string) {
  const database = await openDatabase();
  const transaction = database.transaction(STORES.entities, "readonly");
  const row = (await requestResult(
    transaction.objectStore(STORES.entities).get(entityKey(scope, entityType, entityId)),
  )) as CachedEntity<unknown> | undefined;
  await transactionDone(transaction);
  database.close();
  return row?.version ?? 0;
}

export async function queueOperationWithEntity<T>(
  scope: OfflineScope,
  input: QueueOperationInput,
  localProjection: T,
) {
  if (usingFullyOfflineNativeDatabase()) {
    await nativeLocalApi("/local/operations", { method: "POST", body: JSON.stringify(input) });
    // The native transaction is final. Never create a synchronization outbox.
    return {
      operationId: input.operationId ?? randomUuid(),
      scopeKey: offlineScopeKey(scope),
      merchantId: scope.merchantId,
      membershipId: scope.membershipId,
      shopId: input.shopId,
      entityType: input.entityType,
      entityId: input.entityId,
      operationType: input.operationType,
      payload: input.payload,
      payloadHash: "",
      clientCreatedAt: new Date().toISOString(),
      status: "SYNCED" as const,
      retryCount: 0,
    } satisfies OfflineOperation;
  }
  const hash = await payloadHash(input.payload);
  const existing = (await listOperations(scope))
    .reverse()
    .find(
      (operation) =>
        operation.entityType === input.entityType &&
        operation.entityId === input.entityId &&
        operation.operationType === input.operationType &&
        ["PENDING", "FAILED", "BLOCKED"].includes(operation.status),
    );
  const canReuseOperationId =
    existing && existing.status === "PENDING" && !existing.serverOperationId;
  const operationId =
    (canReuseOperationId ? existing.operationId : undefined) ?? input.operationId ?? randomUuid();
  const createdAt = new Date().toISOString();
  const operation: OfflineOperation = {
    operationId,
    scopeKey: offlineScopeKey(scope),
    merchantId: scope.merchantId,
    membershipId: scope.membershipId,
    shopId: input.shopId,
    entityType: input.entityType,
    entityId: input.entityId,
    operationType: input.operationType,
    payload: input.payload,
    payloadHash: hash,
    baseVersion: input.baseVersion ?? existing?.baseVersion,
    clientCreatedAt: canReuseOperationId ? existing.clientCreatedAt : createdAt,
    dependencyOperationId: input.dependencyOperationId ?? existing?.dependencyOperationId,
    status: "PENDING",
    retryCount: 0,
  };
  const database = await openDatabase();
  const transaction = database.transaction([STORES.entities, STORES.operations], "readwrite");
  if (existing && existing.operationId !== operationId) {
    transaction.objectStore(STORES.operations).delete(existing.operationId);
  }
  transaction.objectStore(STORES.entities).put({
    key: entityKey(scope, input.entityType, input.entityId),
    scopeKey: offlineScopeKey(scope),
    entityType: input.entityType,
    entityId: input.entityId,
    payload: localProjection,
    version: input.baseVersion ?? 0,
    cachedAt: createdAt,
  } satisfies CachedEntity<T>);
  transaction.objectStore(STORES.operations).put(operation);
  await transactionDone(transaction);
  database.close();
  notifyOfflineChange();
  return operation;
}

export async function listOperations(scope: OfflineScope): Promise<OfflineOperation[]> {
  const database = await openDatabase();
  const transaction = database.transaction(STORES.operations, "readonly");
  const rows = (await requestResult(
    transaction
      .objectStore(STORES.operations)
      .index("byScope")
      .getAll(IDBKeyRange.only(offlineScopeKey(scope))),
  )) as OfflineOperation[];
  await transactionDone(transaction);
  database.close();
  return rows.sort((left, right) => left.clientCreatedAt.localeCompare(right.clientCreatedAt));
}

export async function updateOperation(operationId: string, update: Partial<OfflineOperation>) {
  const database = await openDatabase();
  const transaction = database.transaction(STORES.operations, "readwrite");
  const store = transaction.objectStore(STORES.operations);
  const current = (await requestResult(store.get(operationId))) as OfflineOperation | undefined;
  if (current) store.put({ ...current, ...update, operationId });
  await transactionDone(transaction);
  database.close();
  notifyOfflineChange();
}

export async function discardOfflineOperation(
  scope: OfflineScope,
  operation: Pick<OfflineOperation, "operationId" | "entityType" | "entityId">,
) {
  const database = await openDatabase();
  const transaction = database.transaction([STORES.entities, STORES.operations], "readwrite");
  transaction.objectStore(STORES.operations).delete(operation.operationId);
  transaction
    .objectStore(STORES.entities)
    .delete(entityKey(scope, operation.entityType, operation.entityId));
  await transactionDone(transaction);
  database.close();
  notifyOfflineChange();
}

export async function retryOfflineOperation(operation: OfflineOperation) {
  await updateOperation(operation.operationId, {
    status: "PENDING",
    retryCount: 0,
    failedAttempts: 0,
    nextRetryAt: undefined,
    lastError: undefined,
  });
}

export async function retryOfflineOperations(operations: OfflineOperation[]) {
  if (operations.length === 0) return;
  const database = await openDatabase();
  const transaction = database.transaction(STORES.operations, "readwrite");
  const store = transaction.objectStore(STORES.operations);
  for (const operation of operations) {
    const current = (await requestResult(store.get(operation.operationId))) as
      OfflineOperation | undefined;
    if (current) {
      store.put({
        ...current,
        status: "PENDING",
        retryCount: 0,
        failedAttempts: 0,
        nextRetryAt: undefined,
        lastError: undefined,
      });
    }
  }
  await transactionDone(transaction);
  database.close();
  notifyOfflineChange();
}

export async function getMetadata<T>(scope: OfflineScope, name: string): Promise<T | null> {
  if (usingFullyOfflineNativeDatabase())
    return (await nativeLocalApi<T | null>(`/local/metadata/${encodeURIComponent(name)}`)).data;
  const database = await openDatabase();
  const transaction = database.transaction(STORES.metadata, "readonly");
  const row = (await requestResult(
    transaction.objectStore(STORES.metadata).get(metadataKey(scope, name)),
  )) as MetadataRecord<T> | undefined;
  await transactionDone(transaction);
  database.close();
  return row?.value ?? null;
}

export async function putMetadata<T>(scope: OfflineScope, name: string, value: T) {
  if (usingFullyOfflineNativeDatabase()) {
    await nativeLocalApi(`/local/metadata/${encodeURIComponent(name)}`, {
      method: "POST",
      body: JSON.stringify({ value }),
    });
    return;
  }
  const database = await openDatabase();
  const transaction = database.transaction(STORES.metadata, "readwrite");
  transaction.objectStore(STORES.metadata).put({
    key: metadataKey(scope, name),
    scopeKey: offlineScopeKey(scope),
    name,
    value,
    updatedAt: new Date().toISOString(),
  } satisfies MetadataRecord<T>);
  await transactionDone(transaction);
  database.close();
}

export async function applySyncPage(
  scope: OfflineScope,
  changes: Array<{
    entityType: string;
    entityId: string;
    entityVersion: number;
    operationType?: string;
    payload: Record<string, unknown>;
  }>,
  nextSequence: number,
) {
  const database = await openDatabase();
  const transaction = database.transaction([STORES.entities, STORES.metadata], "readwrite");
  const now = new Date().toISOString();
  const entities = transaction.objectStore(STORES.entities);
  for (const change of changes) {
    const key = entityKey(scope, change.entityType, change.entityId);
    if (change.operationType === "DELETE") {
      entities.delete(key);
    } else {
      entities.put({
        key,
        scopeKey: offlineScopeKey(scope),
        entityType: change.entityType,
        entityId: change.entityId,
        payload: change.payload,
        version: change.entityVersion,
        cachedAt: now,
      } satisfies CachedEntity<Record<string, unknown>>);
    }
  }
  transaction.objectStore(STORES.metadata).put({
    key: metadataKey(scope, "checkpoint:merchant"),
    scopeKey: offlineScopeKey(scope),
    name: "checkpoint:merchant",
    value: nextSequence,
    updatedAt: now,
  } satisfies MetadataRecord<number>);
  await transactionDone(transaction);
  database.close();
  const changedOrders = changes
    .filter(
      (change) =>
        change.entityType === "ORDER" && ["UPDATE", "DELETE"].includes(change.operationType ?? ""),
    )
    .map((change) => change.entityId);
  if (changedOrders.length > 0) await invalidateTransactionResources(scope, ...changedOrders);
  notifyOfflineChange();
}

export async function clearOfflineScope(scope: OfflineScope) {
  const database = await openDatabase();
  const transaction = database.transaction(Object.values(STORES), "readwrite");
  const key = offlineScopeKey(scope);
  await Promise.all(
    Object.values(STORES).map(async (storeName) => {
      const store = transaction.objectStore(storeName);
      const index = store.index("byScope");
      const keys = await requestResult(index.getAllKeys(IDBKeyRange.only(key)));
      for (const item of keys) store.delete(item);
    }),
  );
  await transactionDone(transaction);
  database.close();
  notifyOfflineChange();
}

export async function quarantineOfflineScope(
  scope: OfflineScope,
  reason = "Authorization or shop assignment changed. Reauthenticate and review this operation.",
) {
  const database = await openDatabase();
  const transaction = database.transaction(Object.values(STORES), "readwrite");
  const scopeKey = offlineScopeKey(scope);
  const operationsStore = transaction.objectStore(STORES.operations);
  const operations = (await requestResult(
    operationsStore.index("byScope").getAll(IDBKeyRange.only(scopeKey)),
  )) as OfflineOperation[];
  const unresolved = operations.filter((operation) => operation.status !== "SYNCED");
  const retainedEntities = new Set(
    unresolved.map((operation) => entityKey(scope, operation.entityType, operation.entityId)),
  );
  for (const operation of operations) {
    if (operation.status === "SYNCED") operationsStore.delete(operation.operationId);
    else
      operationsStore.put({
        ...operation,
        status: "BLOCKED",
        nextRetryAt: undefined,
        lastError: reason,
      });
  }
  for (const storeName of [STORES.resources, STORES.metadata] as const) {
    const store = transaction.objectStore(storeName);
    const keys = await requestResult(store.index("byScope").getAllKeys(IDBKeyRange.only(scopeKey)));
    for (const key of keys) store.delete(key);
  }
  const entities = transaction.objectStore(STORES.entities);
  const entityKeys = await requestResult(
    entities.index("byScope").getAllKeys(IDBKeyRange.only(scopeKey)),
  );
  for (const key of entityKeys) {
    if (!retainedEntities.has(String(key))) entities.delete(key);
  }
  await transactionDone(transaction);
  database.close();
  notifyOfflineChange();
}

let changeNoticePending = false;

// A sync updates many records in a row, and every notice makes several screens
// read the offline database again. Changes made together share one notice.
export function notifyOfflineChange() {
  if (typeof window === "undefined" || changeNoticePending) return;
  changeNoticePending = true;
  const target = window;
  setTimeout(() => {
    changeNoticePending = false;
    target.dispatchEvent(new Event("bc-offline-data-changed"));
  }, 0);
}

export function requestBackgroundSync() {
  if (usingFullyOfflineNativeDatabase()) return;
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return;
  }
  void navigator.serviceWorker.ready
    .then((registration) => {
      const optional = registration as ServiceWorkerRegistration & {
        sync?: { register: (tag: string) => Promise<void> };
      };
      return optional.sync?.register("business-central-portal-sync");
    })
    .catch(() => undefined);
}

export async function invalidateTransactionResources(scope: OfflineScope, ...ids: string[]) {
  const database = await openDatabase();
  const transaction = database.transaction([STORES.resources, STORES.entities], "readwrite");
  const resources = transaction.objectStore(STORES.resources);
  // The key holds the path, so the saved lists themselves need not be read.
  const prefix = resourceKey(scope, "");
  const keys = (await requestResult(
    resources.index("byScope").getAllKeys(IDBKeyRange.only(offlineScopeKey(scope))),
  )) as string[];
  for (const key of keys)
    if (
      /transaction-history|invoices|report|dashboard|pos.catalog|catalog|stock|storage/.test(
        key.slice(prefix.length),
      )
    )
      resources.delete(key);
  const entities = transaction.objectStore(STORES.entities);
  const entityKeys = (await requestResult(
    entities.index("byScope").getAllKeys(IDBKeyRange.only(offlineScopeKey(scope))),
  )) as string[];
  for (const key of entityKeys) if (ids.some((id) => key.endsWith(`:${id}`))) entities.delete(key);
  await transactionDone(transaction);
  database.close();
}

/** The unsent changes of this account and what the screens show for them. */
export async function readUnsent(scope: OfflineScope) {
  const operations = (await listOperations(scope)).filter(
    (operation) => operation.status !== "SYNCED",
  );
  const wanted = new Set(
    operations.map((item) => entityKey(scope, item.entityType, item.entityId)),
  );
  const database = await openDatabase();
  const transaction = database.transaction(STORES.entities, "readonly");
  const rows = (await requestResult(
    transaction
      .objectStore(STORES.entities)
      .index("byScope")
      .getAll(IDBKeyRange.only(offlineScopeKey(scope))),
  )) as Array<CachedEntity<unknown> & { key: string; scopeKey: string }>;
  await transactionDone(transaction);
  database.close();
  return { operations, entities: rows.filter((row) => wanted.has(row.key)) };
}

/** Adds saved changes that this device does not have. Returns how many. */
export async function writeUnsent(
  scope: OfflineScope,
  operations: OfflineOperation[],
  entities: Array<CachedEntity<unknown>>,
) {
  const known = new Set((await listOperations(scope)).map((item) => item.operationId));
  const added = operations.filter((item) => !known.has(item.operationId));
  const addedKeys = new Set(added.map((item) => entityKey(scope, item.entityType, item.entityId)));
  const scopeKey = offlineScopeKey(scope);
  const database = await openDatabase();
  const transaction = database.transaction([STORES.entities, STORES.operations], "readwrite");
  for (const item of added) {
    transaction.objectStore(STORES.operations).put({
      ...item,
      scopeKey,
      status: item.status === "SYNCING" ? "PENDING" : item.status,
      nextRetryAt: undefined,
    } satisfies OfflineOperation);
  }
  for (const entity of entities) {
    const key = entityKey(scope, entity.entityType, entity.entityId);
    if (addedKeys.has(key)) {
      transaction.objectStore(STORES.entities).put({ ...entity, key, scopeKey });
    }
  }
  await transactionDone(transaction);
  database.close();
  notifyOfflineChange();
  return added.length;
}
