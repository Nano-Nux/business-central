const CACHE = "business-central-shell-v8";
// Every screen with a fixed address. lib/offline-routes.test.ts checks the list.
const SHELL_PAGES = [
  "/accounts",
  "/ai-assistant",
  "/automations",
  "/automations/facebook",
  "/automations/telegram",
  "/automations/whatsapp",
  "/brands",
  "/catalog",
  "/catalog/attributes",
  "/catalog/variant-attributes",
  "/categories",
  "/customers",
  "/customers-and-deliveries",
  "/customers-and-deliveries/deliveries",
  "/dashboard",
  "/deliveries",
  "/guide",
  "/history",
  "/invoices",
  "/login",
  "/merchant/dashboard",
  "/offline",
  "/offline-view",
  "/pos",
  "/pricing",
  "/products",
  "/products-and-storage",
  "/profile",
  "/promotions",
  "/repairs",
  "/repairs/catalog",
  "/repairs/condition-presets",
  "/repairs/desk",
  "/repairs/issue-presets",
  "/reports",
  "/select-shop",
  "/settings",
  "/settings/app-update",
  "/settings/application",
  "/settings/device-backup",
  "/settings/device-modules",
  "/settings/language",
  "/settings/merchant",
  "/settings/payment-types",
  "/settings/printer",
  "/settings/repair-specs",
  "/settings/staff",
  "/settings/sync",
  "/settings/tax-notes",
  "/settings/theme",
  "/staff-accounts",
  "/staff/dashboard",
  "/stock-assets",
  "/stock-barcodes",
  "/stock-conversions",
  "/stock-history",
  "/stock-in",
  "/stock-movements",
  "/storage",
  "/transaction-history",
  "/unit-conversions",
  "/units",
];
const SHELL_ASSETS = [
  "/app-icon.svg",
  "/app-icon-maskable.svg",
  "/app-icon-192.png",
  "/app-icon-512.png",
  "/app-icon-maskable-512.png",
  "/nanonux_business_central_icon.png",
];

// A few at a time, so the open screen keeps its share of a slow connection.
async function inParallel(items, work) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      while (queue.length > 0) await work(queue.shift());
    }),
  );
}

async function precacheShell() {
  const cache = await caches.open(CACHE);
  await cache.addAll(SHELL_ASSETS);
  const discoveredAssets = new Set();
  const savePage = async (page) => {
    const response = await fetch(page, { cache: "no-store" });
    if (!response.ok) throw new Error(`Could not precache ${page}.`);
    // A saved redirect has to stay a redirect, or the browser refuses it.
    await cache.put(page, response.redirected ? Response.redirect(response.url) : response.clone());
    const html = await response.text();
    for (const match of html.matchAll(/["'](\/_next\/static\/[^"']+)["']/g)) {
      discoveredAssets.add(match[1].replaceAll("&amp;", "&"));
    }
  };
  await inParallel(SHELL_PAGES, savePage);
  // The name of these files changes with their content, so a copy that this
  // browser already downloaded for the open page is always the right one.
  await inParallel([...discoveredAssets], async (asset) => {
    if (await cache.match(asset)) return;
    const response = await fetch(asset);
    if (response.ok) await cache.put(asset, response);
  });
}

self.addEventListener("install", (event) => {
  event.waitUntil(precacheShell());
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith("business-central-shell-") && key !== CACHE)
            .map((key) => caches.delete(key)),
        ),
      ),
  );
  self.clients.claim();
});

// Detail and edit screens. lib/offline-routes.ts reads the same addresses.
const RECORD_PAGES = [
  /^\/transaction-history\/[^/]+$/,
  /^\/stock-(history|movements)\/[^/]+$/,
  /^\/repairs\/[^/]+\/edit$/,
  /^\/repairs\/sync-review\/[^/]+$/,
  /^\/(customers|customers-and-deliveries|deliveries)\/[^/]+\/edit$/,
  /^\/customers-and-deliveries\/deliveries\/[^/]+\/edit$/,
];

async function saved(request, url, otherwise) {
  const cache = await caches.open(CACHE);
  const exact = await cache.match(request, { ignoreSearch: true });
  if (exact) return exact;
  if (RECORD_PAGES.some((pattern) => pattern.test(url.pathname))) {
    return Response.redirect(`/offline-view?path=${encodeURIComponent(url.pathname)}`);
  }
  return (await cache.match("/dashboard")) || (await cache.match("/offline")) || otherwise;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          // A gateway error means the server is down, as during an update.
          if ([502, 503, 504].includes(response.status)) return saved(request, url, response);
          if (response.ok && !response.redirected && url.origin === self.location.origin) {
            const copy = response.clone();
            event.waitUntil(caches.open(CACHE).then((cache) => cache.put(request, copy)));
          }
          return response;
        })
        .catch(() => saved(request, url, Response.error())),
    );
    return;
  }

  if (
    url.origin === self.location.origin &&
    (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/app-icon"))
  ) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ||
          fetch(request).then((response) => {
            if (response.ok) {
              const copy = response.clone();
              event.waitUntil(caches.open(CACHE).then((cache) => cache.put(request, copy)));
            }
            return response;
          }),
      ),
    );
  }
});

self.addEventListener("sync", (event) => {
  if (event.tag !== "business-central-portal-sync") return;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        client.postMessage({ type: "BUSINESS_CENTRAL_SYNC_REQUESTED" });
      }
    }),
  );
});
