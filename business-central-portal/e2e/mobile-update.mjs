import { chromium, expect as baseExpect } from "@playwright/test";

// The packaged portal against the real Dart update service and bridge. Only the
// WebView transport and the business backend are replaced.
const [portal, native, nextVersion] = process.argv.slice(2);
const expect = baseExpect.configure({ timeout: 15000 });
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 390, height: 800 } });
const errors = [];
const owner = {
  id: "owner",
  membership_id: "member",
  merchant_id: "merchant",
  shop_id: null,
  email: "owner@example.test",
  display_name: "Owner",
  is_active: true,
  platform_admin: false,
  roles: [{ id: "role", code: "OWNER", name: "Owner", permission_codes: [] }],
};
await context.route("https://backend.example.test/**", (route) => {
  const path = new URL(route.request().url()).pathname.replace("/api/v1", "");
  const data = {
    "/auth/login": {
      access_token: "access",
      refresh_token: "refresh",
      token_type: "Bearer",
      expires_at: new Date(Date.now() + 9e5).toISOString(),
      user: owner,
    },
    "/auth/me": owner,
    "/shops": [{ id: "shop", name: "Main shop", code: "MAIN", is_active: true, module_codes: [] }],
    "/merchant": { id: "merchant", name: "Test merchant", pos_complexity_level: "SIMPLE" },
  };
  return route.fulfill({
    headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" },
    contentType: "application/json",
    body: JSON.stringify({ data: data[path] ?? [] }),
  });
});
await context.exposeFunction("nativeUpdateMessage", async (message) =>
  (await fetch(native, { method: "POST", body: message })).json(),
);
await context.addInitScript(() => {
  window.BusinessCentralUpdateChannel = {
    postMessage: async (message) => {
      for (const script of await window.nativeUpdateMessage(message)) {
        (0, eval)(script);
        // Leaves time to see each step, as a real download does.
        if (!script.includes("Progress")) continue;
        await new Promise((done) => setTimeout(done, 30));
        // What the person sees; kept across the reload that ends the update.
        const shown = JSON.parse(sessionStorage.getItem("test.progress") ?? "[]");
        shown.push(Number(document.querySelector("[role=progressbar]")?.ariaValueNow ?? NaN));
        sessionStorage.setItem("test.progress", JSON.stringify(shown));
      }
    },
  };
});
const state = async () => (await fetch(`${native}/state`)).json();

let page;
try {
  page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${portal}/?bc_runtime_mode=ONLINE`);

  // Offered once with its notes; cancelling leaves the installed version alone.
  const offer = page.getByRole("alertdialog", { name: "Update available" });
  await expect(offer).toContainText("Faster checkout");
  await offer.getByRole("button", { name: "Cancel" }).click();
  await expect(offer).toHaveCount(0);
  await page.getByLabel("Email address").fill(owner.email);
  await page.getByLabel("Password", { exact: true }).fill("owner-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByText("Main shop").first().click();
  await expect.poll(() => new URL(page.url()).pathname).not.toBe("/login");
  await page.reload();
  await page.waitForTimeout(1500);
  await expect(offer).toHaveCount(0);
  baseExpect((await state()).version).not.toBe(nextVersion);

  // The person updates from Settings and stays signed in.
  await page.evaluate(() => {
    history.pushState({}, "", "/settings");
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await page.getByRole("link", { name: /App update/ }).click();
  await expect(page.getByText(/^Installed ·/)).toBeVisible();
  await page.getByRole("button", { name: "Update now" }).click();
  const bar = page.getByRole("progressbar", { name: "Downloading update…" });
  await expect(bar).toBeVisible();
  // Shown in the page itself, not in the popup used on other screens.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Update now" })).toBeDisabled();
  if (process.env.UPDATE_SCREENSHOT) {
    await page.waitForFunction(
      () => Number(document.querySelector("[role=progressbar]")?.ariaValueNow) >= 30,
    );
    await page.screenshot({ path: process.env.UPDATE_SCREENSHOT });
  }
  await expect(page.getByText("Up to date")).toBeVisible();
  await expect(page.getByRole("button", { name: "Update now" })).toHaveCount(0);
  const shown = await page.evaluate(() => JSON.parse(sessionStorage.getItem("test.progress")));
  baseExpect(new Set(shown).size).toBeGreaterThan(3);
  baseExpect(shown).toEqual([...shown].sort((a, b) => a - b));
  baseExpect(shown.at(-1)).toBe(100);
  await expect.poll(state).toEqual({ version: nextVersion, on_trial: false });
  baseExpect(new URL(page.url()).pathname).toBe("/settings/app-update");
  baseExpect(errors).toEqual([]);
} catch (error) {
  console.error("url:", page?.url(), "page errors:", errors);
  console.error(
    (
      await page
        ?.locator("body")
        .innerText()
        .catch(() => "")
    )?.slice(0, 1500),
  );
  throw error;
} finally {
  await browser.close();
}
