import { afterEach, expect, it, vi } from "vitest";
import * as database from "./offline-db";
import * as nativeDatabase from "./native-database";
import * as localApi from "./native-local-api";
import { queueOfflineCheckout } from "./offline-checkout";
import type { Shop, Variant } from "./types";

afterEach(() => vi.restoreAllMocks());

it("acknowledges a committed native sale when receipt caching fails", async () => {
  vi.spyOn(nativeDatabase, "usingFullyOfflineNativeDatabase").mockReturnValue(true);
  vi.spyOn(database, "isIndexedDbAvailable").mockReturnValue(true);
  vi.spyOn(database, "putCachedEntity").mockRejectedValue(new Error("quota exceeded"));
  const native = vi.spyOn(localApi, "nativeLocalApi").mockImplementation(
    async (path) =>
      ({
        data:
          path === "/pos/quote"
            ? {
                subtotal: "10.00",
                discount_total: "0.00",
                tax_total: "0.00",
                grand_total: "10.00",
                currency_code: "USD",
              }
            : {
                order_number: "SALE-1",
                subtotal: "10.00",
                discount_total: "0.00",
                tax_total: "0.00",
                grand_total: "10.00",
                currency_code: "USD",
              },
        meta: {},
      }) as never,
  );
  const result = await queueOfflineCheckout({
    scope: { merchantId: "merchant", membershipId: "user" },
    shop: {
      id: "shop",
      name: "Shop",
      code: "S",
      is_active: true,
      module_codes: [],
      include_tax: false,
      tax_rate: "0",
    } as Shop,
    currencyCode: "USD",
    lines: [
      {
        item: { id: "variant", product_id: "product", name: "Item", price: "10.00" } as Variant,
        quantity: 1,
      },
    ],
    paymentMethod: "CASH",
  });
  expect(result.projection.order_number).toBe("SALE-1");
  expect(result.operation.status).toBe("SYNCED");
  expect(native.mock.calls.filter(([path]) => path === "/pos/orders")).toHaveLength(1);
});
