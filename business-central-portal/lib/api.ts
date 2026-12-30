import type { ApiEnvelope, Session } from "./types";
import { batchableRead, batchedRead } from "./batch-reads";
import { nativeLocalApi } from "./native-local-api";
import { usingFullyOfflineNativeDatabase } from "./native-database";
import { invalidateSharedCatalog, readShared, sharedRequest } from "./shared-catalog";
import { invalidateSharedLists, readSharedList, sharedList } from "./shared-lists";

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8080/api/v1";

type ApiErrorBody = {
  error?: { code?: string; message?: string; fields?: Record<string, string> };
};

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public fields?: Record<string, string>,
  ) {
    super(message);
  }
}

export class NetworkUnavailableError extends Error {
  constructor(message = "The Business Central backend is unavailable.") {
    super(message);
    this.name = "NetworkUnavailableError";
  }
}

function signalConnectivity(available: boolean) {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("bc-connectivity", { detail: { available } }));
  }
}

/** A connection that never answers must not leave a cashier waiting for ever. */
const REPLY_LIMIT = 60_000;

function withTimeLimit(init: RequestInit = {}) {
  // Uploads and the assistant can take long on a slow connection.
  if (init.signal || init.body instanceof FormData || typeof AbortSignal.timeout !== "function")
    return init;
  return { ...init, signal: AbortSignal.timeout(REPLY_LIMIT) };
}

async function networkFetch(input: RequestInfo | URL, init?: RequestInit) {
  try {
    const longRunning = String(input).includes("/ai/");
    const response = await fetch(input, longRunning ? init : withTimeLimit(init));
    signalConnectivity(true);
    return response;
  } catch (error) {
    signalConnectivity(false);
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new NetworkUnavailableError("The server took too long to answer.");
    }
    throw new NetworkUnavailableError(
      error instanceof Error && error.message
        ? `The Business Central backend is unavailable: ${error.message}`
        : undefined,
    );
  }
}

function token() {
  if (typeof window === "undefined") return "";
  try {
    const session = JSON.parse(localStorage.getItem("bc.session") ?? "null") as Session | null;
    return session?.access_token ?? "";
  } catch {
    return "";
  }
}

let refreshRequest: Promise<string> | null = null;
const inFlightMutations = new Map<string, Promise<ApiEnvelope<unknown>>>();

function savedSession() {
  try {
    return JSON.parse(localStorage.getItem("bc.session") ?? "null") as Session | null;
  } catch {
    return null;
  }
}

/** Another tab may have renewed the session, and a renewal token works only once. */
async function renewSession(rejectedToken: string): Promise<string> {
  const saved = savedSession();
  if (!saved?.refresh_token) throw new Error("Your session has expired. Please sign in again.");
  if (saved.access_token && saved.access_token !== rejectedToken) return saved.access_token;
  const response = await networkFetch(`${API_URL}/auth/refresh`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ refresh_token: saved.refresh_token }),
    cache: "no-store",
  });
  if (!response.ok) {
    const current = savedSession();
    if (current?.access_token && current.refresh_token !== saved.refresh_token) {
      return current.access_token;
    }
    if (response.status === 429 || response.status >= 500) {
      throw new NetworkUnavailableError("The server could not renew your session. Try again soon.");
    }
    // An expired or revoked session must lock network access, but unresolved
    // operations remain durable until the same scoped user reauthenticates
    // or explicitly confirms disposal during sign-out.
    localStorage.removeItem("bc.session");
    window.dispatchEvent(new CustomEvent("bc-session", { detail: null }));
    throw new Error("Your session has expired. Please sign in again.");
  }
  const body = (await response.json()) as ApiEnvelope<Session>;
  localStorage.setItem("bc.session", JSON.stringify(body.data));
  window.dispatchEvent(new CustomEvent("bc-session", { detail: body.data }));
  return body.data.access_token;
}

async function refreshAccessToken(rejectedToken: string): Promise<string> {
  if (refreshRequest) return refreshRequest;
  const renew = () => renewSession(rejectedToken);
  const locked = async () =>
    typeof navigator !== "undefined" && navigator.locks
      ? await navigator.locks.request("business-central-session", renew)
      : await renew();
  const pending = locked().finally(() => {
    refreshRequest = null;
  });
  refreshRequest = pending;
  return pending;
}

