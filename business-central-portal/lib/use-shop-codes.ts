"use client";

import { takenValues } from "./form-rules";
import { useShop } from "./shop";
import type { Variant } from "./types";
import { useResource } from "./use-resource";

/**
 * SKUs and barcodes other variants in this shop already use. Only the variants
 * the device has loaded are known, so the server still checks the rest.
 */
export function useShopCodes(edited: { productId?: string; variantId?: string }) {
  const { currentShop } = useShop();
  const shop = currentShop?.id ? `&shop_id=${encodeURIComponent(currentShop.id)}` : "";
  const variants = useResource<Variant>(`/pos/catalog?page_index=0&page_size=200${shop}`);
  const others = variants.data.filter(
    (item) => item.id !== edited.variantId && item.product_id !== edited.productId,
  );
  return {
    skus: takenValues(others, (item) => item.sku),
    barcodes: takenValues(others, (item) => item.barcode),
  };
}
