"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useAuth } from "./auth";
import { watchChanges } from "./change-watch";
import { usingFullyOfflineNativeDatabase } from "./native-database";
import {
  discardOfflineOperation,
  getMetadata,
  isIndexedDbAvailable,
  listOperations,
  payloadHash,
  retryOfflineOperation,
  retryOfflineOperations,
  updateOperation,
  type OfflineOperation,
  type OfflineScope,
} from "./offline-db";
import type { OfflineCheckoutReview } from "./offline-checkout";
import {
  resolvePortalConflict,
  hasPendingOperations,
  synchronizePortal,
  type SyncSummary,
} from "./portal-sync";
import { inspectOfflineStorage, type OfflineStorageStatus } from "./offline-storage";
import { removeProjectedRepair } from "./offline-repairs";

export type ConnectivityStatus = "online" | "offline" | "reconnecting" | "syncing" | "error";

type OfflineValue = {
  scope: OfflineScope | null;
  status: ConnectivityStatus;
  storageAvailable: boolean;
  storage: OfflineStorageStatus;
  staleResources: Array<{ path: string; cachedAt: string }>;
  pending: number;
  failed: number;
  conflicts: number;
  rejected: number;
  operations: OfflineOperation[];
  lastSyncAt: string | null;
  lastError: string;
  consecutiveSyncErrors: number;
  syncNow: () => Promise<SyncSummary | null>;
  resolveConflict: (
    operation: OfflineOperation,
    strategy: "KEEP_SERVER" | "APPLY_CLIENT",
  ) => Promise<boolean>;
  retryOperation: (operation: OfflineOperation) => Promise<void>;
  discardOperation: (operation: OfflineOperation) => Promise<void>;
  retryAllUnsuccessful: () => Promise<void>;
  reviewCheckout: (operation: OfflineOperation, review: OfflineCheckoutReview) => Promise<void>;
  clearLastError: () => void;
  refresh: () => Promise<void>;
};

const OfflineContext = createContext<OfflineValue | null>(null);

function operationCounts(operations: OfflineOperation[]) {
  return {
    pending: operations.filter((operation) =>
      ["PENDING", "SYNCING", "FAILED", "BLOCKED"].includes(operation.status),
    ).length,
    failed: operations.filter((operation) => operation.status === "FAILED").length,
    conflicts: operations.filter((operation) => operation.status === "CONFLICT").length,
    rejected: operations.filter((operation) => operation.status === "REJECTED").length,
  };
}

