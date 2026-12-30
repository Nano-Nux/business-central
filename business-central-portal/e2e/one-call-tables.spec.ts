import { expect, test } from "@playwright/test";

// A table must never call the server once for each of its rows.
test("a products table with many rows makes no call per row", async ({ page }) => {
  const merchantID = "11111111-1111-1111-1111-111111111111";
  const shopID = "22222222-2222-2222-2222-222222222222";
  const user = {
    id: "44444444-4444-4444-4444-444444444444",
    membership_id: "55555555-5555-5555-5555-555555555555",
    merchant_id: merchantID,
    email: "owner@example.com",
    display_name: "Owner",
    is_active: true,
    platform_admin: false,
    roles: [
      {
        id: "66666666-6666-6666-6666-666666666666",
        code: "merchant",
        name: "Merchant",
        permission_codes: ["tenant.read", "tenant.write"],
      },
    ],
  };
  const products = Array.from({ length: 60 }, (_, index) => ({
    id: `product-${String(index).padStart(2, "0")}`,
    merchant_id: merchantID,
    name: `Product ${String(index).padStart(2, "0")}`,
    product_type: "STOCK",
    is_active: true,
  }));
  const variants = products.map((product) => ({
    id: `variant-of-${product.id}`,
    product_id: product.id,
    name: "Standard",
    sku: product.id,
    is_active: true,
    attributes: [],
  }));
  const calls: string[] = [];
  await page.route("http://localhost:8080/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/v1", "");
    calls.push(path);
    const data: Record<string, unknown> = {
      "/merchant": {
        id: merchantID,
        name: "Catalog Merchant",
        slug: "catalog",
        default_currency_code: "USD",
        timezone: "UTC",
        pos_complexity_level: "COMPLEX",
        is_active: true,
      },
      "/auth/me": user,
      "/currencies": [{ code: "USD", name: "US Dollar", symbol: "$", decimal_places: 2 }],
      "/shops": [
        { id: shopID, name: "Main Shop", code: "MAIN", timezone: "UTC", is_active: true, module_codes: [] },
      ],
      "/catalog/shared-list": {
        fingerprint: "a".repeat(32),
        products,
        variants,
        pos: [],
        storage: [],
        assets: [],
      },
    };
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        data: data[path] ?? [],
        meta: { page_index: 0, page_size: 500, total: 0, total_pages: 1 },
      }),
    });
  });
  await page.addInitScript(
    ({ user }) => {
      localStorage.setItem(
        "bc.session",
        JSON.stringify({
          access_token: "test-token",
          refresh_token: "test-refresh",
          token_type: "Bearer",
          expires_at: "2099-01-01T00:00:00Z",
          user,
        }),
      );
    },
    { user },
  );

  await page.goto("/products");
  await expect(page.locator(".content tbody tr")).toHaveCount(10);
  await expect(page.getByText("Product 00").first()).toBeVisible();
  await page.waitForTimeout(2_000);

  // No single product is read, and no list is read once for each row.
  expect(calls.filter((path) => path.includes("product-") || path.includes("variant-"))).toEqual([]);
  // One row each would be ten calls or more; a list may be read again once after a change.
  const times = (path: string) => calls.filter((called) => called === path).length;
  expect(times("/catalog/shared-list")).toBeGreaterThan(0);
  expect(Math.max(...calls.map(times))).toBeLessThanOrEqual(3);
});
