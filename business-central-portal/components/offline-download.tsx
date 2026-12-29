"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getMetadata } from "@/lib/offline-db";
import { DOWNLOAD_STATE, downloadShopData, type DownloadState } from "@/lib/offline-download";
import { useOffline } from "@/lib/offline";
import { useShop } from "@/lib/shop";
import { usingFullyOfflineNativeDatabase } from "@/lib/native-database";

const REFRESH_AFTER_MS = 15 * 60_000;

/** Keeps a copy of the shop's data on the device and says whether it is ready. */
export function OfflineDownload() {
  const { scope, status, storageAvailable, pending } = useOffline();
  const { currentShop } = useShop();
  const shopId = currentShop?.id;
  const [state, setState] = useState<DownloadState | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const running = useRef(false);
  const enabled = storageAvailable && !usingFullyOfflineNativeDatabase();

  const refresh = useCallback(
    async (force = false) => {
      if (!enabled || !scope || !shopId || running.current) return;
      const saved = await getMetadata<DownloadState>(scope, DOWNLOAD_STATE).catch(() => null);
      const current = saved?.shopId === shopId ? saved : null;
      setState(current);
      if (status !== "online" || !navigator.onLine) return;
      if (!force && current?.complete && Date.now() - Date.parse(current.at) < REFRESH_AFTER_MS)
        return;
      running.current = true;
      setProgress(0);
      try {
        const next = await downloadShopData(scope, shopId, (done, total) =>
          setProgress(Math.round((done * 100) / total)),
        );
        if (next) setState(next);
      } catch {
        // The connection dropped. The next reconnection tries again.
      } finally {
        running.current = false;
        setProgress(null);
      }
    },
    [enabled, scope, shopId, status],
  );

  // Show what is saved at once, before any new download starts.
  useEffect(() => {
    if (!enabled || !scope || !shopId) return;
    void getMetadata<DownloadState>(scope, DOWNLOAD_STATE)
      .then((saved) => setState(saved?.shopId === shopId ? saved : null))
      .catch(() => undefined);
  }, [enabled, scope, shopId]);

  useEffect(() => {
    const first = window.setTimeout(() => void refresh(), 1_500);
    const timer = window.setInterval(() => void refresh(), 60_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [refresh, pending]);

  if (!enabled || !shopId) return null;
  const label =
    progress !== null
      ? `Saving for offline ${progress}%`
      : state?.complete
        ? `Ready for offline · ${new Date(state.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
        : state
          ? "Offline copy is incomplete"
          : "Not ready for offline";
  return (
    <button
      type="button"
      className="offline-download"
      data-ready={state?.complete ? "true" : "false"}
      title="Save the latest shop data on this device"
      disabled={progress !== null || status !== "online"}
      onClick={() => void refresh(true)}
    >
      {label}
    </button>
  );
}
