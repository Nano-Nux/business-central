import { callNativeDatabase } from "./native-database";
import type { ApiEnvelope, Session } from "./types";

export async function nativeLocalApi<T>(
  path: string,
  init: RequestInit = {},
): Promise<ApiEnvelope<T>> {
  if (!window.BusinessCentralNativeDatabase && !window.BusinessCentralDatabaseChannel) {
    throw new Error("FULLY_OFFLINE native database bridge is not attached.");
  }
  const session = JSON.parse(localStorage.getItem("bc.session") ?? "null") as Session | null;
  let body: Record<string, unknown> = {};
  if (init.body instanceof FormData) {
    for (const [key, value] of init.body.entries()) {
      if (value instanceof File) {
        const bytes = new Uint8Array(await value.arrayBuffer());
        let binary = "";
        for (const byte of bytes) binary += String.fromCharCode(byte);
        body[key] = { filename: value.name, content_type: value.type, data_base64: btoa(binary) };
      } else body[key] = value;
    }
  } else if (typeof init.body === "string") body = JSON.parse(init.body);
  const idempotencyKey = new Headers(init.headers).get("Idempotency-Key");
  if (idempotencyKey && !body.idempotency_key) body.idempotency_key = idempotencyKey;
  return callNativeDatabase<ApiEnvelope<T>>(
    "localRequest",
    {
      path,
      method: init.method ?? "GET",
      body,
      access_token: session?.access_token ?? "",
      shop_id: session?.user.shop_id || localStorage.getItem("bc.current-shop"),
    },
    // Choosing a file or a destination waits for the person, not for the app.
    path === "/local/backups/export" || path === "/local/restore" ? 600000 : 30000,
  );
}
