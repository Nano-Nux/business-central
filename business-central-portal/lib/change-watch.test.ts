import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const answers: Array<Record<string, string> | Error> = [];
const calls: string[] = [];
vi.mock("./api", () => ({
  apiPage: async (path: string) => {
    calls.push(path);
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return { data: { versions: next } };
  },
}));

import { checkForChanges, resetChangeWatch, setsOfPath } from "./change-watch";

const events: string[][] = [];

beforeEach(() => {
  resetChangeWatch();
  answers.length = 0;
  calls.length = 0;
  events.length = 0;
  vi.stubGlobal("window", {
    dispatchEvent: (event: CustomEvent<{ sets: string[] }>) => events.push(event.detail.sets),
  });
  vi.stubGlobal("navigator", { onLine: true });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("change check", () => {
  it("announces only the data sets that changed", async () => {
    answers.push({ lists: "1", sales: "1" }, { lists: "1", sales: "1" }, { lists: "1", sales: "2" });
    await checkForChanges("account");
    await checkForChanges();
    await checkForChanges();
    expect(calls).toHaveLength(3);
    expect(events).toEqual([["sales"]]);
  });

  it("does not compare with another account", async () => {
    answers.push({ lists: "1" }, { lists: "2" });
    await checkForChanges("first");
    await checkForChanges("second");
    expect(events).toEqual([]);
  });

  it("asks nothing while hidden or offline", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    await checkForChanges("account");
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal("document", { visibilityState: "hidden" });
    await checkForChanges("account");
    expect(calls).toEqual([]);
  });

  it("leaves an older server alone", async () => {
    answers.push(Object.assign(new Error("Not found"), { status: 404 }));
    await checkForChanges("account");
    await checkForChanges("account");
    expect(calls).toHaveLength(1);
  });

  it("knows which lists show a data set", () => {
    expect(setsOfPath("/pos/catalog?page_size=200")).toEqual(["catalog", "stock"]);
    expect(setsOfPath("/pricing/price-lists/1/prices?page_size=200")).toEqual(["lists", "catalog"]);
    expect(setsOfPath("/pricing/price-lists?page_size=100")).toEqual(["lists"]);
    expect(setsOfPath("/repairs/orders?page_size=100")).toEqual(["repairs"]);
    expect(setsOfPath("/inventory/movements?page_size=200")).toEqual(["history"]);
    expect(setsOfPath("/inventory/locations?page_size=200")).toEqual(["lists"]);
    expect(setsOfPath("/customers?page_size=500")).toEqual(["customers"]);
    expect(setsOfPath("/changes")).toEqual([]);
  });
});
