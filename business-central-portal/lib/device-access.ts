import type { Session } from "./types";

/**
 * Password sign-in without a connection, for the app-packaged portal only.
 *
 * After a successful online sign-in the session is encrypted with a key derived
 * from that person's password. While disconnected, the right password decrypts
 * it. Neither the password nor a separate password hash is ever stored, and each
 * person sharing a tablet has their own entry.
 */
const DATABASE = "business-central-device-access";
const ITERATIONS = 600_000;

type Entry = {
  id: string;
  email: string;
  merchantId: string;
  membershipId: string;
  salt: Uint8Array<ArrayBuffer>;
  iv: Uint8Array<ArrayBuffer>;
  data: ArrayBuffer;
  updatedAt: number;
};
// Non-extractable key of whoever is signed in, so rotated tokens can be saved.
type ActiveKey = { id: "active"; entryId: string; membershipId: string; key: CryptoKey };

export function deviceAccessEnabled() {
  return (
    process.env.NEXT_PUBLIC_EMBEDDED_MOBILE === "1" &&
    typeof indexedDB !== "undefined" &&
    Boolean(globalThis.crypto?.subtle)
  );
}

function result<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore<T>(
  name: "entries" | "keys",
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
) {
  const opening = indexedDB.open(DATABASE, 1);
  opening.onupgradeneeded = () => {
    opening.result.createObjectStore("entries", { keyPath: "id" });
    opening.result.createObjectStore("keys", { keyPath: "id" });
  };
  const database = await result(opening);
  try {
    const transaction = database.transaction(name, mode);
    const done = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });
    const [value] = await Promise.all([result(run(transaction.objectStore(name))), done]);
    return value;
  } finally {
    database.close();
  }
}

// Token rotation, sign-in and sign-out must not overwrite each other.
let queue: Promise<unknown> = Promise.resolve();
function serialized<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.catch(() => undefined).then(task);
  queue = next;
  return next;
}

const normalizeEmail = (email: string) => email.trim().toLowerCase();

async function deriveKey(password: string, salt: Uint8Array<ArrayBuffer>) {
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: ITERATIONS },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function encrypt(key: CryptoKey, session: Session) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(JSON.stringify(session)),
  );
  return { iv, data };
}

async function unlock(email: string, password: string, merchantId?: string) {
  const entries = (await withStore("entries", "readonly", (store) => store.getAll())) as Entry[];
  const candidates = entries
    .filter(
      (entry) =>
        entry.email === normalizeEmail(email) && (!merchantId || entry.merchantId === merchantId),
    )
    .sort((left, right) => right.updatedAt - left.updatedAt);
  for (const entry of candidates) {
    const key = await deriveKey(password, entry.salt);
    try {
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: entry.iv }, key, entry.data);
      return { entry, key, session: JSON.parse(new TextDecoder().decode(plain)) as Session };
    } catch {
      // Wrong password for this entry.
    }
  }
  return null;
}

function activate(entry: Pick<Entry, "id" | "membershipId">, key: CryptoKey) {
  const active: ActiveKey = {
    id: "active",
    entryId: entry.id,
    membershipId: entry.membershipId,
    key,
  };
  return withStore("keys", "readwrite", (store) => store.put(active));
}

/** Remember an online sign-in so the same password works while disconnected. */
export function saveDeviceAccess(email: string, password: string, session: Session) {
  return serialized(async () => {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await deriveKey(password, salt);
    const entry: Entry = {
      id: `${normalizeEmail(email)}|${session.user.merchant_id}`,
      email: normalizeEmail(email),
      merchantId: session.user.merchant_id,
      membershipId: session.user.membership_id,
      salt,
      ...(await encrypt(key, session)),
      updatedAt: Date.now(),
    };
    await withStore("entries", "readwrite", (store) => store.put(entry));
    await activate(entry, key);
  });
}

/** Whether this email has signed in online on this device before. */
export function hasDeviceAccess(email: string) {
  return serialized(async () => {
    const entries = (await withStore("entries", "readonly", (store) => store.getAll())) as Entry[];
    return entries.some((entry) => entry.email === normalizeEmail(email));
  });
}

/** Returns the saved session, or null when the email/password do not match. */
export function openDeviceAccess(email: string, password: string, merchantId?: string) {
  return serialized(async () => {
    const opened = await unlock(email, password, merchantId);
    if (!opened) return null;
    await activate(opened.entry, opened.key);
    return opened.session;
  });
}

/** The server refused this password, so it must stop working offline as well. */
export function revokeDeviceAccess(email: string, password: string, merchantId?: string) {
  return serialized(async () => {
    const opened = await unlock(email, password, merchantId);
    if (opened) {
      await withStore("entries", "readwrite", (store) => store.delete(opened.entry.id));
    }
  });
}

/** Keep the saved copy current when the server rotates the session tokens. */
export function updateDeviceAccess(session: Session) {
  return serialized(async () => {
    const active = (await withStore("keys", "readonly", (store) => store.get("active"))) as
      ActiveKey | undefined;
    if (!active || active.membershipId !== session.user.membership_id) return;
    const entry = (await withStore("entries", "readonly", (store) => store.get(active.entryId))) as
      Entry | undefined;
    if (!entry) return;
    const next = { ...entry, ...(await encrypt(active.key, session)), updatedAt: Date.now() };
    await withStore("entries", "readwrite", (store) => store.put(next));
  });
}

/** Explicit sign-out or a session the server ended: remove this person's entry. */
export function forgetDeviceAccess() {
  return serialized(async () => {
    const active = (await withStore("keys", "readonly", (store) => store.get("active"))) as
      ActiveKey | undefined;
    if (!active) return;
    await withStore("entries", "readwrite", (store) => store.delete(active.entryId));
    await withStore("keys", "readwrite", (store) => store.delete("active"));
  });
}

const LAUNCH_KEY = "bc.app-launch";

/**
 * Require the password again after the app was closed. sessionStorage lives as
 * long as the app's WebView: it survives reloads and switching apps, but not
 * closing the app. Cached data and unsynchronized changes are left untouched.
 */
export async function lockAfterAppClosed() {
  if (sessionStorage.getItem(LAUNCH_KEY)) return;
  localStorage.removeItem("bc.session");
  if (deviceAccessEnabled()) {
    await serialized(() => withStore("keys", "readwrite", (store) => store.delete("active"))).catch(
      () => undefined,
    );
  }
  sessionStorage.setItem(LAUNCH_KEY, "1");
}