async function request<T>(
  path: string,
  init: RequestInit = {},
  retried = false,
): Promise<ApiEnvelope<T>> {
  if (usingFullyOfflineNativeDatabase()) {
    return nativeLocalApi<T>(path, init);
  }
  const method = (init.method ?? "GET").toUpperCase();
  if (
    method !== "GET" &&
    method !== "HEAD" &&
    typeof navigator !== "undefined" &&
    !navigator.onLine
  ) {
    throw new NetworkUnavailableError(
      path.startsWith("/sync/")
        ? "Offline changes remain saved and synchronization will resume when the backend is reachable."
        : "This action requires an internet connection and was not queued.",
    );
  }
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  if (init.body && !(init.body instanceof FormData))
    headers.set("Content-Type", "application/json");
  const accessToken = token();
  if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`);

  const response = await networkFetch(`${API_URL}${path}`, {
    ...init,
    headers,
    cache: "no-store",
  });
  if (response.status === 401 && !retried && path !== "/auth/login" && path !== "/auth/refresh") {
    const refreshed = await refreshAccessToken(accessToken);
    const retryHeaders = new Headers(init.headers);
    retryHeaders.set("Authorization", `Bearer ${refreshed}`);
    return request<T>(path, { ...init, headers: retryHeaders }, true);
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as ApiErrorBody;
    throw new ApiError(
      response.status,
      body.error?.code ?? "REQUEST_FAILED",
      body.error?.message ??
        (response.status >= 500 && method !== "GET"
          ? "The server did not confirm this change, so it may already be saved. Press the button again: it will not be saved twice."
          : response.status >= 500
            ? "The server is not answering right now. Please try again in a moment."
            : "Something went wrong. Please try again."),
      body.error?.fields,
    );
  }
  if (response.status === 204) return { data: undefined as T };
  const body = (await response.json()) as ApiEnvelope<T>;
  return body;
}

/** Reads that a screen is waiting for. */
let screenReads = 0;
const inFlightReads = new Map<string, Promise<ApiEnvelope<unknown>>>();

/** A screen opened just after another one does not check the shared copy again. */
const SCREEN_AGE = 2_000;
/** The offline download reads the shared copy once, then derives many lists from it. */
const DOWNLOAD_AGE = 60_000;

/**
 * Product, stock and small lists come from the copy that all screens share.
 * Other lists that are read at the same moment go to the server together.
 */
function load<T>(path: string, maxAge: number): Promise<ApiEnvelope<T>> {
  if (usingFullyOfflineNativeDatabase()) return request<T>(path);
  if (sharedList(path)) return readSharedList<T>(path, request, maxAge);
  if (batchableRead(path)) return batchedRead<T>(path, request);
  if (!sharedRequest(path)) return request<T>(path);
  return readShared<T>(path, request, maxAge).then((shared) => shared ?? request<T>(path));
}

/** Calls that send data but change nothing that the screens show. */
const CHANGES_NOTHING = /^\/(pos\/quote|sync\/(handshake|pull)|auth\/)/;

// A save refreshes the same lists from more than one place. Identical reads that
// are still waiting for an answer share one request.
function read<T>(path: string): Promise<ApiEnvelope<T>> {
  const key = `${token()}:${path}`;
  const existing = inFlightReads.get(key);
  if (existing) return existing as Promise<ApiEnvelope<T>>;
  screenReads += 1;
  const pending = load<T>(path, SCREEN_AGE).finally(() => {
    screenReads -= 1;
    if (inFlightReads.get(key) === pending) inFlightReads.delete(key);
  });
  inFlightReads.set(key, pending);
  return pending;
}

export async function api<T>(path: string, init: RequestInit = {}, retried = false): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase();
  if (method === "GET" && Object.keys(init).length === 0 && !retried) {
    return (await read<T>(path)).data;
  }
  if (method === "GET" || method === "HEAD") {
    return (await request<T>(path, init, retried)).data;
  }
  // A read that started before this change may answer with the old data.
  inFlightReads.clear();
  const changes = !CHANGES_NOTHING.test(path);
  // A check that runs during the save may read the old data, so also afterwards.
  const changed = () => {
    if (!changes) return;
    invalidateSharedCatalog();
    invalidateSharedLists();
    if (typeof window !== "undefined" && window.dispatchEvent)
      window.dispatchEvent(new Event("bc-saved"));
  };
  if (changes) {
    invalidateSharedCatalog();
    invalidateSharedLists();
  }
  if (init.body instanceof FormData) {
    try {
      return (await request<T>(path, init, retried)).data;
    } finally {
      changed();
    }
  }
  const key = `${method}:${path}:${typeof init.body === "string" ? init.body : ""}`;
  const existing = inFlightMutations.get(key);
  if (existing) return (await existing).data as T;
  const pending = request<T>(path, init, retried);
  inFlightMutations.set(key, pending as Promise<ApiEnvelope<unknown>>);
  try {
    return (await pending).data;
  } finally {
    changed();
    if (inFlightMutations.get(key) === pending) inFlightMutations.delete(key);
  }
}

export function apiPage<T>(path: string) {
  return read<T>(path);
}

/** Reads for later use, and only while no screen is waiting for the connection. */
export async function backgroundPage<T>(path: string) {
  // A screen that never stops loading must not hold this back for ever.
  for (let waited = 0; screenReads > 0 && waited < 10_000; waited += 100) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return load<T>(path, DOWNLOAD_AGE);
}

export function list<T>(path: string) {
  return api<T[]>(path);
}

export function post<T>(path: string, data: unknown) {
  return api<T>(path, { method: "POST", body: JSON.stringify(data) });
}

export function patch<T>(path: string, data: unknown) {
  return api<T>(path, { method: "PATCH", body: JSON.stringify(data) });
}

export function remove(path: string) {
  return api<void>(path, { method: "DELETE" });
}

export function upload<T>(path: string, data: FormData) {
  // Image uploads go to the backend. The backend adds the private
  // SeaweedFS Authorization header; never expose that service credential in
  // NEXT_PUBLIC_* variables or send it from the browser.
  return api<T>(path, { method: "POST", body: data });
}
