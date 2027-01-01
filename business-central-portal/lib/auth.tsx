"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { keepIfEqual } from "./keep-if-equal";
import { useRouter } from "next/navigation";
import { api, ApiError, NetworkUnavailableError, post } from "./api";
import {
  deviceAccessEnabled,
  forgetDeviceAccess,
  hasDeviceAccess,
  openDeviceAccess,
  revokeDeviceAccess,
  saveDeviceAccess,
  updateDeviceAccess,
} from "./device-access";
import { setCurrencyDefinitions } from "./currency";
import { deviceTimezone } from "./date-time";
import type { Currency, Merchant, Session, User } from "./types";
import {
  clearOfflineScope,
  getCachedEntities,
  listOperations,
  putCachedEntity,
  quarantineOfflineScope,
} from "./offline-db";
import { nativeStorageBridge } from "./theme-storage";
import { usingFullyOfflineNativeDatabase } from "./native-database";
import { createNativeSessionSync } from "./native-session";

export class PendingOfflineChangesError extends Error {
  constructor(public count: number) {
    super(`${count} local change${count === 1 ? "" : "s"} would be discarded by signing out.`);
    this.name = "PendingOfflineChangesError";
  }
}

type AuthValue = {
  session: Session | null;
  user: User | null;
  merchant: Merchant | null;
  merchantReady: boolean;
  ready: boolean;
  isMerchant: boolean;
  login: (email: string, password: string, merchantId?: string) => Promise<User>;
  logout: (options?: { discardPending?: boolean }) => Promise<void>;
  can: (permission: string) => boolean;
};

/** Device sign-in applies to the packaged app in ONLINE mode, never the website. */
function usesDeviceAccess() {
  return deviceAccessEnabled() && !usingFullyOfflineNativeDatabase();
}

async function signIn(email: string, password: string, merchantId?: string) {
  const body = { email, password, merchant_id: merchantId || undefined };
  if (!usesDeviceAccess()) {
    // The fully offline app keeps the shop's time zone itself; servers ignore it.
    const request = usingFullyOfflineNativeDatabase()
      ? { ...body, device_timezone: deviceTimezone() }
      : body;
    return { session: await post<Session>("/auth/login", request), offline: false };
  }
  // Shop Wi-Fi often stays up while the internet is down, so do not wait long
  // when the saved sign-in can be used. Otherwise allow a sleeping server to wake.
  const saved = await hasDeviceAccess(email).catch(() => false);
  try {
    const session = await api<Session>("/auth/login", {
      method: "POST",
      body: JSON.stringify(body),
      // Older iOS has no AbortSignal.timeout; api() then waits without a limit.
      signal: AbortSignal.timeout?.(saved ? 15_000 : 75_000),
    });
    return { session, offline: false };
  } catch (error) {
    if (error instanceof NetworkUnavailableError) {
      const session = await openDeviceAccess(email, password, merchantId);
      if (session) return { session, offline: true };
      throw new Error(
        navigator.onLine
          ? "Can't reach the Business Central server right now. This email and password don't match an account saved on this device. Check them, or try again later."
          : "This device is offline. This email and password don't match an account saved on this device. Check them, or connect to the internet and try again.",
      );
    }
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
      await revokeDeviceAccess(email, password, merchantId).catch(() => undefined);
    }
    throw error;
  }
}

const AuthContext = createContext<AuthValue | null>(null);
const STORAGE_KEY = "bc.session";

