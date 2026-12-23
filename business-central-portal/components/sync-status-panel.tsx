"use client";

import { useState } from "react";
import Link from "next/link";
import { useOffline } from "@/lib/offline";
import { usingFullyOfflineNativeDatabase } from "@/lib/native-database";
import { confirmDialog } from "@/components/app-dialogs";

function operationLabel(entityType: string) {
  if (entityType === "SHOP_SETTINGS") return "Shop settings";
  if (entityType === "POS_CHECKOUT") return "Offline checkout";
  if (entityType === "PROMOTION") return "Promotion";
  if (entityType === "PROMOTION_SCOPE") return "Promotion scope";
  if (entityType === "PROMOTION_CODE") return "Promotion code";
  if (entityType === "REPAIR_SERVICE") return "Repair catalog";
  if (entityType === "REPAIR_ORDER") return "Repair ticket";
  if (entityType === "REPAIR_PART") return "Repair stock part";
  if (entityType === "REPAIR_PAYMENT") return "Repair payment";
  if (entityType === "REPAIR_IMAGE") return "Repair image";
  if (entityType === "SHOP") return "Shop settings";
  if (entityType === "CATALOG_PRODUCT") return "Product";
  if (entityType === "CATALOG_VARIANT") return "Product variant";
  return entityType;
}

