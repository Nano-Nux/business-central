import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { queueOperationWithEntity } from "./offline-db";
import { loadResourcePages } from "./resource-pages";
import {
  invalidateSharedCatalog,
  readSavedShared,
  readShared,
  resetSharedCatalog,
  sharedRequest,
  storageRows,
} from "./shared-catalog";
import type { ApiEnvelope, StorageItem } from "./types";

const products = Array.from({ length: 30 }, (_, index) => ({
  id: `product-${index}`,
  name: `Product ${String(index).padStart(2, "0")}`,
}));
const stock = products.map((product, index) => ({
  id: `variant-${index}`,
  product_id: product.id,
  product_name: product.name,
  variant_name: "Standard",
  catalog: index % 2 ? "Drinks" : "Food → Snacks",
  unit: "Pcs",
  stock_count: String(index),
  sell_price: "2.50",
  expired_date: "2027-03-04T00:00:00Z",
})) as unknown as StorageItem[];

function data(fingerprint = "one") {
  return {
    fingerprint,
    products,
    variants: stock.map((row) => ({ id: row.id, product_id: row.product_id, name: "Standard" })),
    pos: stock.map((row) => ({ id: row.id, product_id: row.product_id, quantity_on_hand: "5" })),
    storage: stock,
    assets: [],
  };
}

const requests: string[] = [];
let served = data();
const server = async <T>(path: string) => {
  requests.push(path);
  const sent = new URL(path, "http://resource.local").searchParams.get("fingerprint");
  const body =
    sent === served.fingerprint ? { fingerprint: sent, not_modified: true } : { ...served };
  return { data: body, meta: { total_pages: 1 } } as ApiEnvelope<T>;
};

let account = 0;
const stored = new Map<string, string>();

beforeEach(() => {
  account += 1;
  requests.length = 0;
  served = data();
  resetSharedCatalog();
  stored.clear();
  stored.set(
    "bc.session",
    JSON.stringify({ user: { merchant_id: "merchant", membership_id: `member-${account}` } }),
  );
  stored.set("bc.current-shop", "shop");
  vi.stubGlobal("localStorage", { getItem: (key: string) => stored.get(key) ?? null });
});

const scope = () => ({ merchantId: "merchant", membershipId: `member-${account}` });
const read = <T>(path: string) => readShared<T[]>(path, server, 2_000);

describe("shared product list", () => {
  it("answers every product table and each product's options with one call", async () => {
    const paths = [
      "/catalog/products?page_index=0&page_size=500&shop_id=shop",
      "/pos/catalog?page_index=0&page_size=500&shop_id=shop",
      "/inventory/storage?page_index=0&page_size=500&shop_id=shop",
      "/inventory/assets?page_index=0&page_size=500&shop_id=shop",
    ];
    await Promise.all(paths.map(read));
    // A table that reads one list for each row must not call the server for each row.
    for (const product of products)
      await read(`/catalog/products/${product.id}/variants?page_index=0&page_size=100`);
    expect(requests).toHaveLength(1);
  });

  it("asks with its fingerprint after a change and keeps the copy when nothing changed", async () => {
    await read("/catalog/products?page_index=0&page_size=100&shop_id=shop");
    invalidateSharedCatalog();
    const again = await read<{ id: string }>(
      "/catalog/products?page_index=0&page_size=100&shop_id=shop",
    );
    expect(requests[1]).toContain("fingerprint=one");
    expect(again?.data).toHaveLength(30);
    served = { ...data("two"), products: products.slice(0, 3) };
    invalidateSharedCatalog();
    const changed = await read("/catalog/products?page_index=0&page_size=100&shop_id=shop");
    expect(changed?.data).toHaveLength(3);
  });

  it("pages, searches and sorts stock on the device", async () => {
    const page = await read<StorageItem>(
      "/inventory/storage?page_index=1&page_size=10&shop_id=shop&sort=stock_count:desc",
    );
    expect(page?.meta).toMatchObject({ total: 30, total_pages: 3 });
    expect(page?.data[0].stock_count).toBe("19");
    const found = await read<StorageItem>(
      "/inventory/storage?page_index=0&page_size=10&shop_id=shop&query=product+07",
    );
    expect(found?.data.map((row) => row.id)).toEqual(["variant-7"]);
    expect(requests).toHaveLength(1);
    const filtered = storageRows(
      stock,
      new URLSearchParams({ filter: "catalog:snacks,expired_date:2027-03" }),
    );
    expect(filtered).toHaveLength(15);
  });

  it("leaves server searches and single records to the server", () => {
    expect(sharedRequest("/catalog/products?query=a&page_size=10")).toBeNull();
    expect(sharedRequest("/catalog/products/product-1")).toBeNull();
    expect(sharedRequest("/units?page_size=100")).toBeNull();
  });

  it("shows unsent changes without writing them into the saved copy", async () => {
    await queueOperationWithEntity(
      scope(),
      {
        entityType: "STOCK_RECEIPT",
        entityId: "receipt",
        operationType: "CREATE",
        shopId: "shop",
        payload: { variant_id: "variant-1", quantity: "3" },
      },
      {},
    );
    await queueOperationWithEntity(
      scope(),
      {
        entityType: "CATALOG_PRODUCT",
        entityId: "product-2",
        operationType: "DELETE",
        payload: {},
      },
      {},
    );
    const rows = await read<{ id: string; quantity_on_hand: string }>(
      "/pos/catalog?page_index=0&page_size=500&shop_id=shop",
    );
    expect(rows?.data.find((row) => row.id === "variant-1")?.quantity_on_hand).toBe("8.000");
    expect(rows?.data.some((row) => row.id === "variant-2")).toBe(false);
    expect(served.pos).toHaveLength(30);
    expect(served.pos[1].quantity_on_hand).toBe("5");
  });

  it("opens the saved copy when the server cannot be reached", async () => {
    await read("/catalog/products?page_index=0&page_size=100&shop_id=shop");
    resetSharedCatalog();
    const offline = async () => {
      throw Object.assign(new Error("offline"), { name: "NetworkUnavailableError" });
    };
    const path = "/pos/catalog?page_index=0&page_size=10&shop_id=shop";
    await expect(readShared(path, offline, 2_000)).rejects.toThrow("offline");
    expect((await readSavedShared<unknown[]>(path))?.data).toHaveLength(10);
  });

  it("uses the separate calls with an older server", async () => {
    let calls = 0;
    const older = async () => {
      calls += 1;
      throw Object.assign(new Error("Not found"), { status: 404 });
    };
    const path = "/catalog/products?page_index=0&page_size=100&shop_id=shop";
    expect(await readShared(path, older, 2_000)).toBeNull();
    expect(await readShared(path, older, 2_000)).toBeNull();
    expect(calls).toBe(1);
  });

  it("reads every page of a large shop", async () => {
    const pages = async <T>(path: string) => {
      requests.push(path);
      const index = Number(new URL(path, "http://r.local").searchParams.get("page_index"));
      return {
        data: { ...data(`page-${index}`), products: [{ id: `p${index}`, name: "x" }] },
        meta: { total_pages: 3 },
      } as ApiEnvelope<T>;
    };
    const all = await loadResourcePages<{ id: string }>(
      "/catalog/products?page_index=0&page_size=100&shop_id=shop",
      true,
      async <V>(path: string) => (await readShared<V>(path, pages, 2_000)) as ApiEnvelope<V>,
    );
    expect(all.data.map((row) => row.id)).toEqual(["p0", "p1", "p2"]);
    expect(requests).toHaveLength(3);
  });
});
