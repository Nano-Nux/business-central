"use client";

import { useTranslation } from "@/lib/i18n";
import { SyncStatusPanel } from "@/components/sync-status-panel";
import { PageHeader } from "@/components/ui";
import { UnsentBackup, UnsentSales } from "@/components/unsent-tools";

export function SyncSettingsPage() {
  const { t } = useTranslation();
  return (
    <>
      <PageHeader
        eyebrow={t("settings.language.eyebrow", "Settings")}
        title={t("settings.cards.sync.title", "Data sync")}
        description={t(
          "settings.cards.sync.description",
          "See changes waiting to be sent, fix problems, and sync now.",
        )}
      />
      <UnsentSales />
      <SyncStatusPanel />
      <UnsentBackup />
    </>
  );
}
