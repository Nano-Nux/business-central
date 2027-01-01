import { expect, test } from "@playwright/test";

// An invoice is printed from inside a pop-up. It must not be cut off where the
// page behind the pop-up ends, nor start after a blank page.
const invoiceID = "88888888-8888-8888-8888-888888888888";
const shopID = "22222222-2222-2222-2222-222222222222";
const letter = { width: 816, height: 1056 };
const user = {
  id: "user",
  membership_id: "member",
  merchant_id: "merchant",
  email: "owner@example.com",
  display_name: "Owner",
  is_active: true,
  platform_admin: false,
  roles: [{ id: "role", code: "merchant", name: "Merchant", permission_codes: ["tenant.read"] }],
};

for (const itemCount of [3, 120]) {
  test(`an invoice with ${itemCount} items prints whole, on its own pages`, async ({ page }) => {
    const invoice = {
      id: invoiceID,
      number: "INV-PRINT",
      shop_id: shopID,
      shop_name: "Main",
      currency_code: "USD",
      created_at: "2026-08-15T10:00:00Z",
      status: "Paid",
      kind: "pos",
      subtotal: "120.00",
      discount_total: "0",
      tax_total: "0",
      grand_total: "120.00",
      items: Array.from({ length: itemCount }, (_, index) => ({
        name: `Item ${index + 1}`,
        quantity: "1",
        unit_price: "1.00",
      })),
    };
    await page.route("**/api/v1/**", async (route) => {
      const path = new URL(route.request().url()).pathname.replace("/api/v1", "");
      let data: unknown = [];
      if (path === "/auth/me") data = user;
      if (path === "/merchant") data = { id: "merchant", name: "Merchant", currency_code: "USD" };
      if (path === "/shops")
        data = [{ id: shopID, name: "Main", code: "MAIN", currency_code: "USD", is_active: true }];
      if (path === "/transaction-history")
        data = [
          {
            id: invoiceID,
            reference: invoice.number,
            event_type: "TRANSACTION",
            status: "FULFILLED",
            occurred_at: invoice.created_at,
            amount: invoice.grand_total,
            currency_code: "USD",
          },
        ];
      if (path === "/invoices") data = [invoice];
      if (path === `/invoices/${invoiceID}`) data = invoice;
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          data,
          meta: { page_index: 0, page_size: 200, total: 1, total_pages: 1 },
        }),
      });
    });
    await page.addInitScript(
      ({ savedUser, selected }) => {
        localStorage.setItem(
          "bc.session",
          JSON.stringify({
            access_token: "test-token",
            refresh_token: "test-refresh",
            token_type: "Bearer",
            expires_at: "2099-01-01T00:00:00Z",
            user: savedUser,
          }),
        );
        localStorage.setItem("bc.current-shop", selected);
      },
      { savedUser: user, selected: shopID },
    );

    await page.goto("/transaction-history");
    await page.getByRole("button", { name: "Actions for INV-PRINT" }).click();
    await page.getByRole("menuitem", { name: "View invoice", exact: true }).click();
    const canvas = page.locator(".invoice-print canvas");
    await expect.poll(async () => (await canvas.boundingBox())?.height ?? 0).toBeGreaterThan(100);

    await page.setViewportSize(letter);
    await page.emulateMedia({ media: "print" });
    const box = (await canvas.boundingBox())!;
    expect(box.x).toBe(0);
    expect(box.y).toBe(0);
    expect(box.width).toBeGreaterThan(200);

    const pdf = await page.pdf({ width: `${letter.width}px`, height: `${letter.height}px` });
    const pages = pdf.toString("latin1").match(/\/Type\s*\/Page\b/g)?.length;
    expect(pages).toBe(Math.ceil(box.height / letter.height));
  });
}
