import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  deviceAccessEnabled,
  forgetDeviceAccess,
  hasDeviceAccess,
  lockAfterAppClosed,
  openDeviceAccess,
  revokeDeviceAccess,
  saveDeviceAccess,
  updateDeviceAccess,
} from "./device-access";
import type { Session } from "./types";

function session(name: string, refresh = "refresh-1") {
  return {
    access_token: `access-${name}`,
    refresh_token: refresh,
    user: { merchant_id: "merchant", membership_id: `member-${name}` },
  } as Session;
}

function storage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

// Real key derivation is deliberately slow, more so on a busy machine.
describe("device access", { timeout: 30_000 }, () => {
  beforeEach(async () => {
    vi.unstubAllGlobals();
    vi.stubEnv("NEXT_PUBLIC_EMBEDDED_MOBILE", "1");
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase("business-central-device-access");
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  });

  it("is off outside the packaged app", () => {
    vi.stubEnv("NEXT_PUBLIC_EMBEDDED_MOBILE", "");
    expect(deviceAccessEnabled()).toBe(false);
  });

  it("opens each person's own session with their own password only", async () => {
    await saveDeviceAccess("Owner@shop.test ", "owner-password", session("owner"));
    await saveDeviceAccess("staff@shop.test", "staff-password", session("staff"));
    expect(await hasDeviceAccess("OWNER@shop.test")).toBe(true);
    expect(await hasDeviceAccess("unknown@shop.test")).toBe(false);
    expect(await openDeviceAccess("owner@shop.test", "owner-password")).toEqual(session("owner"));
    expect(await openDeviceAccess("staff@shop.test", "staff-password")).toEqual(session("staff"));
    expect(await openDeviceAccess("owner@shop.test", "staff-password")).toBeNull();
    expect(await openDeviceAccess("unknown@shop.test", "owner-password")).toBeNull();
    expect(await openDeviceAccess("owner@shop.test", "owner-password", "other")).toBeNull();
  });

  it("keeps rotated tokens for the signed-in person only", async () => {
    await saveDeviceAccess("owner@shop.test", "owner-password", session("owner"));
    await updateDeviceAccess(session("staff", "foreign"));
    await updateDeviceAccess(session("owner", "refresh-2"));
    expect((await openDeviceAccess("owner@shop.test", "owner-password"))?.refresh_token).toBe(
      "refresh-2",
    );
  });

  it("stops working after sign-out or when the server refuses the password", async () => {
    await saveDeviceAccess("owner@shop.test", "owner-password", session("owner"));
    await saveDeviceAccess("staff@shop.test", "staff-password", session("staff"));
    await forgetDeviceAccess();
    expect(await openDeviceAccess("staff@shop.test", "staff-password")).toBeNull();
    await revokeDeviceAccess("owner@shop.test", "mistyped");
    expect(await openDeviceAccess("owner@shop.test", "owner-password")).not.toBeNull();
    await revokeDeviceAccess("owner@shop.test", "owner-password");
    expect(await openDeviceAccess("owner@shop.test", "owner-password")).toBeNull();
  });

  it("locks once per app launch and keeps the offline entry", async () => {
    const local = storage({ "bc.session": "saved", "bc.current-shop": "shop" });
    vi.stubGlobal("localStorage", local);
    vi.stubGlobal("sessionStorage", storage());
    await saveDeviceAccess("owner@shop.test", "owner-password", session("owner"));

    await lockAfterAppClosed();
    expect(local.getItem("bc.session")).toBeNull();
    expect(local.getItem("bc.current-shop")).toBe("shop");
    expect(await openDeviceAccess("owner@shop.test", "owner-password")).not.toBeNull();

    // A reload inside the same running app keeps the person signed in.
    local.setItem("bc.session", "signed-in");
    await lockAfterAppClosed();
    expect(local.getItem("bc.session")).toBe("signed-in");

    // A new WebView starts with empty sessionStorage.
    vi.stubGlobal("sessionStorage", storage());
    await lockAfterAppClosed();
    expect(local.getItem("bc.session")).toBeNull();
  });
});
