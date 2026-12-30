"use client";

import { useEffect } from "react";

export function PwaRegister() {
  useEffect(() => {
    if ("serviceWorker" in navigator && process.env.NODE_ENV === "production") {
      // The first visit downloads every screen for offline use. Let the screen
      // that is being opened finish first.
      const register = () => {
        navigator.serviceWorker
          .register("/sw.js", { scope: "/", updateViaCache: "none" })
          .catch(() => undefined);
      };
      const registration = window.setTimeout(
        register,
        navigator.serviceWorker.controller ? 0 : 2_000,
      );
      const syncRequested = (event: MessageEvent) => {
        if (event.data?.type === "BUSINESS_CENTRAL_SYNC_REQUESTED") {
          window.dispatchEvent(new Event("bc-sync-requested"));
        }
      };
      navigator.serviceWorker.addEventListener("message", syncRequested);
      return () => {
        window.clearTimeout(registration);
        navigator.serviceWorker.removeEventListener("message", syncRequested);
      };
    }
  }, []);
  return null;
}
