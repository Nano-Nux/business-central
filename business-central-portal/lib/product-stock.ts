import type { Product, StorageItem } from "./types";

/**
 * Sorts one stock list of a shop into its products, so that a table needs no
 * request for each product.
 */
export function stockByProduct<T extends StorageItem>(products: Product[], items: T[]) {
  // A server or a saved list without product_id only says the product's name. A
  // name that two products share cannot tell whose stock it is, so it is left out.
  const byName = new Map<string, string | null>();
  for (const product of products)
    byName.set(product.name, byName.has(product.name) ? null : product.id);
  const grouped = new Map<string, T[]>();
  for (const item of items) {
    const productID = item.product_id ?? byName.get(item.product_name);
    if (!productID) continue;
    const group = grouped.get(productID);
    if (group) group.push(item);
    else grouped.set(productID, [item]);
  }
  return grouped;
}
