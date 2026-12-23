import type { Shop } from "./types";
import { isIndexedDbAvailable, putCachedEntity, type OfflineScope } from "./offline-db";
import { nativeLocalApi } from "./native-local-api";

export async function saveNativeDeliveryPreference(
  scope: OfflineScope,
  shop: Shop,
  enabled: boolean,
) {
  await nativeLocalApi(`/shops/${shop.id}`, {
    method: "PATCH",
    body: JSON.stringify({ delivery_payment_status_auto_complete: enabled }),
  });
  if (isIndexedDbAvailable())
    await putCachedEntity(
      scope,
      "SHOP_SETTINGS",
      shop.id,
      { ...shop, delivery_payment_status_auto_complete: enabled },
      shop.sync_version ?? 0,
    );
  window.dispatchEvent(
    new CustomEvent("bc-delivery-preference-changed", {
      detail: { merchantId: scope.merchantId, shopId: shop.id, enabled },
    }),
  );
  window.dispatchEvent(new Event("bc-offline-data-changed"));
}

export function nativeDeliverySettingKey(merchant: string, shop: string) {
  return `shop:${merchant}:${shop}:delivery_payment_status_auto_complete`;
}

export async function applyNativeDeliverySettings(_merchant: string, shops: Shop[]) {
  // The authenticated native /shops response already includes local settings.
  return shops;
}
