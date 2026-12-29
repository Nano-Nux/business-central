type Scannable = { sku?: string; barcode?: string; barcodes?: string[] };

/** Finds a scanned code in the saved catalog when the server cannot be asked. */
export function matchCatalogBarcode<T extends Scannable>(items: T[], code: string): T[] {
  const wanted = code.trim().toLowerCase();
  if (!wanted) return [];
  const same = (value?: string) => value?.trim().toLowerCase() === wanted;
  const byBarcode = items.filter((item) => same(item.barcode) || item.barcodes?.some(same));
  // Shops without printed barcodes scan their own SKU labels.
  return byBarcode.length ? byBarcode : items.filter((item) => same(item.sku));
}