function authorizationFingerprint(user: User) {
  return JSON.stringify({
    merchantId: user.merchant_id,
    membershipId: user.membership_id,
    shopId: user.shop_id ?? "",
    roles: user.roles
      .map((role) => ({
        code: role.code,
        permissions: [...role.permission_codes].sort(),
      }))
      .sort((left, right) => left.code.localeCompare(right.code)),
  });
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [merchant, setMerchant] = useState<Merchant | null>(null);
  const [merchantLoadedFor, setMerchantLoadedFor] = useState("");
  const [ready, setReady] = useState(false);
  const router = useRouter();
  const [syncNativeSession] = useState(createNativeSessionSync);

  useEffect(() => {
    let active = true;
    api<Currency[]>("/currencies")
      .then((currencies) => {
        if (!active) return;
        setCurrencyDefinitions(currencies);
        // Refresh authenticated views that may have rendered with the code
        // fallback while the currency directory was still loading.
        setSession((current) => (current ? { ...current } : current));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!session?.user?.merchant_id) {
      return;
    }
    let active = true;
    let answered = false;
    const scopeKey = `${session.user.merchant_id}:${session.user.membership_id}`;
    // The workspace opens with the saved settings while the server is asked for
    // the current ones, so a slow connection does not leave an empty screen.
    if (!usingFullyOfflineNativeDatabase()) {
      void getCachedEntities<Merchant>(
        {
          merchantId: session.user.merchant_id,
          membershipId: session.user.membership_id,
        },
        "MERCHANT",
      )
        .then((cached) => {
          const saved = cached.find((entry) => entry.entityId === session.user.merchant_id);
          // A synchronized change may hold only some of the settings.
          if (!active || answered || saved?.payload.ai_assistant_enabled === undefined) return;
          if (!saved.payload.pos_complexity_level) return;
          setMerchant(saved.payload);
          setMerchantLoadedFor(scopeKey);
        })
        .catch(() => undefined);
    }
    api<Merchant>("/merchant")
      .then((next) => {
        answered = true;
        if (active) setMerchant((current) => keepIfEqual(current, next));
        if (session.user.membership_id) {
          void putCachedEntity(
            {
              merchantId: session.user.merchant_id,
              membershipId: session.user.membership_id,
            },
            "MERCHANT",
            next.id,
            next,
          );
        }
      })
      .catch(async (error) => {
        answered = true;
        if (!(error instanceof NetworkUnavailableError)) {
          // The server answered that this workspace is not available.
          if (active) setMerchant(null);
          return;
        }
        const cached = await getCachedEntities<Merchant>(
          {
            merchantId: session.user.merchant_id,
            membershipId: session.user.membership_id,
          },
          "MERCHANT",
        ).catch(() => []);
        if (active) setMerchant(cached[0]?.payload ?? null);
      })
      .finally(() => {
        if (active) setMerchantLoadedFor(scopeKey);
      });
    return () => {
      active = false;
    };
  }, [session?.user?.merchant_id, session?.user?.membership_id]);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Session | null;
      // Restore the session even when the short-lived access token has expired.
      // The API client will rotate it with the refresh token on the first 401,
      // matching the admin application's session lifecycle.
      if (saved) {
        setSession(saved);
        api<User>("/auth/me")
          .then(async (user) => {
            if (authorizationFingerprint(saved.user) !== authorizationFingerprint(user)) {
              await quarantineOfflineScope({
                merchantId: saved.user.merchant_id,
                membershipId: saved.user.membership_id,
              }).catch(() => undefined);
            }
            setSession((current) =>
              current ? { ...current, user: keepIfEqual(current.user, user) } : current,
            );
          })
          .catch((error) => {
            if (error instanceof NetworkUnavailableError) {
              return;
            }
            localStorage.removeItem(STORAGE_KEY);
            setSession(null);
          });
      } else {
        localStorage.removeItem(STORAGE_KEY);
      }
    } finally {
      setReady(true);
    }
  }, []);

  useEffect(() => {
    const sync = (event: Event) => {
      const next = (event as CustomEvent<Session | null>).detail;
      setMerchant((current) => (next && current?.id === next.user.merchant_id ? current : null));
      // Renewing the access token must not make every screen load again.
      setSession((current) =>
        next && current ? { ...next, user: keepIfEqual(current.user, next.user) } : next,
      );
      if (!next) {
        if (usesDeviceAccess()) void forgetDeviceAccess().catch(() => undefined);
        router.replace("/login");
      }
    };
    window.addEventListener("bc-session", sync);
    return () => window.removeEventListener("bc-session", sync);
  }, [router]);

  useEffect(() => {
    if (!ready) return;
    if (session) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
      if (usesDeviceAccess()) void updateDeviceAccess(session).catch(() => undefined);
    }
    const sync = () => {
      if (usingFullyOfflineNativeDatabase()) return;
      const bridge = nativeStorageBridge();
      if (bridge) void syncNativeSession(bridge, session).catch(() => undefined);
    };
    sync();
    window.addEventListener("business-central-native-storage-ready", sync);
    return () => window.removeEventListener("business-central-native-storage-ready", sync);
  }, [ready, session, syncNativeSession]);

  const login = useCallback(async (email: string, password: string, merchantId?: string) => {
    const { session: next, offline } = await signIn(email, password, merchantId);
    if (next.user.platform_admin)
      throw new Error("Platform administrators should use the admin application.");
    const roleCodes = next.user.roles.map((role) => role.code.toUpperCase());
    if (!roleCodes.some((role) => ["OWNER", "MERCHANT", "MANAGER", "STAFF"].includes(role))) {
      throw new Error("This account does not have a supported merchant or staff role.");
    }
    if (!offline && usesDeviceAccess()) {
      await saveDeviceAccess(email, password, next).catch(() => undefined);
    }
    setMerchant(null);
    setMerchantLoadedFor("");
    setSession(next);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    return next.user;
  }, []);

  const logout = useCallback(
    async (options?: { discardPending?: boolean }) => {
      const scope = session?.user
        ? {
            merchantId: session.user.merchant_id,
            membershipId: session.user.membership_id,
          }
        : null;
      if (scope && !options?.discardPending) {
        const operations = await listOperations(scope).catch(() => []);
        const unresolved = operations.filter((operation) => operation.status !== "SYNCED");
        if (unresolved.length > 0) {
          throw new PendingOfflineChangesError(unresolved.length);
        }
      }
      try {
        await post<void>("/auth/logout", {
          refresh_token: session?.refresh_token,
        });
      } catch {
        /* local logout remains available */
      }
      if (scope) await clearOfflineScope(scope).catch(() => undefined);
      if (usesDeviceAccess()) await forgetDeviceAccess().catch(() => undefined);
      localStorage.removeItem(STORAGE_KEY);
      setMerchant(null);
      setMerchantLoadedFor("");
      setSession(null);
      router.replace("/login");
    },
    [router, session],
  );

  const value = useMemo<AuthValue>(() => {
    const permissions = new Set(
      session?.user?.roles?.flatMap((role) => role.permission_codes ?? []) ?? [],
    );
    const codes = session?.user?.roles?.map((role) => role.code?.toUpperCase() ?? "") ?? [];
    const isMerchant = codes.some((role) => role === "OWNER" || role === "MERCHANT");
    const merchantScope = session?.user?.merchant_id
      ? `${session.user.merchant_id}:${session.user.membership_id}`
      : "";
    return {
      session,
      user: session?.user ?? null,
      merchant: session?.user?.merchant_id === merchant?.id ? merchant : null,
      merchantReady: merchantScope === "" || merchantLoadedFor === merchantScope,
      ready,
      isMerchant,
      login,
      logout,
      can: (permission) => isMerchant || permissions.has(permission),
    };
  }, [session, merchant, merchantLoadedFor, ready, login, logout]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside AuthProvider");
  return value;
}
