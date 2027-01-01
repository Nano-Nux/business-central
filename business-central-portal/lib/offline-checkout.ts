import { nativeLocalApi } from "./native-local-api";
import {
  getCachedEntities,
  listOperations,
  queueOperationWithEntity,
  requestBackgroundSync,
  putCachedEntity,
  isIndexedDbAvailable,
  offlineScopeKey,
  type OfflineOperation,
  type OfflineOperationStatus,
  type OfflineScope,
} from "./offline-db";
import type { Delivery, DeliveryPaymentStatus, Promotion, Shop, Variant } from "./types";
import { randomUuid } from "./random-uuid";
import {
  usingNativeDatabaseBridge,
  usingFullyOfflineNativeDatabase,
  callNativeDatabase,
} from "./native-database";

export const OFFLINE_CHECKOUT_ENTITY = "POS_CHECKOUT";

type CheckoutLineInput = {
  item: Variant & {
    price?: string;
    product_name?: string;
    quantity_on_hand?: string;
    stock_asset_id?: string;
  };
  quantity: number;
};

export type CheckoutSnapshot = {
  delivery_payment_status?: DeliveryPaymentStatus;
  currency_code: string;
  subtotal: string;
  discount_total: string;
  tax_total: string;
  grand_total: string;
};

/** What a person confirmed about a sale the server refused. */
export type OfflineCheckoutReview = {
  /** The card or QR money reached the shop. */
  payment_received?: boolean;
  /** Record the price the customer paid. Needs a manager or owner. */
  keep_offline_totals?: boolean;
};

export type OfflineCheckoutProjection = {
  provisional_id: string;
  order_number?: string;
  shop_id: string;
  saved_at: string;
  status: "PENDING_SYNCHRONIZATION" | "PENDING_PAYMENT_AUTHORIZATION" | "COMPLETED_LOCALLY";
  customer_name?: string | null;
  customer_phone?: string;
  delivery?: { id: string; name: string; contact_info: string };
  delivery_fee?: string;
  delivery_payment_status?: DeliveryPaymentStatus;
  note?: string;
  payment: {
    amount?: string;
    method: string;
    status: "PROVISIONAL_CASH" | "PENDING_AUTHORIZATION" | "CAPTURED";
  };
  snapshot: CheckoutSnapshot;
  line_snapshots: Array<{
    variant_id: string;
    asset_id?: string;
    product_id: string;
    product_name: string;
    variant_name: string;
    sku: string;
    barcode?: string;
    unit_id: string;
    quantity: string;
    unit_price: string;
    line_subtotal: string;
    stock_tracked: boolean;
    quantity_on_hand: string;
  }>;
};

export type QueueOfflineCheckoutInput = {
  scope: OfflineScope;
  provisionalId?: string;
  shop: Shop;
  currencyCode: string;
  lines: CheckoutLineInput[];
  promotion?: Promotion;
  manualPromotion?: string;
  customerName?: string;
  customerPhone?: string;
  delivery?: Delivery;
  deliveryFee?: string;
  deliveryPaymentStatus?: DeliveryPaymentStatus;
  note?: string;
  paymentMethod: string;
  paymentTypeId?: string;
  paymentCategory?: "CASH" | "ONLINE" | "DIGITAL";
};

function cents(value: string | number | undefined) {
  const parsed = Number(value ?? 0);
  if (!Number.isFinite(parsed)) throw new Error("Checkout contains an invalid money value.");
  return Math.round(parsed * 100);
}

function money(value: number) {
  return (value / 100).toFixed(2);
}

