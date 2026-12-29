// The service worker sends the address of a detail screen here when the server
// cannot be reached. public/sw.js has to redirect the same addresses.
const SCREENS = [
  ["transaction", /^\/transaction-history\/([^/]+)$/],
  ["movement", /^\/stock-(?:history|movements)\/([^/]+)$/],
  ["repair", /^\/repairs\/([^/]+)\/edit$/],
  ["customer", /^\/(?:customers|customers-and-deliveries)\/([^/]+)\/edit$/],
  ["delivery", /^\/(?:customers-and-deliveries\/)?deliveries\/([^/]+)\/edit$/],
  ["sync-review", /^\/repairs\/sync-review\/([^/]+)$/],
] as const;

export function offlineRecord(path: string) {
  for (const [screen, pattern] of SCREENS) {
    const id = pattern.exec(path)?.[1];
    if (id) return { screen, id: decodeURIComponent(id) };
  }
  return null;
}
