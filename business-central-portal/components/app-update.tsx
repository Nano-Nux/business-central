"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  appUpdateProgress,
  appUpdatesSupported,
  checkForAppUpdate,
  currentAppVersion,
  dismissAppUpdate,
  installAppUpdate,
  reportAppReady,
  shouldOfferAppUpdate,
  type AppUpdateCheck,
  type AppVersion,
} from "@/lib/app-update";
import { useTranslation } from "@/lib/i18n";
import { alertDialog, confirmDialog } from "./app-dialogs";
import { Icon } from "./icons";
import { Badge, Button, PageHeader } from "./ui";

const RECHECK_MS = 6 * 60 * 60 * 1000;
type Translate = ReturnType<typeof useTranslation>["t"];

function errorText(error: unknown, t: Translate) {
  const code = error instanceof Error ? error.message : "";
  if (code === "offline") return t("settings.app_update.error_offline");
  if (code === "invalid") return t("settings.app_update.error_invalid");
  return t("settings.app_update.error_failed");
}

async function install(t: Translate) {
  try {
    await installAppUpdate({
      installing: t("settings.app_update.installing"),
      done: t("settings.app_update.done"),
      failed: t("settings.app_update.notification_failed"),
    });
  } catch (error) {
    await alertDialog(errorText(error, t), t("settings.app_update.title"));
  }
}

const PAGE = "/settings/app-update";

function useUpdateProgress() {
  return useSyncExternalStore(appUpdateProgress.subscribe, appUpdateProgress.get, () => null);
}

function UpdateProgress({ progress }: { progress: number }) {
  const { t } = useTranslation();
  // The bar is full while the app verifies and unpacks the download.
  const label =
    progress < 1 ? t("settings.app_update.downloading") : t("settings.app_update.finishing");
  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", gap: "1rem" }}>
        <span>{label}</span>
        <strong>{Math.floor(progress * 100)}%</strong>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.floor(progress * 100)}
        style={{
          height: "0.75rem",
          marginTop: "0.4rem",
          borderRadius: "999px",
          overflow: "hidden",
          background: "rgba(128, 128, 128, 0.25)",
        }}
      >
        <div style={{ width: `${progress * 100}%`, height: "100%", background: "var(--green)" }} />
      </div>
    </div>
  );
}

/**
 * Offers each new version once. Progress covers any screen except the App update
 * page, which shows it in place.
 */
export function AppUpdateHost() {
  const { t } = useTranslation();
  const progress = useUpdateProgress();
  const pathname = usePathname();
  const latestT = useRef(t);
  useEffect(() => {
    latestT.current = t;
  }, [t]);

  useEffect(() => {
    if (!appUpdatesSupported()) return;
    void reportAppReady().catch(() => undefined);
    let asking = false;
    async function offer() {
      if (asking || appUpdateProgress.get() !== null) return;
      asking = true;
      try {
        const check = await checkForAppUpdate();
        if (!shouldOfferAppUpdate(check)) return;
        const text = latestT.current;
        const message = [text("settings.app_update.prompt"), check.latest?.notes]
          .filter(Boolean)
          .join("\n\n");
        const accepted = await confirmDialog(message, {
          title: text("settings.app_update.available"),
          confirmLabel: text("settings.app_update.install"),
          danger: false,
        });
        if (accepted) await install(latestT.current);
        else dismissAppUpdate(check);
      } catch {
        // Offline or no server: ask again when the connection returns.
      } finally {
        asking = false;
      }
    }
    void offer();
    const online = () => void offer();
    window.addEventListener("online", online);
    const timer = setInterval(online, RECHECK_MS);
    return () => {
      window.removeEventListener("online", online);
      clearInterval(timer);
    };
  }, []);

  if (progress === null || pathname === PAGE) return null;
  return (
    <div className="modal-backdrop app-dialog-backdrop" role="presentation">
      <section
        className="modal app-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t("settings.app_update.installing")}
      >
        <div className="modal-head">
          <h2>{t("settings.app_update.installing")}</h2>
        </div>
        <p className="app-dialog-message">{t("settings.app_update.keep_open")}</p>
        <UpdateProgress progress={progress} />
      </section>
    </div>
  );
}

export function AppUpdatePage() {
  const { t, language } = useTranslation();
  const progress = useUpdateProgress();
  const [version, setVersion] = useState<AppVersion | null>(null);
  const [check, setCheck] = useState<AppUpdateCheck | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [checking, setChecking] = useState(false);
  const [supported, setSupported] = useState<boolean | null>(null);

  const refresh = useCallback(async () => {
    setChecking(true);
    setError(null);
    try {
      const result = await checkForAppUpdate();
      setCheck(result);
      setVersion(result.current);
    } catch (failure) {
      setCheck(null);
      setError(failure);
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    const available = appUpdatesSupported();
    queueMicrotask(() => {
      setSupported(available);
      if (!available) return;
      void currentAppVersion()
        .then(setVersion)
        .catch(() => undefined);
      void refresh();
    });
  }, [refresh]);

  const describe = (value: AppVersion) =>
    [
      value.release,
      value.built_at &&
        new Date(value.built_at * 1000).toLocaleString(language, {
          dateStyle: "medium",
          timeStyle: "short",
        }),
    ]
      .filter(Boolean)
      .join(" · ") || value.version.slice(0, 8);
  const latest = check?.latest;

  return (
    <>
      <div style={{ marginBottom: "0.75rem" }}>
        <Link
          href="/settings"
          className="button secondary"
          style={{ display: "inline-flex", gap: "0.4rem", alignItems: "center" }}
        >
          <span style={{ transform: "rotate(180deg)", display: "inline-block" }}>
            <Icon name="arrow" size={16} />
          </span>
          {t("common.back", "Back to Settings")}
        </Link>
      </div>
      <PageHeader
        eyebrow={t("settings.language.eyebrow", "Settings")}
        title={t("settings.app_update.title")}
        description={t("settings.app_update.description")}
      />
      {supported === false && <p>{t("settings.app_update.unsupported")}</p>}
      {supported && (
        <div className="card settings-stack">
          <div className="card-head">
            <div>
              <h2>{t("settings.app_update.installed")}</h2>
              <p>{version ? describe(version) : "…"}</p>
            </div>
            {check?.status === "current" && (
              <Badge tone="success">{t("settings.app_update.up_to_date")}</Badge>
            )}
          </div>
          {latest && (
            <div>
              <h3>{t("settings.app_update.available")}</h3>
              <p>
                {describe(latest)}
                {latest.size_bytes > 0 && ` · ${(latest.size_bytes / 1_048_576).toFixed(1)} MB`}
              </p>
              {latest.notes && <p style={{ whiteSpace: "pre-wrap" }}>{latest.notes}</p>}
              {check.status === "app_required" && (
                <p role="status">{t("settings.app_update.app_required")}</p>
              )}
              {latest.failed_before && (
                <p role="status">{t("settings.app_update.failed_before")}</p>
              )}
            </div>
          )}
          {progress !== null && (
            <div>
              <UpdateProgress progress={progress} />
              <p>{t("settings.app_update.keep_open")}</p>
            </div>
          )}
          {error !== null && <p role="alert">{errorText(error, t)}</p>}
          <div className="modal-actions">
            <Button
              type="button"
              variant="secondary"
              disabled={checking || progress !== null}
              onClick={() => void refresh()}
            >
              {checking ? t("settings.app_update.checking") : t("settings.app_update.check")}
            </Button>
            {check?.status === "available" && (
              <Button type="button" disabled={progress !== null} onClick={() => void install(t)}>
                {t("settings.app_update.install")}
              </Button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
