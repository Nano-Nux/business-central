import { chromium, expect as baseExpect } from "@playwright/test";
import { mkdir } from "node:fs/promises";

const [portal, nativeEndpoint] = process.argv.slice(2);
const expect = baseExpect.configure({ timeout: 45000 });
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: Number(process.env.MOBILE_TEST_WIDTH ?? 1280), height: 900 },
});
const page = await context.newPage();
async function nativeRequest(path, body = {}, method = "GET") {
  return page.evaluate(
    async ({ path, body, method }) => {
      const response = await window.BusinessCentralNativeDatabase.query("localRequest", {
        path,
        body,
        method,
        access_token: JSON.parse(localStorage.getItem("bc.session")).access_token,
        shop_id: localStorage.getItem("bc.current-shop"),
      });
      return response.data;
    },
    { path, body, method },
  );
}
page.setDefaultTimeout(45000);
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const external = [];
await context.route("**/*", async (route) => {
  const request = route.request();
  if (new URL(request.url()).origin !== portal) {
    external.push(request.url());
    return route.abort();
  }
  if (new URL(request.url()).pathname === "/__native_test") {
    const response = await fetch(nativeEndpoint, { method: "POST", body: request.postData() });
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: await response.text(),
    });
  }
  return route.continue();
});
await context.addInitScript(() => {
  window.BusinessCentralNativeDatabase = {
    isAvailable: () => true,
    query: async (method, payload) => {
      if (method !== "localRequest") throw new Error(`Unexpected legacy bridge call: ${method}`);
      const response = await fetch("/__native_test", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      const result = await response.json();
      if (result.error) throw new Error(result.error);
      return result.result;
    },
  };
});
try {
  await page.goto(`${portal}/login`);
  await expect(page.getByRole("heading", { name: "Set up your workspace" })).toBeVisible();
  await page.getByLabel("Business name", { exact: true }).fill("Offline browser shop");
  await page.getByLabel("Shop name", { exact: true }).fill("Main shop");
  await page.getByLabel("Email address").fill("owner@example.test");
  await page.getByLabel("Password", { exact: true }).fill("browser-password-123");
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page.getByRole("heading", { name: "Select a shop" })).toBeVisible();
  await page.getByRole("button", { name: /Main shop MAIN/ }).click();
  await page.goto(`${portal}/products-and-storage`);
  await page.getByRole("button", { name: "New product", exact: true }).click();
  await page.locator('input[name="name"]').fill("Offline coffee");
  await page.locator('input[name="original_price"]').fill("3.00");
  await page.locator('input[name="sell_price"]').fill("10.00");
  await page.locator('input[name="opening_quantity"]').fill("5");
  await page.getByRole("button", { name: "Save product", exact: true }).click();
  await expect(page.locator(".modal-backdrop")).toHaveCount(0);
  await expect(page.getByText("Offline coffee", { exact: true }).first()).toBeVisible();
  await page.goto(`${portal}/pos`);
  await page
    .getByRole("button", { name: /Offline coffee/ })
    .first()
    .click();
  await page.getByRole("button", { name: /^Check\s*out/i }).click();
  await expect(page.getByRole("heading", { name: "Local checkout receipt" })).toBeVisible();
  const history = await page.evaluate(
    async () =>
      (
        await window.BusinessCentralNativeDatabase.query("localRequest", {
          path: "/transaction-history",
          access_token: JSON.parse(localStorage.getItem("bc.session")).access_token,
          shop_id: localStorage.getItem("bc.current-shop"),
        })
      ).data,
  );
  await page.goto(`${portal}/transaction-history/${history[0].id}`);
  await expect(
    page.getByRole("heading", { name: history[0].reference, exact: true }),
  ).toBeVisible();
  await page.goto(`${portal}/reports`);
  await expect(page.getByRole("heading", { name: "Financial Reports", exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Financial Reports", exact: true })).toBeVisible();
  const summary = await page.evaluate(
    async () =>
      (
        await window.BusinessCentralNativeDatabase.query("localRequest", {
          path: "/reports/sales-summary",
          access_token: JSON.parse(localStorage.getItem("bc.session")).access_token,
          shop_id: localStorage.getItem("bc.current-shop"),
        })
      ).data,
  );
  expect(summary.order_count).toBe(1);
  expect(summary.net_sales).toBe("10.00");
  expect(summary.gross_profit).toBe("7.00");
  await page.goto(`${portal}/settings`);
  await page.getByRole("link", { name: /Device backup/ }).click();
  await expect(page.getByRole("heading", { name: "Device backup", exact: true })).toBeVisible();
  await page.getByLabel("Backup password", { exact: true }).fill("backup-password-123");
  await page.getByLabel("Confirm backup password").fill("different-password-123");
  await page.getByRole("button", { name: "Export encrypted backup" }).click();
  await expect(page.getByRole("alert")).toHaveText("The backup passwords do not match.");
  await nativeRequest(
    "/catalog/products",
    {
      name: "Offline phone",
      product_type: "PHYSICAL",
      is_active: true,
      sell_price: "50.00",
      original_price: "20.00",
      category_ids: [],
      standard_variant: { is_stock_tracked: true },
    },
    "POST",
  );
  await page.goto(`${portal}/stock-barcodes`);
  await page.getByRole("button", { name: "Receive serialized stock", exact: true }).click();
  await page
    .getByLabel("Product variant", { exact: true })
    .selectOption({ label: "Offline phone · Offline phone" });
  await page.getByLabel("Original unit cost", { exact: true }).fill("20.00");
  await page
    .getByLabel("Stock units", { exact: true })
    .fill("PHONE-001, SERIAL-001\nPHONE-002, SERIAL-002");
  await page.getByRole("button", { name: "Receive units", exact: true }).click();
  await expect(page.locator(".modal-backdrop")).toHaveCount(0);
  await expect(page.getByText(/PHONE-001/).first()).toBeVisible();
  await page.goto(`${portal}/pos`);
  await page
    .getByRole("button", { name: /PHONE-001/ })
    .first()
    .click();
  await page.getByRole("button", { name: /^Check\s*out/i }).click();
  await expect(page.getByRole("heading", { name: "Local checkout receipt" })).toBeVisible();
  const assets = await nativeRequest("/inventory/assets");
  expect(assets.find((asset) => asset.asset_tag === "PHONE-001").status).toBe("SOLD");
  await page.goto(`${portal}/repairs/catalog`);
  await page.getByRole("button", { name: "New repair service", exact: true }).click();
  await page.getByLabel("Service name", { exact: true }).fill("Screen repair");
  await page.getByLabel("Labor fee", { exact: true }).fill("15.00");
  await page.getByRole("button", { name: "Save service", exact: true }).click();
  await expect(page.locator(".modal-backdrop")).toHaveCount(0);
  await expect(page.getByText("Screen repair", { exact: true })).toBeVisible();
  await page.goto(`${portal}/repairs`);
  await page.getByRole("button", { name: "Create repair ticket", exact: true }).first().click();
  const intake = page.locator(".modal-backdrop");
  await intake.locator('input[name="customer_name"]').fill("Repair browser customer");
  await intake.locator('input[name="customer_phone"]').fill("123456789");
  await intake.locator('select[name="device_type"]').selectOption("PHONE");
  await intake.getByLabel(/Issue 1/).fill("Screen cracked");
  await intake.locator('input[name="additional_fee"]').fill("25.00");
  await intake.locator('select[name="payment_status"]').selectOption("PAID");
  await intake.getByRole("button", { name: "Create ticket", exact: true }).click();
  await expect(page.locator(".modal-backdrop")).toHaveCount(0);
  await expect(page.getByRole("cell", { name: "Screen cracked", exact: true })).toBeVisible();
  const repairs = await nativeRequest("/repairs/orders");
  expect(repairs[0].total_cost).toBe("25.00");
  expect(repairs[0].status).toBe("RECEIVED");
  await page.goto(`${portal}/repairs/${repairs[0].id}/edit`);
  await expect(
    page.getByRole("heading", { name: `Edit ${repairs[0].order_number}`, exact: true }),
  ).toBeVisible();
  // Paying in advance never finishes a repair: closing it is its own step.
  await page.goto(`${portal}/repairs`);
  await page.locator('button[title="Open ticket"]').first().click();
  await page.locator("label.repair-status-option", { hasText: "Complete and closed" }).click();
  await page.locator(".repair-status-actions button").last().click();
  await expect
    .poll(async () => (await nativeRequest("/repairs/orders"))[0].status)
    .toBe("COMPLETED");
  await page.goto(`${portal}/reports`);
  await expect(page.getByRole("heading", { name: "Financial Reports", exact: true })).toBeVisible();
  const allModulesSummary = await nativeRequest("/reports/sales-summary");
  expect(allModulesSummary.net_sales).toBe("85.00");
  expect(allModulesSummary.cost_of_goods_sold).toBe("23.00");
  expect(allModulesSummary.repair_count).toBe(1);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Financial Reports", exact: true })).toBeVisible();
  // Reopening a closed app: new sessionStorage, same localStorage and SQLite.
  const reopened = await context.newPage();
  reopened.on("pageerror", (error) => errors.push(error.message));
  await reopened.goto(`${portal}/`);
  const signInButton = reopened.getByRole("button", { name: "Sign in", exact: true });
  await expect(signInButton).toBeEnabled();
  expect(await reopened.evaluate(() => localStorage.getItem("bc.session"))).toBeNull();
  await reopened.getByLabel("Email address").fill("owner@example.test");
  await reopened.getByLabel("Password", { exact: true }).fill("wrong-password-123");
  await signInButton.click();
  await expect(reopened.getByRole("alert")).toBeVisible();
  await reopened.getByLabel("Password", { exact: true }).fill("browser-password-123");
  await signInButton.click();
  await expect(reopened.getByRole("heading", { name: "Select a shop" })).toBeVisible();
  expect(external).toEqual([]);
  expect(errors).toEqual([]);
  console.log(
    "Embedded portal + native SQLite: retail, serialized receiving/checkout, repair catalog/intake/payment/edit, backup screen and fresh reports passed; zero external requests.",
  );
} catch (error) {
  await mkdir("test-results", { recursive: true });
  await page.screenshot({ path: "test-results/mobile-bundle-failure.png", fullPage: true });
  console.error(
    "Browser URL:",
    page.url(),
    "Page errors:",
    errors,
    "Body:",
    (await page.locator("body").innerText()).slice(-5000),
  );
  throw error;
} finally {
  await browser.close();
}
