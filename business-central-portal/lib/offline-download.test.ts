import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { downloadShopData } from "./offline-download";
import { getCachedResource, invalidateTransactionResources } from "./offline-db";

const requests: string[] = [];
const names = new Map<string, string>();
const scopeHasDetails = true;

vi.mock("./api", async (original) => ({
  ...(await original<typeof import("./api")>()),
  backgroundPage: async (path: string) => {
    requests.push(path);
    const list = path.split("?")[0];
    if (list === "/catalog/products")
      return { data: [...names].map(([id, name]) => ({ id, name })), meta: { total_pages: 1 } };
    if (list === "/transaction-history")
      return { data: [{ id: "sale-1" }], meta: { total_pages: 1 } };
    if (list === "/customers")
      return { data: [{ id: "customer-1", name: "Ann" }], meta: { total_pages: 1 } };
    if (list === "/transaction-history-details" && scopeHasDetails)
      return { data: [{ entry: { id: "sale-1" } }] };
    return { data: [], meta: { total_pages: 1 } };
  },
}));

const variants = () => requests.filter((path) => path.includes("/variants"));
let account = 0;

describe("saving a shop for offline use", () => {
  beforeEach(() => {
    requests.length = 0;
    names.clear();
    names.set("product-1", "Tea").set("product-2", "Coffee");
    account += 1;
  });
  const scope = () => ({ merchantId: "merchant", membershipId: `member-${account}` });

  it("reads every list once and the details of every record", async () => {
    const state = await downloadShopData(scope(), "shop");
    expect(state?.complete).toBe(true);
    const lists = requests.filter((path) => !path.includes("from%3A"));
    expect(new Set(lists).size).toBe(lists.length);
    expect(variants()).toHaveLength(2);
    // Screens that use another page size still find their own copy.
    for (const size of [200, 500]) {
      const path = `/pos/catalog?page_index=0&page_size=${size}&shop_id=shop`;
      expect(await getCachedResource(scope(), path)).not.toBeNull();
    }
  });

  it("reads details again only for changed records", async () => {
    await downloadShopData(scope(), "shop");
    requests.length = 0;
    names.set("product-2", "Coffee beans").set("product-3", "Milk");
    await downloadShopData(scope(), "shop");
    expect(variants().map((path) => path.split("/")[3])).toEqual(["product-2", "product-3"]);
    expect(requests).not.toContain("/invoices/sale-1");
  });

  it("reads everything again for another shop and after some hours", async () => {
    await downloadShopData(scope(), "shop");
    requests.length = 0;
    await downloadShopData(scope(), "other-shop");
    expect(variants()).toHaveLength(2);
    requests.length = 0;
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 5 * 60 * 60_000);
    await downloadShopData(scope(), "other-shop");
    clock.mockRestore();
    expect(variants()).toHaveLength(2);
  });

  it("restores details that a corrected sale removed", async () => {
    await downloadShopData(scope(), "shop");
    await invalidateTransactionResources(scope(), "sale-1");
    requests.length = 0;
    await downloadShopData(scope(), "shop");
    expect(requests).toContain("/invoices/sale-1");
    expect(await getCachedResource(scope(), "/invoices/sale-1")).not.toBeNull();
  });
});

describe("downloading in few calls", () => {
  it("saves customers from their list, without a call for each", async () => {
    requests.length = 0;
    names.clear();
    const scope = { merchantId: "merchant", membershipId: "customers" };
    await downloadShopData(scope, "shop");
    expect(requests.filter((path) => path.startsWith("/customers/"))).toEqual([]);
    expect(requests.filter((path) => path.startsWith("/transaction-history-details"))).toHaveLength(
      1,
    );
    expect((await getCachedResource(scope, "/customers/customer-1"))?.data).toMatchObject({
      name: "Ann",
    });
    expect((await getCachedResource(scope, "transaction-history-detail:sale-1"))?.data).toEqual({
      entry: { id: "sale-1" },
    });
    // The bulk answer made the single read unnecessary.
    expect(requests).not.toContain("/transaction-history/sale-1");
  });
});
