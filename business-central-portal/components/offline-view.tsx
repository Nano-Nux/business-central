"use client";

import { useSearchParams } from "next/navigation";
import { offlineRecord } from "@/lib/offline-routes";
import { MovementDetailPage, TransactionDetailPage } from "./history-detail-page";
import { CustomerEditPage, DeliveryEditPage, RepairEditPage } from "./merchant-edit-pages";
import { RepairSyncReviewPage } from "./repair-sync-review-page";
import { EmptyState } from "./ui";

/** Shows a detail or edit screen from saved data when the server cannot build it. */
export function OfflineView() {
  const record = offlineRecord(useSearchParams().get("path") ?? "");
  if (record?.screen === "transaction") return <TransactionDetailPage id={record.id} />;
  if (record?.screen === "movement") return <MovementDetailPage id={record.id} />;
  if (record?.screen === "repair") return <RepairEditPage id={record.id} />;
  if (record?.screen === "customer") return <CustomerEditPage id={record.id} />;
  if (record?.screen === "delivery") return <DeliveryEditPage id={record.id} />;
  if (record?.screen === "sync-review") return <RepairSyncReviewPage operationId={record.id} />;
  return <EmptyState title="Not available offline" message="This screen needs a connection." />;
}
