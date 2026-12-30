"use client";

import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { setsOfPath, type DataSet } from "./change-watch";
import { keepIfEqual } from "./keep-if-equal";
import { useAuth } from "./auth";
import { cachedApi } from "./offline-resource";

function reportCacheState(id: string, path: string, cachedAt: string | null) {
  window.dispatchEvent(
    new CustomEvent("bc-resource-cache-state", {
      detail: { id, path, cachedAt },
    }),
  );
}

export function useCachedQuery<T>(path: string, cacheKey = path) {
  const { user } = useAuth();
  const instanceId = useId();
  const [data, setData] = useState<T>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [cachedAt, setCachedAt] = useState<string | null>(null);
  const merchantId = user?.merchant_id;
  const membershipId = user?.membership_id;
  const scope = useMemo(
    () => (merchantId && membershipId ? { merchantId, membershipId } : null),
    [merchantId, membershipId],
  );

  const reload = useCallback(async () => {
    if (!path) {
      setData(undefined);
      setCachedAt(null);
      setError("");
      setLoading(false);
      reportCacheState(instanceId, path, null);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const result = await cachedApi<T>(scope, path, cacheKey);
      setData(result.data);
      setCachedAt(result.cachedAt);
      reportCacheState(instanceId, path, result.cachedAt);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not load this page.");
      reportCacheState(instanceId, path, null);
    } finally {
      setLoading(false);
    }
  }, [cacheKey, instanceId, path, scope]);

  useEffect(() => {
    const initialLoad = window.setTimeout(() => void reload(), 0);
    const refreshOnline = () => void reload();
    // Another device changed something: read again without a loading state, which
    // would close a form that is open on the page.
    let current = true;
    const changed = (event: Event) => {
      const sets = (event as CustomEvent<{ sets: DataSet[] }>).detail?.sets ?? [];
      if (!path || !setsOfPath(path).some((set) => sets.includes(set))) return;
      cachedApi<T>(scope, path, cacheKey)
        .then((result) => {
          if (!current) return;
          setData((shown) => keepIfEqual(shown, result.data));
          setCachedAt(result.cachedAt);
          reportCacheState(instanceId, path, result.cachedAt);
        })
        // What is on screen stays; the next change or reload tries again.
        .catch(() => undefined);
    };
    window.addEventListener("bc-resource-refresh", refreshOnline);
    window.addEventListener("bc-data-changed", changed);
    return () => {
      current = false;
      window.clearTimeout(initialLoad);
      window.removeEventListener("bc-resource-refresh", refreshOnline);
      window.removeEventListener("bc-data-changed", changed);
      reportCacheState(instanceId, path, null);
    };
  }, [cacheKey, instanceId, path, reload, scope]);

  return { data, loading, error, cachedAt, reload };
}
