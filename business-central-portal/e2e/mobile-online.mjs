import { chromium, expect as baseExpect } from "@playwright/test";

// Packaged portal in ONLINE mode against a stub backend. Each new page has empty
// sessionStorage and shared localStorage/IndexedDB, like reopening a closed app.
const [portal, backend] = process.argv.slice(2);
const expect = baseExpect.configure({ timeout: 15000 });
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
let connected = true;
let logins = 0;
const errors = [];
const unexpected = [];
const people = {
  "owner@example.test": { password: "owner-password", role: "OWNER", id: "owner" },
  "staff@example.test": { password: "staff-password", role: "STAFF", id: "staff" },
};
const user = (email) => ({
  id: people[email].id,
  membership_id: `member-${people[email].id}`,
  merchant_id: "merchant",
  shop_id: people[email].role === "STAFF" ? "shop" : null,
  email,
  display_name: people[email].id,
  is_active: true,
  platform_admin: false,
  roles: [{ id: "role", code: people[email].role, name: "Role", permission_codes: [] }],
});
await context.route("**/*", async (route) => {
  const request = route.request();
  const url = new URL(request.url());
  if (url.origin === portal) return route.continue();
  if (!request.url().startsWith(backend)) {
    unexpected.push(request.url());
    return route.abort();
  }
  if (!connected) return route.abort("internetdisconnected");
  const reply = (status, body) =>
    route.fulfill({
      status,
      headers: {
        "access-control-allow-origin": "*",
        "access-control-allow-headers": "authorization,content-type,idempotency-key",
        "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE",
      },
      contentType: "application/json",
      body: JSON.stringify(body),
    });
  if (request.method() === "OPTIONS") return reply(200, {});
  const path = request.url().slice(backend.length).split("?")[0];
  if (path === "/auth/login") {
    logins += 1;
    const { email, password } = request.postDataJSON();
    if (people[email]?.password !== password) {
      return reply(401, { error: { code: "INVALID", message: "Invalid credentials" } });
    }
    return reply(200, {
      data: {
        access_token: `access-${email}`,
        refresh_token: `refresh-${email}`,
        token_type: "Bearer",
        expires_at: new Date(Date.now() + 9e5).toISOString(),
        user: user(email),
      },
    });
  }
  if (path === "/auth/me") {
    return reply(200, { data: user(request.headers().authorization.split("access-")[1]) });
  }
  if (path === "/shops") {
    return reply(200, {
      data: [{ id: "shop", name: "Main shop", code: "MAIN", is_active: true, module_codes: [] }],
    });
  }
  if (path === "/merchant")
    return reply(200, {
      data: { id: "merchant", name: "Test merchant", pos_complexity_level: "SIMPLE" },
    });
  return reply(200, { data: [] });
});

let page;
async function openApp() {
  if (page) await page.close();
  page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${portal}/?bc_runtime_mode=ONLINE`);
}
async function signIn(email, password) {
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}
const storedUser = () =>
  page.evaluate(() => JSON.parse(localStorage.getItem("bc.session") ?? "null")?.user.id ?? null);
const signInForm = () => page.getByRole("button", { name: "Sign in", exact: true });

try {
  // First sign-in of both people needs the backend.
  await openApp();
  await signIn("staff@example.test", "staff-password");
  await expect.poll(storedUser).toBe("staff");
  await openApp();
  await expect(signInForm()).toBeVisible();
  await signIn("owner@example.test", "owner-password");
  await expect(page.getByRole("heading", { name: "Select a shop" })).toBeVisible();
  await expect(page.getByText("Main shop").first()).toBeVisible();
  // A reload within the running app does not ask again.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Select a shop" })).toBeVisible();
  baseExpect(logins).toBe(2);

  // Closed, then reopened with no internet: the app opens and asks for a password.
  connected = false;
  await openApp();
  await expect(signInForm()).toBeVisible();
  baseExpect(await storedUser()).toBeNull();
  await signIn("owner@example.test", "staff-password");
  await expect(page.getByRole("alert")).toContainText("Can't reach the Business Central server");
  baseExpect(await storedUser()).toBeNull();
  await signIn("owner@example.test", "owner-password");
  await expect(page.getByRole("heading", { name: "Select a shop" })).toBeVisible();
  await expect(page.getByText("Main shop").first()).toBeVisible();

  // The next person on the shared tablet gets their own account.
  await openApp();
  await signIn("staff@example.test", "staff-password");
  await expect.poll(storedUser).toBe("staff");
  await expect(signInForm()).toHaveCount(0);

  // A password the server refuses also stops working offline.
  connected = true;
  people["staff@example.test"].password = "changed-password";
  await openApp();
  await signIn("staff@example.test", "staff-password");
  await expect(page.getByRole("alert")).toContainText("Invalid credentials");
  connected = false;
  await signIn("staff@example.test", "staff-password");
  await expect(page.getByRole("alert")).toContainText("Can't reach the Business Central server");
  baseExpect(errors).toEqual([]);
  baseExpect(unexpected).toEqual([]);
} catch (error) {
  console.error("url:", page?.url(), "page errors:", errors, "unexpected:", unexpected);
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
