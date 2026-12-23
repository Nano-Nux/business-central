/**
 * In-app updates of the app-packaged portal.
 *
 * The mobile app downloads and verifies the new screens, then reloads into them.
 * Only the packaged ONLINE portal has this channel: the hosted portal is always
 * current, and FULLY_OFFLINE never contacts a server.
 */

export type AppVersion = { version: string; release: string; built_at: number };
export type AppUpdateCheck = {
  status: "current" | "available" | "app_required";
  current: AppVersion;
  latest?: AppVersion & { size_bytes: number; notes: string; failed_before: boolean };
};

/** Texts for the Android notification, which the app cannot translate itself. */
export type AppUpdateLabels = { installing: string; done: string; failed: string };

type Pending = { resolve: (value: unknown) => void; reject: (reason: Error) => void };

declare global {
  interface Window {
    BusinessCentralUpdateChannel?: { postMessage: (message: string) => void };
    __businessCentralNativeUpdateResolve?: (
      id: string,
      result: unknown,
      error: string | null,
    ) => void;
    __businessCentralNativeUpdateProgress?: (progress: number) => void;
  }
}

const DISMISSED_KEY = "bc.app-update-dismissed";
const pending = new Map<string, Pending>();
let nextId = 1;
let progress: number | null = null;
const listeners = new Set<() => void>();

function setProgress(value: number | null) {
  progress = value;
  for (const listener of listeners) listener();
}

/** Download progress from 0 to 1, or null while no update is being installed. */
export const appUpdateProgress = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  get: () => progress,
};

export function appUpdatesSupported() {
  return typeof window !== "undefined" && Boolean(window.BusinessCentralUpdateChannel);
}

function request<T>(
  method: "current" | "check" | "install" | "ready",
  payload?: AppUpdateLabels,
): Promise<T> {
  const channel = typeof window === "undefined" ? undefined : window.BusinessCentralUpdateChannel;
  if (!channel) return Promise.reject(new Error("unavailable"));
  window.__businessCentralNativeUpdateResolve = (id, result, error) => {
    const waiting = pending.get(id);
    pending.delete(id);
    if (error) waiting?.reject(new Error(error));
    else waiting?.resolve(result);
  };
  return new Promise<T>((resolve, reject) => {
    const id = String(nextId++);
    pending.set(id, { resolve: resolve as Pending["resolve"], reject });
    channel.postMessage(JSON.stringify({ id, method, payload }));
  });
}

export const currentAppVersion = () => request<AppVersion>("current");
export const checkForAppUpdate = () => request<AppUpdateCheck>("check");
/** Tells the app that these screens started, so it keeps them. */
export const reportAppReady = () => request<boolean>("ready");

/** On success the app reloads the page, so only failures return to the caller. */
export async function installAppUpdate(labels: AppUpdateLabels) {
  if (progress !== null) return;
  setProgress(0);
  window.__businessCentralNativeUpdateProgress = (value) => setProgress(Math.min(1, value));
  try {
    await request<boolean>("install", labels);
  } finally {
    setProgress(null);
  }
}

/** Cancelling is remembered per version, so people are asked once about each. */
export function shouldOfferAppUpdate(check: AppUpdateCheck) {
  return (
    check.status === "available" &&
    !check.latest?.failed_before &&
    localStorage.getItem(DISMISSED_KEY) !== check.latest?.version
  );
}

export function dismissAppUpdate(check: AppUpdateCheck) {
  if (check.latest) localStorage.setItem(DISMISSED_KEY, check.latest.version);
}
