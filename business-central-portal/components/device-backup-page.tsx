"use client";

import { useState } from "react";
import { useAuth } from "@/lib/auth";
import { post } from "@/lib/api";
import { usingFullyOfflineNativeDatabase } from "@/lib/native-database";
import { Button, Field, Form, PageHeader } from "./ui";

export function DeviceBackupPage() {
  const { isMerchant } = useAuth();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const available = usingFullyOfflineNativeDatabase() && isMerchant;

  return (
    <>
      <PageHeader
        title="Device backup"
        description="Protect the business data stored on this device."
      />
      {available ? (
        <Form
          onSubmit={async (event) => {
            const form = event.currentTarget;
            const fields = new FormData(form);
            const password = String(fields.get("password") ?? "");
            setMessage("");
            setError("");
            if (password !== fields.get("confirmation")) {
              setError("The backup passwords do not match.");
              return;
            }
            try {
              const result = await post<{ status: string }>("/local/backups/export", { password });
              form.reset();
              setMessage(
                result.status === "dismissed"
                  ? "Sharing was cancelled. No backup file was saved."
                  : result.status === "success"
                    ? "The encrypted backup was handed to your device. Keep the file and its password in a safe place."
                    : "Your device could not confirm whether the backup was saved. Check the destination you selected.",
              );
            } catch (failure) {
              setError(
                failure instanceof Error ? failure.message : "The backup could not be exported.",
              );
            }
          }}
        >
          <p>
            The backup holds your products, stock, sales, repairs and staff names, but no account
            passwords or sign-in sessions. To move to another device, install the app there and
            choose Restore from a backup on the first screen.
          </p>
          <Field
            label="Backup password"
            hint="Use at least 12 characters. Keep this password to decrypt the backup."
          >
            <input
              name="password"
              type="password"
              minLength={12}
              required
              autoComplete="new-password"
            />
          </Field>
          <Field label="Confirm backup password">
            <input
              name="confirmation"
              type="password"
              minLength={12}
              required
              autoComplete="new-password"
            />
          </Field>
          {error && <p role="alert">{error}</p>}
          {message && <p role="status">{message}</p>}
          <Button type="submit">Export encrypted backup</Button>
        </Form>
      ) : (
        <p>Device backups are available to the owner in the offline mobile application.</p>
      )}
    </>
  );
}
