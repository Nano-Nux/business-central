import { beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "./api";
import { batchableRead, batchedRead, resetBatchReads } from "./batch-reads";
import { invalidateSharedLists, readSharedList, resetSharedLists, sharedList } from "./shared-lists";
import type { ApiEnvelope } from "./types";

const calls: string[] = [];
let older = false;

function server() {
  return async <T>(path: string): Promise<ApiEnvelope<T>> => {
    calls.push(path);
    if (!path.startsWith("/batch?")) return { data: [path] as T };
    if (older) throw new ApiError(404, "NOT_FOUND", "Not found");
    const paths = new URL(path, "http://x").searchParams.getAll("get");
    return {
      data: paths.map((get) =>
        get.startsWith("/users")
          ? { path: get, status: 403, body: { error: { code: "FORBIDDEN", message: "No." } } }
          : { path: get, status: 200, body: { data: [get] } },
      ) as T,
    };
  };
}

beforeEach(() => {
  resetBatchReads();
  resetSharedLists();
  calls.length = 0;
  older = false;
});

describe("reads made together", () => {
  it("are one call, each with its own answer or error", async () => {
    const fetch = server();
    const [units, users] = await Promise.allSettled([
      batchedRead("/units", fetch),
      batchedRead("/users", fetch),
    ]);
    expect(calls).toHaveLength(1);
    expect(units).toMatchObject({ status: "fulfilled", value: { data: ["/units"] } });
    expect(users).toMatchObject({ status: "rejected", reason: { status: 403, message: "No." } });
  });

  it("stay single calls on an older server", async () => {
    older = true;
    const fetch = server();
    await Promise.all([batchedRead("/units", fetch), batchedRead("/shops", fetch)]);
    await Promise.all([batchedRead("/units", fetch), batchedRead("/shops", fetch)]);
    expect(calls.filter((path) => path.startsWith("/batch"))).toHaveLength(1);
    expect(calls.filter((path) => path === "/units")).toHaveLength(2);
  });

  it("splits long requests", async () => {
    const fetch = server();
    const ids = Array.from({ length: 80 }, (_, index) => String(index).padStart(36, "a"));
    await Promise.all(ids.map((id) => batchedRead(`/repairs/orders/${id}/parts`, fetch)));
    expect(calls.length).toBeGreaterThan(1);
    expect(calls.length).toBeLessThan(8);
    expect(Math.max(...calls.map((path) => path.length))).toBeLessThan(2_000);
  });

  it("only combines reads the server accepts", () => {
    expect(batchableRead("/repairs/orders/00000000-0000-0000-0000-000000000001/parts")).toBe(true);
    expect(batchableRead("/repairs/orders?page_size=100")).toBe(false);
    expect(batchableRead("/reports/sales-summary")).toBe(false);
    expect(batchableRead("/catalog/products?page_size=100")).toBe(false);
  });
});

describe("small lists", () => {
  it("come in one call and are not read again", async () => {
    const fetch = server();
    await readSharedList("/units?page_index=0&page_size=500", fetch, 2_000);
    await readSharedList("/catalog/brands?page_index=0&page_size=500", fetch, 2_000);
    await readSharedList("/payment-types?active_only=true", fetch, 2_000);
    expect(calls).toHaveLength(1);
  });

  it("gives every screen its own copy", async () => {
    const fetch = server();
    const first = await readSharedList<string[]>("/units", fetch, 2_000);
    first.data.push("changed");
    expect((await readSharedList<string[]>("/units", fetch, 2_000)).data).toEqual(["/units"]);
  });

  it("leaves product and history lists to their own readers", () => {
    expect(sharedList("/catalog/products?page_size=100")).toBe(false);
    expect(sharedList("/transaction-history?page_size=10")).toBe(false);
    expect(sharedList("/customers?page_size=500")).toBe(true);
    expect(sharedList("/customers/abc")).toBe(false);
  });
});

describe("small lists after a change", () => {
  it("are read again", async () => {
    const fetch = server();
    await readSharedList("/units", fetch, 2_000);
    invalidateSharedLists();
    await readSharedList("/units", fetch, 2_000);
    expect(calls).toHaveLength(2);
  });
});
