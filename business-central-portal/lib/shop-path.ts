/** Adds the shop to a list path, so the server answers with that shop's products. */
export function forShop(path: string, shopId: string | undefined) {
  if (!path || !shopId) return path;
  return `${path}${path.includes("?") ? "&" : "?"}shop_id=${encodeURIComponent(shopId)}`;
}

/** True when a cached list belongs to the shop, or was saved without a shop. */
export function isListOfShop(path: string, shopId: string | undefined) {
  const listed = new URL(path, "http://resource.local").searchParams.get("shop_id");
  return !listed || listed === shopId;
}
