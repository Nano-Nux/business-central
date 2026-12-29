"use client";

import { useState } from "react";
import Link from "next/link";
import { useTranslation } from "@/lib/i18n";
import { useOffline } from "@/lib/offline";
import { MAX_SYNC_RETRY_COUNT } from "@/lib/portal-sync";
import { rejectedChanges, rejectionReason } from "@/lib/sync-rejections";

/** Shows why the server refused a change, as soon as the answer arrives. */
export function SyncRejectionNotice() {
  const offline = useOffline();
  const { t } = useTranslation();
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const rejected = rejectedChanges(offline.operations, MAX_SYNC_RETRY_COUNT).filter(
    (operation) => !dismissed.has(operation.operationId),
  );
  if (rejected.length === 0) return null;
  return (
    <div className="sync-rejection-notice" role="alert">
      <div>
        <strong>{t("nav.not_saved", "The server did not save your change")}</strong>
        {rejected.slice(0, 3).map((operation) => (
          <p key={operation.operationId}>{rejectionReason(operation)}</p>
        ))}
        {rejected.length > 3 && <p>+{rejected.length - 3}</p>}
      </div>
      <Link href="/settings/sync" className="button button-secondary">
        {t("nav.review_sync", "Review sync")}
      </Link>
      <button
        type="button"
        className="button button-secondary"
        onClick={() =>
          setDismissed(new Set([...dismissed, ...rejected.map((item) => item.operationId)]))
        }
      >
        {t("nav.dismiss", "Dismiss")}
      </button>
    </div>
  );
}