export function calculateOfflineCheckoutSnapshot(
  input: QueueOfflineCheckoutInput,
): CheckoutSnapshot {
  const subtotal = input.lines.reduce(
    (sum, line) => sum + cents(line.item.price) * line.quantity,
    0,
  );
  if (subtotal <= 0) throw new Error("Add at least one priced item before checkout.");
  let promotionDiscount = 0;
  const promotion = input.promotion;
  if (promotion) {
    const now = Date.now();
    const available =
      promotion.is_active &&
      (!promotion.starts_at || Date.parse(promotion.starts_at) <= now) &&
      (!promotion.ends_at || Date.parse(promotion.ends_at) > now) &&
      (promotion.usage_limit === undefined || promotion.redemption_count < promotion.usage_limit) &&
      subtotal >= cents(promotion.minimum_subtotal);
    if (!available)
      throw new Error("The synchronized promotion is not available for this provisional checkout.");
    const limitedTo = promotion.products ?? [];
    const eligible = input.lines
      .filter(
        ({ item }) =>
          limitedTo.length === 0 ||
          limitedTo.some(
            (scope) =>
              scope.product_id === item.product_id &&
              (!scope.variant_id || scope.variant_id === item.id),
          ),
      )
      .reduce((sum, line) => sum + cents(line.item.price) * line.quantity, 0);
    if (eligible <= 0) throw new Error("The promotion does not apply to an item in this order.");
    promotionDiscount =
      promotion.promotion_type.toUpperCase() === "PERCENTAGE"
        ? Math.round((eligible * Number(promotion.value)) / 100)
        : Math.min(eligible, cents(promotion.value));
  }
  const manualDiscount = cents(input.manualPromotion);
  if (manualDiscount < 0 || cents(input.deliveryFee) < 0)
    throw new Error("Discount and delivery fee must be nonnegative.");
  if (promotionDiscount + manualDiscount > subtotal) {
    throw new Error("The provisional discount cannot exceed the subtotal.");
  }
  const taxable = subtotal - promotionDiscount - manualDiscount;
  const tax = input.shop.include_tax
    ? Math.round((taxable * Number(input.shop.tax_rate || 0)) / 100)
    : 0;
  const total = taxable + tax + cents(input.deliveryFee);
  if (total < 0) throw new Error("The provisional checkout total cannot be negative.");
  return {
    delivery_payment_status: projectionDeliveryStatus(input),
    currency_code: input.currencyCode,
    subtotal: money(subtotal),
    discount_total: money(promotionDiscount + manualDiscount),
    tax_total: money(tax),
    grand_total: money(total),
  };
}

export async function pendingCheckoutQuantities(scope: OfflineScope, shopId?: string) {
  if (usingFullyOfflineNativeDatabase()) return new Map<string, number>();
  const operations = await listOperations(scope);
  const quantities = new Map<string, number>();
  for (const operation of operations) {
    if (shopId && operation.shopId !== shopId) continue;
    if (
      operation.entityType === "STOCK_REDUCTION" &&
      ["PENDING", "SYNCING", "FAILED"].includes(operation.status)
    ) {
      const variantID = String(operation.payload.variant_id ?? "");
      if (variantID)
        quantities.set(
          variantID,
          (quantities.get(variantID) ?? 0) + Number(operation.payload.quantity ?? 0),
        );
      continue;
    }
    if (
      operation.entityType !== OFFLINE_CHECKOUT_ENTITY ||
      !["PENDING", "SYNCING", "FAILED"].includes(operation.status)
    )
      continue;
    const lines = operation.payload.line_snapshots;
    if (!Array.isArray(lines)) continue;
    for (const raw of lines) {
      const line = raw as { variant_id?: string; quantity?: string };
      if (!line.variant_id) continue;
      quantities.set(
        line.variant_id,
        (quantities.get(line.variant_id) ?? 0) + Number(line.quantity ?? 0),
      );
    }
  }
  return quantities;
}

function projectionDeliveryStatus(input: QueueOfflineCheckoutInput): DeliveryPaymentStatus {
  return input.shop.delivery_payment_status_auto_complete
    ? "COMPLETE"
    : (input.deliveryPaymentStatus ?? "UN_PAID");
}

