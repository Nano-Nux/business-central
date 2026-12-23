"use client";

import { useState } from "react";
import { patch } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useShop } from "@/lib/shop";
import { usingFullyOfflineNativeDatabase } from "@/lib/native-database";
import { Button, Form, PageHeader } from "./ui";

export function DeviceModulesPage() {
  const { isMerchant } = useAuth();
  const { currentShop } = useShop();
  const [error, setError] = useState("");
  return (
    <>
      <PageHeader
        title="Device modules"
        description="Choose the workflows available in this shop."
      />
      {isMerchant && currentShop && usingFullyOfflineNativeDatabase() ? (
        <Form
          className="card settings-stack"
          key={`${currentShop.id}:${currentShop.module_codes.join()}`}
          onSubmit={async (event) => {
            const form = new FormData(event.currentTarget);
            try {
              await patch(`/shops/${currentShop.id}`, {
                module_codes: form.get("repair") === "on" ? ["repair"] : [],
              });
              window.location.reload();
            } catch (failure) {
              setError(failure instanceof Error ? failure.message : "Modules could not be saved.");
            }
          }}
        >
          <p>
            Retail POS, stock and reports are always available. Existing repair records are kept
            when repair services are disabled.
          </p>
          <label className="check-field">
            <input
              name="repair"
              type="checkbox"
              defaultChecked={currentShop.module_codes.includes("repair")}
            />
            <span>Repair services</span>
          </label>
          {error && <p role="alert">{error}</p>}
          <Button type="submit">Save modules</Button>
        </Form>
      ) : (
        <p>Device modules are managed by the owner in the offline mobile application.</p>
      )}
    </>
  );
}
