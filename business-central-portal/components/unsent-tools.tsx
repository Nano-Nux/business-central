"use client";

import { ChangeEvent, useState } from "react";
import { formatMoney } from "@/lib/currency";
import { currentDateOnly, deviceTimezone } from "@/lib/date-time";
import { useOffline } from "@/lib/offline";
import { createBackup, restoreBackup } from "@/lib/offline-backup";
import { saveFile } from "@/lib/save-file";

/** Sales made on this device that the server does not have yet. */
export function UnsentSales() {
  const { operations } = useOffline();
  const sales = operations.filter(
    (operation) => operation.entityType === "POS_CHECKOUT" && operation.status !== "SYNCED",
  );
  if (!sales.length) return null;
  const totals = new Map<string, number>();
  let today = 0;
  for (const sale of sales) {
    const snapshot = sale.payload.snapshot as
      { grand_total?: string; currency_code?: string } | undefined;
    const currency = snapshot?.currency_code ?? "USD";
    totals.set(currency, (totals.get(currency) ?? 0) + Number(snapshot?.grand_total ?? 0));
    if (new Date(sale.clientCreatedAt).toDateString() === new Date().toDateString()) today += 1;
  }
  return (
    <p className="notice" role="status">
      {sales.length} sale{sales.length === 1 ? "" : "s"} on this device not sent yet ({today}{" "}
      today), total{" "}
      <strong>
        {[...totals].map(([currency, total]) => formatMoney(String(total), currency)).join(" + ")}
      </strong>
      . The figures below do not include them.
    </p>
  );
}

export function UnsentBackup() {
  const { scope, refresh, syncNow } = useOffline();
  const [message, setMessage] = useState("");

  async function download() {
    if (!scope) return;
    const { text, count } = await createBackup(scope);
    if (!count) {
      setMessage("There are no unsent changes to save.");
      return;
    }
    try {
      const saved = await saveFile(
        new Blob([text], { type: "application/json" }),
        `unsent-changes-${currentDateOnly(deviceTimezone())}.json`,
      );
      setMessage(
        saved === "cancelled"
          ? "The file was not saved."
          : `Saved ${count} unsent change(s) to a file. Keep it private.`,
      );
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : "The file could not be saved.");
    }
  }

  async function restore(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !scope) return;
    try {
      const count = await restoreBackup(scope, await file.text());
      setMessage(`Restored ${count} unsent change(s).`);
      await refresh();
      if (navigator.onLine) void syncNow();
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : "The backup could not be restored.");
    }
  }

  return (
    <section className="card">
      <strong>Backup of unsent changes</strong>
      <p>
        Unsent sales and changes exist only on this device. Save them to a file if the device may be
        lost or its browser data cleared.
      </p>
      <div className="sync-operation-actions">
        <button type="button" className="button button-secondary" onClick={() => void download()}>
          Save to file
        </button>
        <label className="button button-secondary">
          Restore from file
          <input type="file" accept="application/json,.json" hidden onChange={restore} />
        </label>
      </div>
      {message && <p role="status">{message}</p>}
    </section>
  );
}