export function SyncStatusPanel() {
  const offline = useOffline();
  const [resolving, setResolving] = useState<string | null>(null);
  if (usingFullyOfflineNativeDatabase())
    return <span className="sync-status-panel">Saved on this device</span>;
  const visible = offline.operations.filter((operation) => operation.status !== "SYNCED");
  const unsuccessful = visible.filter((operation) =>
    ["FAILED", "REJECTED", "CONFLICT", "BLOCKED"].includes(operation.status),
  );

  const hasFailingAttempts =
    offline.consecutiveSyncErrors >= 5 ||
    unsuccessful.some((op) => (op.retryCount ?? 0) >= 5 || op.status === "FAILED");

  const hasIssues =
    offline.conflicts > 0 ||
    offline.rejected > 0 ||
    offline.failed > 0 ||
    Boolean(offline.lastError) ||
    hasFailingAttempts;

  const summaryTone = hasIssues
    ? "danger"
    : offline.storage.warning || offline.pending > 0
      ? "warning"
      : offline.staleResources.length > 0
        ? "info"
        : "success";

  const summaryLabel =
    offline.conflicts > 0 || offline.rejected > 0 || offline.failed > 0 || hasFailingAttempts
      ? "Review sync"
      : offline.pending > 0
        ? `${offline.pending} pending`
        : offline.lastError
          ? "Sync issue"
          : "Synced";

  return (
    <details className="sync-status-panel">
      <summary className={`sync-summary-${summaryTone}`}>{summaryLabel}</summary>
      <div className="sync-status-menu">
        <div className="sync-status-head">
          <div className="sync-status-head-title">
            <strong>Synchronization</strong>
            <span className={`live-dot connectivity-${offline.status}`} />
          </div>
          <small>
            {offline.status === "offline"
              ? "Waiting for a connection"
              : offline.status === "syncing"
                ? "Synchronizing changes with server…"
                : offline.status === "reconnecting"
                  ? "Reconnecting to server…"
                  : hasIssues
                    ? "Synchronization needs attention"
                    : visible.length === 0
                      ? "All changes synchronized"
                      : "Backend-authoritative temporary offline mode"}
          </small>
        </div>
        {offline.lastError && (
          <div className="sync-status-error-block">
            <p className="sync-status-error">{offline.lastError}</p>
            {hasFailingAttempts && (
              <p className="sync-status-error-hint">
                Synchronization received errors{" "}
                {offline.consecutiveSyncErrors >= 5
                  ? `${offline.consecutiveSyncErrors} times`
                  : "5 times"}
                . You can remove that failing data below.
              </p>
            )}
            <div className="sync-operation-actions">
              <button
                type="button"
                className="button button-secondary"
                disabled={
                  Boolean(resolving) || offline.status === "offline" || offline.status === "syncing"
                }
                onClick={() => {
                  setResolving("sync-error");
                  void offline.syncNow().finally(() => setResolving(null));
                }}
              >
                Retry sync
              </button>
              {hasFailingAttempts && (
                <button
                  type="button"
                  className="button button-danger"
                  disabled={Boolean(resolving)}
                  onClick={async () => {
                    if (
                      !await confirmDialog(
                        "Remove the failing offline data? This action cannot be undone.",
                      )
                    ) {
                      return;
                    }
                    setResolving("remove-failing");
                    void offline.discardFailingOperations().finally(() => setResolving(null));
                  }}
                >
                  {resolving === "remove-failing" ? "Removing…" : "Remove data"}
                </button>
              )}
              <button
                type="button"
                className="button button-secondary"
                disabled={Boolean(resolving)}
                onClick={() => offline.clearLastError()}
              >
                Dismiss
              </button>
            </div>
          </div>
        )}
        {offline.storage.warning && (
          <p className="sync-storage-warning">{offline.storage.warning}</p>
        )}
        {offline.storage.quota !== null && (
          <small className="sync-storage-usage">
            Offline storage: {formatBytes(offline.storage.usage ?? 0)} of{" "}
            {formatBytes(offline.storage.quota)} used
            {offline.storage.persisted ? " (protected)" : ""}
          </small>
        )}
        {offline.staleResources.length > 0 && (
          <p className="sync-stale-resources">
            {offline.staleResources.length} view
            {offline.staleResources.length === 1 ? " is" : "s are"} showing saved data. They refresh
            automatically after reconnection.
          </p>
        )}
        {unsuccessful.length > 1 && (
          <div className="sync-bulk-actions">
            <button
              type="button"
              className="button button-secondary"
              disabled={
                Boolean(resolving) || offline.status === "offline" || offline.status === "syncing"
              }
              onClick={() => {
                setResolving("bulk-retry");
                void offline.retryAllUnsuccessful().finally(() => setResolving(null));
              }}
            >
              {resolving === "bulk-retry" ? "Retrying all…" : `Retry all (${unsuccessful.length})`}
            </button>
            <button
              type="button"
              className="button button-danger"
              disabled={Boolean(resolving)}
              onClick={async () => {
                if (
                  !await confirmDialog(
                    `Remove all ${unsuccessful.length} unsuccessful offline records? This action cannot be undone.`,
                  )
                ) {
                  return;
                }
                setResolving("bulk-delete");
                void offline.discardAllUnsuccessful().finally(() => setResolving(null));
              }}
            >
              {resolving === "bulk-delete"
                ? "Removing all…"
                : `Remove all (${unsuccessful.length})`}
            </button>
          </div>
        )}
        {visible.length === 0 && !offline.lastError && (
          <div className="sync-status-empty">
            <p>All offline changes have been synchronized with the server.</p>
            {offline.lastSyncAt && (
              <small>
                Last synchronized:{" "}
                {new Intl.DateTimeFormat("en", {
                  dateStyle: "medium",
                  timeStyle: "short",
                }).format(new Date(offline.lastSyncAt))}
              </small>
            )}
          </div>
        )}
        <div className="sync-operation-list">
          {visible.map((operation) => {
            const isProcessing = resolving === operation.operationId;
            const attemptCount = operation.retryCount ?? 0;
            const isFailing = attemptCount >= 5 || operation.status === "FAILED";
            return (
              <article key={operation.operationId}>
                <div>
                  <strong>{operationLabel(operation.entityType)}</strong>
                  <span className={`sync-state sync-state-${operation.status.toLowerCase()}`}>
                    {operation.operationType} · {operation.status}
                    {attemptCount > 0 &&
                      ` (${attemptCount} attempt${attemptCount === 1 ? "" : "s"})`}
                  </span>
                </div>
                <small>
                  Saved{" "}
                  {new Intl.DateTimeFormat("en", {
                    dateStyle: "medium",
                    timeStyle: "short",
                  }).format(new Date(operation.clientCreatedAt))}
                </small>
                {operation.lastError && <p className="sync-item-error">{operation.lastError}</p>}
                {isFailing && (
                  <p className="sync-retry-notice">
                    Error received {attemptCount || 5} times. You can remove this data to unblock
                    synchronization.
                  </p>
                )}
                {operation.entityType === "REPAIR_ORDER" &&
                  operation.operationType === "CREATE" &&
                  (operation.status === "REJECTED" || operation.status === "FAILED") && (
                    <Link
                      className="button button-secondary"
                      href={`/repairs/sync-review/${encodeURIComponent(operation.operationId)}`}
                    >
                      Review and edit repair
                    </Link>
                  )}
                {operation.entityType === "POS_CHECKOUT" && operation.status === "REJECTED" && (
                  <div className="sync-checkout-review">
                    {Boolean(operation.serverPayload?.payment_authorization_required) && (
                      <p>
                        No external payment was captured. Complete provider authorization before
                        retrying this checkout.
                      </p>
                    )}
                    {Boolean(operation.serverPayload?.authoritative_quote) && (
                      <p>
                        Authoritative total:{" "}
                        <strong>
                          {String(
                            (
                              (operation.serverPayload?.authoritative_quote ?? {}) as Record<
                                string,
                                unknown
                              >
                            ).grand_total ?? "Review required",
                          )}
                        </strong>
                        . The provisional record remains saved.
                      </p>
                    )}
                    <Link className="button button-secondary" href="/pos">
                      Review checkout
                    </Link>
                  </div>
                )}
                {operation.status === "CONFLICT" ? (
                  <>
                    {operation.serverOperationId ? (
                      <>
                        <p>
                          The server copy is being shown. Keep it or intentionally apply your saved
                          change over the latest server version.
                        </p>
                        <div className="sync-conflict-actions">
                          <button
                            type="button"
                            className="button button-secondary"
                            disabled={Boolean(resolving) || offline.status === "offline"}
                            onClick={() => {
                              setResolving(operation.operationId);
                              void offline
                                .resolveConflict(operation, "KEEP_SERVER")
                                .finally(() => setResolving(null));
                            }}
                          >
                            Keep server copy
                          </button>
                          <button
                            type="button"
                            className="button button-primary"
                            disabled={Boolean(resolving) || offline.status === "offline"}
                            onClick={async () => {
                              if (
                                !await confirmDialog(
                                  "Apply your saved change over the latest server version?",
                                )
                              )
                                return;
                              setResolving(operation.operationId);
                              void offline
                                .resolveConflict(operation, "APPLY_CLIENT")
                                .finally(() => setResolving(null));
                            }}
                          >
                            Apply my change
                          </button>
                        </div>
                      </>
                    ) : (
                      <p>This change needs review before it can be replayed.</p>
                    )}
                    <div className="sync-operation-actions">
                      <button
                        type="button"
                        className="button button-secondary"
                        disabled={Boolean(resolving) || offline.status === "syncing"}
                        onClick={() => {
                          setResolving(operation.operationId);
                          void offline.retryOperation(operation).finally(() => setResolving(null));
                        }}
                      >
                        {isProcessing ? "Retrying…" : "Retry"}
                      </button>
                      <button
                        type="button"
                        className="button button-danger"
                        disabled={Boolean(resolving)}
                        onClick={async () => {
                          if (
                            !await confirmDialog(
                              "Remove this offline data? This action cannot be undone.",
                            )
                          ) {
                            return;
                          }
                          setResolving(operation.operationId);
                          void offline
                            .discardOperation(operation)
                            .finally(() => setResolving(null));
                        }}
                      >
                        {isProcessing ? "Removing…" : "Remove data"}
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="sync-operation-actions">
                    <button
                      type="button"
                      className="button button-secondary"
                      disabled={Boolean(resolving) || offline.status === "syncing"}
                      onClick={() => {
                        setResolving(operation.operationId);
                        void offline.retryOperation(operation).finally(() => setResolving(null));
                      }}
                    >
                      {isProcessing ? "Retrying…" : "Retry"}
                    </button>
                    <button
                      type="button"
                      className="button button-danger"
                      disabled={Boolean(resolving)}
                      onClick={async () => {
                        if (
                          !await confirmDialog("Remove this offline data? This action cannot be undone.")
                        ) {
                          return;
                        }
                        setResolving(operation.operationId);
                        void offline.discardOperation(operation).finally(() => setResolving(null));
                      }}
                    >
                      {isProcessing ? "Removing…" : "Remove data"}
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
        {offline.status !== "offline" && (
          <button
            type="button"
            className="button button-primary"
            onClick={() => void offline.syncNow()}
            disabled={offline.status === "syncing"}
          >
            {offline.status === "syncing" ? "Synchronizing…" : "Sync now"}
          </button>
        )}
      </div>
    </details>
  );
}

function formatBytes(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KB`;
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}
