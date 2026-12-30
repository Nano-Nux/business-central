import { afterEach, describe, expect, it, vi } from "vitest";
import { api, apiPage, post } from "./api";

describe("API mutation deduplication", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("coalesces identical mutations while the first request is in flight", async () => {
    let resolveFetch!: (response: Response) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("navigator", { onLine: true });

    const body = { name: "travel-mate-p214", product_type: "PHYSICAL" };
    const first = post<{ id: string }>("/catalog/products", body);
    const second = post<{ id: string }>("/catalog/products", body);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    resolveFetch(
      new Response(JSON.stringify({ data: { id: "product-1" } }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      }),
    );

    await expect(Promise.all([first, second])).resolves.toEqual([
      { id: "product-1" },
      { id: "product-1" },
    ]);
  });
});

describe("session renewal with two open tabs", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubBrowser(session: object) {
    const saved = new Map([["bc.session", JSON.stringify(session)]]);
    vi.stubGlobal("window", { dispatchEvent: vi.fn() });
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
      removeItem: (key: string) => saved.delete(key),
    });
    return saved;
  }
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

  it("uses the session another tab renewed instead of signing out", async () => {
    const saved = stubBrowser({ access_token: "old", refresh_token: "old-refresh" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        if (url.endsWith("/auth/refresh")) {
          // The other tab was faster: the renewal token is already used.
          saved.set(
            "bc.session",
            JSON.stringify({ access_token: "new", refresh_token: "new-refresh" }),
          );
          return json(401, { error: { message: "Invalid refresh token." } });
        }
        const token = new Headers(init.headers).get("Authorization");
        return token === "Bearer new" ? json(200, { data: "ok" }) : json(401, {});
      }),
    );
    await expect(api("/shops")).resolves.toBe("ok");
    expect(saved.get("bc.session")).toContain("new-refresh");
  });

  it("keeps the session when the server cannot renew it right now", async () => {
    const saved = stubBrowser({ access_token: "old", refresh_token: "old-refresh" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => json(url.endsWith("/auth/refresh") ? 503 : 401, {})),
    );
    await expect(api("/shops")).rejects.toThrow("could not renew");
    expect(saved.has("bc.session")).toBe(true);
  });
});

describe("shared reads", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shares a waiting read, but not one that started before a change", async () => {
    const answers: Array<(response: Response) => void> = [];
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => answers.push(resolve)));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("navigator", { onLine: true });
    const answer = (index: number) =>
      answers[index](new Response(JSON.stringify({ data: index }), { status: 200 }));

    const first = apiPage("/invoices");
    const second = apiPage("/invoices");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const saved = post("/invoices", { name: "Box" });
    const afterSave = apiPage("/invoices");
    expect(fetchMock).toHaveBeenCalledTimes(3);

    [0, 1, 2].forEach(answer);
    await saved;
    await expect(Promise.all([first, second, afterSave])).resolves.toEqual([
      { data: 0 },
      { data: 0 },
      { data: 2 },
    ]);
  });
});
