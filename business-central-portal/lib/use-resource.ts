"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { apiPage, NetworkUnavailableError } from "./api";
import { loadResourcePages, wantsWholeList } from "./resource-pages";
import type { ApiEnvelope } from "./types";
import { useAuth } from "./auth";
import { getCachedResource, putCachedResource, type OfflineScope } from "./offline-db";
import { readSavedShared } from "./shared-catalog";
import { setsOfPath, type DataSet } from "./change-watch";
import { keepIfEqual } from "./keep-if-equal";

function reportCacheState(id: string, path: string, cachedAt: string | null) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent("bc-resource-cache-state", {
      detail: { id, path, cachedAt },
    }),
  );
}

function reportStorageError(error: unknown) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent("bc-offline-storage-error", {
      detail: {
        message:
          error instanceof Error
            ? `Offline cache could not be updated: ${error.message}`
            : "Offline cache could not be updated.",
      },
    }),
  );
}

/** The saved list, or the same rows taken from the shared copy of the shop. */
async function savedRows<T>(scope: OfflineScope, path: string, cacheKey: string) {
  const own = await getCachedResource<T[]>(scope, cacheKey).catch(() => null);
  if (own) return own;
  const shared = await readSavedShared<T[]>(path).catch(() => null);
  return shared && { data: shared.data, meta: shared.meta, cachedAt: new Date().toISOString() };
}

export function useResource<T>(path: string, cacheKey = path, everyPage = false) {
  const { user } = useAuth();
  const allPages = everyPage || (path !== "" && wantsWholeList(path));
  const instanceId = useId();
  // The path whose rows are on screen. Reading it again must not swap them for a
  // loading state, which would remove table filters while someone types in them.
  const shownPath = useRef("");
  const [data, setData] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [meta, setMeta] = useState<ApiEnvelope<T[]>["meta"]>();
  const [cachedAt, setCachedAt] = useState<string | null>(null);
  const merchantId = user?.merchant_id;
  const membershipId = user?.membership_id;
  const scope = useMemo(
    () => (merchantId && membershipId ? { merchantId, membershipId } : null),
    [merchantId, membershipId],
  );
  const reload = useCallback(async () => {
    if (!path) {
      setData([]);
      setMeta(undefined);
      setCachedAt(null);
      setError("");
      reportCacheState(instanceId, path, null);
      setLoading(false);
      return;
    }
    if (shownPath.current !== path) setLoading(true);
    setError("");
    try {
      const response = await loadResourcePages<T>(path, allPages, apiPage);
      shownPath.current = path;
      // The same rows keep their identity, so open forms are not reset.
      setData((current) => keepIfEqual(current, response.data));
      setMeta((current) => keepIfEqual(current, response.meta));
      setCachedAt(null);
      if (scope) {
        await putCachedResource(scope, cacheKey, response.data, response.meta).catch(
          reportStorageError,
        );
      }
      reportCacheState(instanceId, path, null);
    } catch (reason) {
      const cached =
        reason instanceof NetworkUnavailableError && scope
          ? await savedRows<T>(scope, path, cacheKey)
          : null;
      if (cached) {
        shownPath.current = path;
        setData(cached.data);
        setMeta(cached.meta);
        setCachedAt(cached.cachedAt);
        reportCacheState(instanceId, path, cached.cachedAt);
      } else {
        shownPath.current = "";
        reportCacheState(instanceId, path, null);
        setError(reason instanceof Error ? reason.message : "Could not load this page.");
      }
    } finally {
      setLoading(false);
    }
  }, [allPages, cacheKey, instanceId, path, scope]);
  const updateLocal = useCallback(
    (update: (current: T[]) => T[]) => setData((current) => update(current)),
    [],
  );
  useEffect(() => {
    let current = true;
    if (!path) {
      const resetTimer = window.setTimeout(() => {
        if (!current) return;
        setData([]);
        setMeta(undefined);
        setCachedAt(null);
        setError("");
        setLoading(false);
        reportCacheState(instanceId, path, null);
      }, 0);
      return () => {
        current = false;
        window.clearTimeout(resetTimer);
        reportCacheState(instanceId, path, null);
      };
    }
    // Show what this device saved while the server is asked.
    let answered = false;
    if (scope && shownPath.current !== path) {
      void getCachedResource<T[]>(scope, cacheKey)
        .catch(() => null)
        .then((saved) => {
          if (!current || answered || !saved) return;
          shownPath.current = path;
          setData(saved.data);
          setMeta(saved.meta);
          setLoading(false);
        });
    }
    loadResourcePages<T>(path, allPages, apiPage)
      .then((response) => {
        answered = true;
        if (current) {
          shownPath.current = path;
          setData(response.data);
          setMeta(response.meta);
          setCachedAt(null);
          reportCacheState(instanceId, path, null);
          if (scope) {
            void putCachedResource(scope, cacheKey, response.data, response.meta).catch(
              reportStorageError,
            );
          }
        }
      })
      .catch(async (reason) => {
        answered = true;
        if (!current) return;
        const cached =
          reason instanceof NetworkUnavailableError && scope
            ? await savedRows<T>(scope, path, cacheKey)
            : null;
        if (!current) return;
        if (cached) {
          shownPath.current = path;
          setData(cached.data);
          setMeta(cached.meta);
          setCachedAt(cached.cachedAt);
          reportCacheState(instanceId, path, cached.cachedAt);
        } else {
          reportCacheState(instanceId, path, null);
          setError(reason instanceof Error ? reason.message : "Could not load this page.");
        }
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
      reportCacheState(instanceId, path, null);
    };
  }, [allPages, cacheKey, instanceId, path, scope]);

  useEffect(() => {
    const refreshOnline = () => void reload();
    // Another device changed something: only the lists that show it are read again.
    const changed = (event: Event) => {
      const sets = (event as CustomEvent<{ sets: DataSet[] }>).detail?.sets ?? [];
      if (setsOfPath(path).some((set) => sets.includes(set))) void reload();
    };
    window.addEventListener("bc-resource-refresh", refreshOnline);
    window.addEventListener("bc-data-changed", changed);
    return () => {
      window.removeEventListener("bc-resource-refresh", refreshOnline);
      window.removeEventListener("bc-data-changed", changed);
    };
  }, [path, reload]);
  return { data, loading, error, meta, reload, updateLocal, cachedAt };
}
