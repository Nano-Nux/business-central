import {
  getEntityVersion,
  listOperations,
  queueOperationWithEntity,
  requestBackgroundSync,
  updateCachedLists,
  type OfflineScope,
} from "./offline-db";
import { isListOfShop } from "./shop-path";
import type { Product } from "./types";

export type ProductMetadataUpdate = Pick<
  Product,
  | "name"
  | "description"
  | "product_type"
  | "manufacture_date"
  | "expired_date"
  | "is_active"
  | "category_ids"
>;

const isProductList = (path: string) => path.startsWith("/catalog/products?");

export async function queueProductCreate(
  scope: OfflineScope,
  request: ProductMetadataUpdate & { shop_id?: string },
) {
  const { shop_id: shopId, ...payload } = request;
  const id = crypto.randomUUID();
  const operation = await queueOperationWithEntity(
    scope,
    {
      entityType: "CATALOG_PRODUCT",
      entityId: id,
      operationType: "CREATE",
      payload: request,
      baseVersion: 0,
    },
    { id, ...payload, category_names: [] },
  );
  // Other shops may keep their own products, so only this shop's list grows now.
  await updateCachedLists<Product>(
    scope,
    (path) => isProductList(path) && isListOfShop(path, shopId),
    (items) => [...items.filter((item) => item.id !== id), { id, ...payload, category_names: [] }],
  );
  requestBackgroundSync();
  return operation;
}

export async function queueProductMetadataUpdate(
  scope: OfflineScope,
  product: Product,
  update: ProductMetadataUpdate,
) {
  const pendingCreate = (await listOperations(scope)).find(
    (operation) =>
      operation.entityType === "CATALOG_PRODUCT" &&
      operation.entityId === product.id &&
      operation.operationType === "CREATE" &&
      ["PENDING", "FAILED", "BLOCKED"].includes(operation.status),
  );
  const baseVersion = pendingCreate
    ? 1
    : await getEntityVersion(scope, "CATALOG_PRODUCT", product.id);
  const operation = await queueOperationWithEntity(
    scope,
    {
      entityType: "CATALOG_PRODUCT",
      entityId: product.id,
      operationType: "UPDATE",
      payload: update,
      baseVersion: baseVersion || product.sync_version || 0,
      dependencyOperationId: pendingCreate?.operationId,
    },
    { ...product, ...update },
  );
  await updateCachedLists<Product>(scope, isProductList, (items) =>
    items.map((item) => (item.id === product.id ? { ...item, ...update } : item)),
  );
  requestBackgroundSync();
  return operation;
}

export async function queueProductDelete(scope: OfflineScope, product: Product) {
  const operations = await listOperations(scope);
  const pendingCreate = operations.find(
    (operation) =>
      operation.entityType === "CATALOG_PRODUCT" &&
      operation.entityId === product.id &&
      operation.operationType === "CREATE" &&
      ["PENDING", "FAILED", "BLOCKED"].includes(operation.status),
  );
  const baseVersion = pendingCreate
    ? 1
    : (product.sync_version ?? (await getEntityVersion(scope, "CATALOG_PRODUCT", product.id)));
  const operation = await queueOperationWithEntity(
    scope,
    {
      entityType: "CATALOG_PRODUCT",
      entityId: product.id,
      operationType: "DELETE",
      payload: {},
      baseVersion,
      dependencyOperationId: pendingCreate?.operationId,
    },
    { ...product, is_deleted: true },
  );
  await updateCachedLists<Product>(scope, isProductList, (items) =>
    items.filter((item) => item.id !== product.id),
  );
  requestBackgroundSync();
  return operation;
}