export async function queueOfflineCheckout(input: QueueOfflineCheckoutInput) {
  if (!input.lines.length) throw new Error("The cart is empty.");
  if (!usingFullyOfflineNativeDatabase() && input.lines.some((line) => line.item.stock_asset_id)) {
    throw new Error("Serialized stock requires a connection for temporary-offline checkout.");
  }
  const reserved = usingFullyOfflineNativeDatabase()
    ? new Map<string, number>()
    : await pendingCheckoutQuantities(input.scope, input.shop.id);
  for (const line of input.lines) {
    if (!line.item.is_stock_tracked || usingFullyOfflineNativeDatabase()) continue;
    const remaining = Number(line.item.quantity_on_hand ?? 0) - (reserved.get(line.item.id) ?? 0);
    if (line.quantity > remaining) {
      throw new Error(
        `${line.item.name} has only ${Math.max(0, remaining)} provisionally available.`,
      );
    }
  }
  const provisionalId = input.provisionalId ?? randomUuid();
  const savedAt = new Date().toISOString();
  const snapshot = usingFullyOfflineNativeDatabase()
    ? (
        await nativeLocalApi<CheckoutSnapshot>("/pos/quote", {
          method: "POST",
          body: JSON.stringify({
            shop_id: input.shop.id,
            lines: input.lines.map((line) => ({
              variant_id: line.item.id,
              asset_id: line.item.stock_asset_id,
              quantity: String(line.quantity),
            })),
            promotion_id: input.promotion?.id,
            manual_promotion: input.manualPromotion,
            delivery_fee: input.deliveryFee,
            delivery_payment_status: input.deliveryPaymentStatus,
          }),
        })
      ).data
    : calculateOfflineCheckoutSnapshot(input);
  const method = input.paymentMethod;
  const category = input.paymentCategory ?? (method.toUpperCase() === "CASH" ? "CASH" : "ONLINE");
  const lineSnapshots: OfflineCheckoutProjection["line_snapshots"] = input.lines.map(
    ({ item, quantity }) => ({
      variant_id: item.id,
      ...(item.stock_asset_id ? { asset_id: item.stock_asset_id } : {}),
      product_id: item.product_id,
      product_name: item.product_name ?? "Product",
      variant_name: item.name,
      sku: item.sku,
      ...(item.barcode ? { barcode: item.barcode } : {}),
      unit_id: item.base_unit_id,
      quantity: String(quantity),
      unit_price: Number(item.price ?? 0).toFixed(2),
      line_subtotal: money(cents(item.price) * quantity),
      stock_tracked: item.is_stock_tracked,
      quantity_on_hand: String(item.quantity_on_hand ?? "0"),
    }),
  );
  const projection: OfflineCheckoutProjection = {
    provisional_id: provisionalId,
    shop_id: input.shop.id,
    saved_at: savedAt,
    status:
      category === "CASH"
        ? usingFullyOfflineNativeDatabase()
          ? "COMPLETED_LOCALLY"
          : "PENDING_SYNCHRONIZATION"
        : "PENDING_PAYMENT_AUTHORIZATION",
    delivery_fee: money(cents(input.deliveryFee)),
    delivery_payment_status: projectionDeliveryStatus(input),
    customer_name: input.customerName?.trim() || null,
    ...(input.customerPhone ? { customer_phone: input.customerPhone } : {}),
    ...(input.delivery
      ? {
          delivery: {
            id: input.delivery.id,
            name: input.delivery.name,
            contact_info: input.delivery.contact_info,
          },
        }
      : {}),
    ...(input.note ? { note: input.note } : {}),
    payment: {
      method,
      amount: money(
        cents(snapshot.grand_total) -
          (projectionDeliveryStatus(input) === "UN_PAID" ? cents(input.deliveryFee) : 0),
      ),
      status:
        category === "CASH"
          ? usingFullyOfflineNativeDatabase()
            ? "CAPTURED"
            : "PROVISIONAL_CASH"
          : "PENDING_AUTHORIZATION",
    },
    snapshot,
    line_snapshots: lineSnapshots,
  };
  const payload = {
    shop_id: input.shop.id,
    request: {
      shop_id: input.shop.id,
      lines: lineSnapshots.map((line) => ({
        variant_id: line.variant_id,
        ...(line.asset_id ? { asset_id: line.asset_id } : {}),
        quantity: line.quantity,
      })),
      ...(input.promotion ? { promotion_id: input.promotion.id } : {}),
      customer_name: input.customerName?.trim() || null,
      ...(input.customerPhone ? { customer_phone: input.customerPhone } : {}),
      ...(input.delivery ? { delivery_id: input.delivery.id } : {}),
      delivery_fee: input.deliveryFee || "0",
      delivery_payment_status: projection.delivery_payment_status,
      manual_promotion: input.manualPromotion || "0",
      ...(input.note ? { note: input.note } : {}),
      payment_method: method,
      ...(input.paymentTypeId ? { payment_type_id: input.paymentTypeId } : {}),
      idempotency_key: provisionalId,
    },
    snapshot,
    line_snapshots: lineSnapshots,
    inventory_snapshots: lineSnapshots
      .filter((line) => line.stock_tracked)
      .map((line) => ({
        variant_id: line.variant_id,
        quantity_on_hand: line.quantity_on_hand,
        provisional_quantity: line.quantity,
      })),
  };
  if (usingFullyOfflineNativeDatabase()) {
    const { data: nativeOrder } = await nativeLocalApi<{
      order_number: string;
      subtotal: string;
      discount_total: string;
      tax_total: string;
      grand_total: string;
      currency_code: string;
      delivery_payment_status?: DeliveryPaymentStatus;
      lines?: Array<{ variant_id: string; asset_id?: string; unit_price: string }>;
    }>("/pos/orders", {
      method: "POST",
      body: JSON.stringify(payload.request),
    });
    projection.order_number = nativeOrder.order_number;
    projection.snapshot = { ...projection.snapshot, ...nativeOrder };
    projection.delivery_payment_status =
      nativeOrder.delivery_payment_status ?? projection.delivery_payment_status;
    projection.payment.amount = money(
      cents(nativeOrder.grand_total) -
        (projection.delivery_payment_status === "UN_PAID" ? cents(projection.delivery_fee) : 0),
    );
    for (const line of projection.line_snapshots) {
      const canonical = nativeOrder.lines?.find(
        (item) => item.variant_id === line.variant_id && item.asset_id === line.asset_id,
      );
      if (canonical) {
        line.unit_price = canonical.unit_price;
        line.line_subtotal = money(cents(canonical.unit_price) * Number(line.quantity));
      }
    }
    if (isIndexedDbAvailable()) {
      // The native order is already committed; a best-effort receipt cache must
      // not turn that successful sale into a checkout failure.
      await putCachedEntity(input.scope, OFFLINE_CHECKOUT_ENTITY, provisionalId, projection).catch(
        () => undefined,
      );
    }
    // This is a local acknowledgement, not a synchronization outbox entry.
    const operation: OfflineOperation = {
      operationId: provisionalId,
      scopeKey: offlineScopeKey(input.scope),
      merchantId: input.scope.merchantId,
      membershipId: input.scope.membershipId,
      shopId: input.shop.id,
      entityType: OFFLINE_CHECKOUT_ENTITY,
      entityId: provisionalId,
      operationType: "CREATE",
      payload,
      payloadHash: "",
      clientCreatedAt: savedAt,
      status: "SYNCED",
      retryCount: 0,
    };
    return { operation, projection };
  }
  const operation = await queueOperationWithEntity(
    input.scope,
    {
      shopId: input.shop.id,
      operationId: provisionalId,
      entityType: OFFLINE_CHECKOUT_ENTITY,
      entityId: provisionalId,
      operationType: "CREATE",
      payload,
    },
    projection,
  );
  if (usingNativeDatabaseBridge()) {
    // The sale is already queued above. A failure of this second copy must not
    // be shown as a failed sale, or the cashier sells the cart again. This also
    // protects installed apps whose native part rejects the copy.
    const nativeOrder = await callNativeDatabase<{ order_number?: string }>("checkout", {
      projection: { ...projection, merchant_id: input.scope.merchantId },
      payload,
    }).catch(() => null);
    projection.order_number = nativeOrder?.order_number;
  }
  requestBackgroundSync();
  return { operation, projection };
}

/** Sales made on this device. Sync also delivers those of other devices. */
export async function listOfflineCheckouts(scope: OfflineScope) {
  if (usingFullyOfflineNativeDatabase() && !isIndexedDbAvailable()) return [];
  const [entities, operations] = await Promise.all([
    getCachedEntities<Record<string, unknown>>(scope, OFFLINE_CHECKOUT_ENTITY),
    listOperations(scope),
  ]);
  const operationByEntity = new Map(
    operations
      .filter((operation) => operation.entityType === OFFLINE_CHECKOUT_ENTITY)
      .map((operation) => [operation.entityId, operation]),
  );
  return entities
    .filter((entity) => operationByEntity.has(entity.entityId))
    .map((entity) => {
      const operation = operationByEntity.get(entity.entityId);
      return {
        entityId: entity.entityId,
        payload: entity.payload,
        operationStatus: (operation?.status ?? "SYNCED") as OfflineOperationStatus,
        lastError: operation?.lastError,
        serverPayload: operation?.serverPayload,
        cachedAt: entity.cachedAt,
      };
    })
    .sort((left, right) => right.cachedAt.localeCompare(left.cachedAt));
}