export function OfflineProvider({ children }: { children: React.ReactNode }) {
  const { user, ready } = useAuth();
  const merchantId = user?.merchant_id;
  const membershipId = user?.membership_id;
  const scope = useMemo<OfflineScope | null>(
    () => (merchantId && membershipId ? { merchantId, membershipId } : null),
    [merchantId, membershipId],
  );
  const storageAvailable = isIndexedDbAvailable();
  const [status, setStatus] = useState<ConnectivityStatus>(() =>
    typeof navigator !== "undefined" && !navigator.onLine ? "offline" : "online",
  );
  const syncInFlight = useRef<Promise<SyncSummary | null> | null>(null);
  const syncAgain = useRef(false);
  // Set while the screens may show old data, so the next sync reloads them.
  const reloadDue = useRef(false);
  const [counts, setCounts] = useState({
    pending: 0,
    failed: 0,
    conflicts: 0,
    rejected: 0,
  });
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(null);
  const [lastError, setLastError] = useState("");
  const [consecutiveSyncErrors, setConsecutiveSyncErrors] = useState(0);
  const [operations, setOperations] = useState<OfflineOperation[]>([]);
  const [storage, setStorage] = useState<OfflineStorageStatus>({
    supported: false,
    persisted: null,
    usage: null,
    quota: null,
    warning: "",
  });
  const [staleResources, setStaleResources] = useState<Array<{ path: string; cachedAt: string }>>(
    [],
  );

  const refresh = useCallback(async () => {
    if (!scope || !storageAvailable) {
      setCounts({ pending: 0, failed: 0, conflicts: 0, rejected: 0 });
      setOperations([]);
      setLastSyncAt(null);
      return;
    }
    try {
      const [operations, syncedAt] = await Promise.all([
        listOperations(scope),
        getMetadata<string>(scope, "last-sync-at"),
      ]);
      setCounts(operationCounts(operations));
      setOperations(operations);
      setLastSyncAt(syncedAt);
    } catch (error) {
      setLastError(error instanceof Error ? error.message : "Offline storage could not be read.");
    }
  }, [scope, storageAvailable]);

  const syncNow = useCallback(async () => {
    if (syncInFlight.current) {
      // The running sync may have read the queue before this change was added.
      syncAgain.current = true;
      return syncInFlight.current;
    }
    const reloadWanted = reloadDue.current;
    if (!scope || !storageAvailable || !navigator.onLine || usingFullyOfflineNativeDatabase()) {
      setStatus("offline");
      return null;
    }
    setStatus((current) => (current === "offline" ? "reconnecting" : "syncing"));
    setLastError("");
    const request = (async () => {
      try {
        let summary: SyncSummary;
        let changed = false;
        do {
          syncAgain.current = false;
          summary = await synchronizePortal(scope);
          changed ||= Object.values(summary).some((count) => count > 0);
        } while (syncAgain.current && (await hasPendingOperations(scope)));
        setStatus("online");
        setConsecutiveSyncErrors(0);
        await refresh();
        // Loading every list again is only needed when something can differ.
        if (changed || reloadWanted || reloadDue.current) {
          reloadDue.current = false;
          window.dispatchEvent(new Event("bc-resource-refresh"));
        }
        return summary;
      } catch (error) {
        const message = error instanceof Error ? error.message : "Synchronization failed.";
        setLastError(message);
        setConsecutiveSyncErrors((current) => current + 1);
        setStatus(navigator.onLine ? "error" : "offline");
        await refresh();
        return null;
      } finally {
        syncInFlight.current = null;
      }
    })();
    syncInFlight.current = request;
    return request;
  }, [refresh, scope, storageAvailable]);

  const resolveConflict = useCallback(
    async (operation: OfflineOperation, strategy: "KEEP_SERVER" | "APPLY_CLIENT") => {
      if (!scope || !navigator.onLine) {
        setStatus("offline");
        return false;
      }
      setStatus("syncing");
      setLastError("");
      try {
        await resolvePortalConflict(scope, operation, strategy);
        setStatus("online");
        await refresh();
        window.dispatchEvent(new Event("bc-resource-refresh"));
        return true;
      } catch (error) {
        setLastError(error instanceof Error ? error.message : "Conflict resolution failed.");
        setStatus(navigator.onLine ? "error" : "offline");
        return false;
      }
    },
    [refresh, scope],
  );

  const retryOperation = useCallback(
    async (operation: OfflineOperation) => {
      await retryOfflineOperation(operation);
      await refresh();
      if (navigator.onLine && status !== "offline") {
        void syncNow();
      }
    },
    [refresh, status, syncNow],
  );

  const discardOperation = useCallback(
    async (operation: OfflineOperation) => {
      if (!scope) return;
      await discardOfflineOperation(scope, operation);
      if (operation.entityType === "REPAIR_ORDER") {
        await removeProjectedRepair(scope, operation.entityId, operation.shopId).catch(() => {});
      }
      await refresh();
      window.dispatchEvent(new Event("bc-resource-refresh"));
    },
    [refresh, scope],
  );

  const retryAllUnsuccessful = useCallback(async () => {
    const unsuccessful = operations.filter((op) =>
      ["FAILED", "REJECTED", "CONFLICT", "BLOCKED"].includes(op.status),
    );
    if (unsuccessful.length === 0) return;
    await retryOfflineOperations(unsuccessful);
    await refresh();
    if (navigator.onLine && status !== "offline") {
      void syncNow();
    }
  }, [operations, refresh, status, syncNow]);

  const reviewCheckout = useCallback(
    async (operation: OfflineOperation, review: OfflineCheckoutReview) => {
      const previous = (operation.payload.review ?? {}) as OfflineCheckoutReview;
      const payload = { ...operation.payload, review: { ...previous, ...review } };
      await updateOperation(operation.operationId, {
        payload,
        payloadHash: await payloadHash(payload),
      });
      await retryOfflineOperation(operation);
      await refresh();
      if (navigator.onLine && status !== "offline") await syncNow();
    },
    [refresh, status, syncNow],
  );

  const clearLastError = useCallback(() => {
    setLastError("");
  }, []);

  useEffect(() => {
    const cachedResources = new Map<string, { path: string; cachedAt: string }>();
    const resetTimer = window.setTimeout(() => setStaleResources([]), 0);
    const cacheState = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          id: string;
          path: string;
          cachedAt: string | null;
        }>
      ).detail;
      if (!detail?.id) return;
      if (detail.cachedAt) {
        reloadDue.current = true;
        cachedResources.set(detail.id, {
          path: detail.path,
          cachedAt: detail.cachedAt,
        });
      } else {
        cachedResources.delete(detail.id);
      }
      setStaleResources([...cachedResources.values()]);
    };
    const storageError = (event: Event) => {
      const message = (event as CustomEvent<{ message?: string }>).detail?.message;
      setStorage((current) => ({
        ...current,
        warning: message || "Offline storage could not be updated.",
      }));
    };
    window.addEventListener("bc-resource-cache-state", cacheState);
    window.addEventListener("bc-offline-storage-error", storageError);
    return () => {
      window.clearTimeout(resetTimer);
      window.removeEventListener("bc-resource-cache-state", cacheState);
      window.removeEventListener("bc-offline-storage-error", storageError);
    };
  }, [scope]);

  useEffect(() => {
    if (status === "offline" || status === "error") reloadDue.current = true;
  }, [status]);

  useEffect(() => {
    const browserOnline = () => {
      reloadDue.current = true;
      setStatus("reconnecting");
      void syncNow();
    };
    const browserOffline = () => setStatus("offline");
    const nativeReady = () => {
      if (usingFullyOfflineNativeDatabase()) setStatus("offline");
    };
    const apiConnectivity = (event: Event) => {
      const available = (event as CustomEvent<{ available: boolean }>).detail?.available;
      if (!available) setStatus("offline");
      else if (status === "offline") {
        setStatus("reconnecting");
        void syncNow();
      }
    };
    window.addEventListener("online", browserOnline);
    window.addEventListener("offline", browserOffline);
    window.addEventListener("bc-connectivity", apiConnectivity);
    window.addEventListener("bc-offline-data-changed", refresh);
    window.addEventListener("bc-sync-requested", browserOnline);
    window.addEventListener("business-central-native-database-ready", nativeReady);
    return () => {
      window.removeEventListener("online", browserOnline);
      window.removeEventListener("offline", browserOffline);
      window.removeEventListener("bc-connectivity", apiConnectivity);
      window.removeEventListener("bc-offline-data-changed", refresh);
      window.removeEventListener("bc-sync-requested", browserOnline);
      window.removeEventListener("business-central-native-database-ready", nativeReady);
    };
  }, [refresh, status, syncNow]);

  useEffect(() => {
    if (!ready || !scope) return;
    const timer = window.setTimeout(() => {
      void inspectOfflineStorage(true).then(setStorage);
      void refresh().then(() => {
        if (navigator.onLine) void syncNow();
      });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [ready, refresh, scope, syncNow]);

  useEffect(() => {
    if (!ready || !scope || usingFullyOfflineNativeDatabase()) return;
    return watchChanges(`${scope.merchantId}:${scope.membershipId}`);
  }, [ready, scope]);

  useEffect(() => {
    if (!ready || !scope || !storageAvailable || !navigator.onLine) return;
    const retryAt = operations
      .filter(
        (operation) =>
          (operation.status === "PENDING" || operation.status === "FAILED") &&
          operation.nextRetryAt,
      )
      .map((operation) => Date.parse(operation.nextRetryAt as string))
      .filter(Number.isFinite)
      .sort((left, right) => left - right)[0];
    if (retryAt === undefined) return;
    const timer = window.setTimeout(() => void syncNow(), Math.max(0, retryAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [operations, ready, scope, storageAvailable, syncNow]);

  // Wi-Fi can stay connected while the internet is down. The browser then never
  // fires "online", so keep trying while unscheduled changes are waiting.
  const waitingToSync = operations.some(
    (operation) => operation.status === "PENDING" && !operation.nextRetryAt,
  );
  useEffect(() => {
    if (!ready || !scope || !storageAvailable || !waitingToSync) return;
    if (status !== "offline" && status !== "error") return;
    if (usingFullyOfflineNativeDatabase()) return;
    const timer = window.setInterval(() => {
      if (navigator.onLine) void syncNow();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [ready, scope, status, storageAvailable, syncNow, waitingToSync]);

  const value = useMemo<OfflineValue>(
    () => ({
      scope,
      status,
      storageAvailable,
      storage,
      staleResources,
      ...counts,
      operations,
      lastSyncAt,
      lastError,
      consecutiveSyncErrors,
      syncNow,
      resolveConflict,
      retryOperation,
      discardOperation,
      retryAllUnsuccessful,
      reviewCheckout,
      clearLastError,
      refresh,
    }),
    [
      scope,
      status,
      storageAvailable,
      storage,
      staleResources,
      counts,
      operations,
      lastSyncAt,
      lastError,
      consecutiveSyncErrors,
      syncNow,
      resolveConflict,
      retryOperation,
      discardOperation,
      retryAllUnsuccessful,
      reviewCheckout,
      clearLastError,
      refresh,
    ],
  );
  return <OfflineContext.Provider value={value}>{children}</OfflineContext.Provider>;
}

export function useOffline() {
  const value = useContext(OfflineContext);
  if (!value) throw new Error("useOffline must be used inside OfflineProvider");
  return value;
}
