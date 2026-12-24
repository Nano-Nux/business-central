import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { clearOfflineScope, listOperations, putCachedEntity } from "./offline-db";
import {
  calculateOfflineCheckoutSnapshot,
  listOfflineCheckouts,
  pendingCheckoutQuantities,
  queueOfflineCheckout,
} from "./offline-checkout";
import type { Promotion, Shop, Variant } from "./types";

const scope = { merchantId: "merchant-checkout", membershipId: "cashier-checkout" };
const shop: Shop = {
  id: "00000000-0000-0000-0000-000000000003",
  name: "Main shop",
  code: "MAIN",
  is_active: true,
  module_codes: ["CORE"],
  include_tax: true,
  tax_rate: "10",
};
const item: Variant = {
  id: "00000000-0000-0000-0000-000000000004",
  product_id: "00000000-0000-0000-0000-000000000005",
  name: "Blue",
  product_name: "Widget",
  sku: "W-BLUE",
  base_unit_id: "00000000-0000-0000-0000-000000000006",
  unit_of_measure: "Each",
  is_stock_tracked: true,
  quantity_on_hand: "5",
  price: "10.00",
};

beforeEach(async () => {
  await clearOfflineScope(scope).catch(() => undefined);
});

describe("offline POS checkout", () => {
  it.each([undefined, "", "   "])(
    "stores an unnamed customer as null (%s)",
    async (customerName) => {
      const saved = await queueOfflineCheckout({
        scope,
        shop,
        currencyCode: "USD",
        lines: [{ item, quantity: 1 }],
        paymentMethod: "CASH",
        customerName,
      });
      expect(saved.projection.customer_name).toBeNull();
      const [operation] = await listOperations(scope);
      expect(operation.payload.request).toMatchObject({ customer_name: null });
      const [restored] = await listOfflineCheckouts(scope);
      expect(restored.payload.customer_name).toBeNull();
    },
  );

  it("limits a promotion to its products and refuses it for other carts", async () => {
    const promotion = {
      id: "00000000-0000-0000-0000-000000000009",
      name: "Widget week",
      promotion_type: "PERCENTAGE",
      value: "50",
      is_active: true,
      products: [{ product_id: item.product_id }],
    } as Promotion;
    const other = { ...item, id: "other", product_id: "other-product", price: "30.00" };
    const quote = (lines: Variant[]) =>
      calculateOfflineCheckoutSnapshot({
        shop: { ...shop, include_tax: false },
        currencyCode: "USD",
        lines: lines.map((line) => ({ item: line, quantity: 1 })),
        paymentMethod: "CASH",
        promotion,
      } as Parameters<typeof calculateOfflineCheckoutSnapshot>[0]);
    expect(quote([item, other])).toMatchObject({ discount_total: "5.00", grand_total: "35.00" });
    expect(() => quote([other])).toThrow("does not apply");
  });

  it("atomically saves a complete provisional cash checkout and typed operation", async () => {
    const saved = await queueOfflineCheckout({
      scope,
      shop,
      currencyCode: "USD",
      lines: [{ item, quantity: 2 }],
      deliveryFee: "1.00",
      manualPromotion: "2.00",
      customerName: "Ada",
      customerPhone: "555-0100",
      note: "Leave at counter",
      paymentMethod: "CASH",
    });

    expect(saved.projection).toMatchObject({
      status: "PENDING_SYNCHRONIZATION",
      customer_name: "Ada",
      delivery_fee: "1.00",
      payment: { method: "CASH", status: "PROVISIONAL_CASH" },
      snapshot: {
        subtotal: "20.00",
        discount_total: "2.00",
        tax_total: "1.80",
        grand_total: "20.80",
      },
    });
    const [operation] = await listOperations(scope);
    expect(operation).toMatchObject({
      entityType: "POS_CHECKOUT",
      entityId: saved.projection.provisional_id,
      shopId: shop.id,
      operationType: "CREATE",
      status: "PENDING",
    });
    expect(saved.projection.delivery).toBeUndefined();
    expect(operation.payload.request).toMatchObject({ delivery_fee: "1.00" });
    expect(operation.payload.request).not.toHaveProperty("delivery_id");
    expect(operation.payloadHash).toMatch(/^[a-f0-9]{64}$/);
    await expect(listOfflineCheckouts(scope)).resolves.toHaveLength(1);
    // Synchronization also delivers the checkouts of other devices.
    await putCachedEntity(scope, "POS_CHECKOUT", "other-device", { line_snapshots: [] });
    await expect(listOfflineCheckouts(scope)).resolves.toHaveLength(1);
  });

  it("keeps a supplied checkout identity for ambiguous online response recovery", async () => {
    const checkoutID = "00000000-0000-0000-0000-000000000007";
    const saved = await queueOfflineCheckout({
      scope,
      provisionalId: checkoutID,
      shop,
      currencyCode: "USD",
      lines: [{ item, quantity: 1 }],
      paymentMethod: "CASH",
    });

    const [operation] = await listOperations(scope);
    expect(saved.projection.provisional_id).toBe(checkoutID);
    expect(operation.operationId).toBe(checkoutID);
    expect((operation.payload.request as { idempotency_key: string }).idempotency_key).toBe(
      checkoutID,
    );
  });

  it("reserves stock across browser-restorable provisional checkouts", async () => {
    await queueOfflineCheckout({
      scope,
      shop,
      currencyCode: "USD",
      lines: [{ item, quantity: 4 }],
      paymentMethod: "CASH",
    });

    await expect(pendingCheckoutQuantities(scope)).resolves.toEqual(new Map([[item.id, 4]]));
    await expect(
      queueOfflineCheckout({
        scope,
        shop,
        currencyCode: "USD",
        lines: [{ item, quantity: 2 }],
        paymentMethod: "CASH",
      }),
    ).rejects.toThrow("only 1 provisionally available");
  });

  it("records external payment only as an authorization intent", async () => {
    const saved = await queueOfflineCheckout({
      scope,
      shop,
      currencyCode: "USD",
      lines: [{ item, quantity: 1 }],
      paymentMethod: "CARD",
    });

    expect(saved.projection).toMatchObject({
      status: "PENDING_PAYMENT_AUTHORIZATION",
      payment: { method: "CARD", status: "PENDING_AUTHORIZATION" },
    });
  });
});
