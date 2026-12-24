"use client";

import { useRef, useState } from "react";
import { post } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useOffline } from "@/lib/offline";
import { useShop } from "@/lib/shop";
import { usingFullyOfflineNativeDatabase } from "@/lib/native-database";
import { useResource } from "@/lib/use-resource";
import { shopStockLocation } from "@/lib/shop-stock-location";
import { randomUuid } from "@/lib/random-uuid";
import type { Location, StorageItem } from "@/lib/types";
import { Button, Field, Form, Modal } from "./ui";

export function SerializedReceiptDialog({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const { isMerchant } = useAuth();
  const { currentShop } = useShop();
  const offline = useOffline();
  const stock = useResource<StorageItem>(
    currentShop
      ? `/inventory/storage?page_index=0&page_size=500&shop_id=${encodeURIComponent(currentShop.id)}`
      : "",
  );
  const locations = useResource<Location>("/inventory/locations?page_index=0&page_size=100");
  const location = shopStockLocation(locations.data, currentShop?.id);
  const pending = useRef<{ content: string; key: string } | null>(null);
  const [error, setError] = useState("");
  const temporarilyOffline = offline.status === "offline" && !usingFullyOfflineNativeDatabase();
  return (
    <Modal
      open
      title="Receive serialized stock"
      description="Record each physical unit and its original cost."
      onClose={onClose}
    >
      <Form
        onSubmit={async (event) => {
          setError("");
          try {
            if (!isMerchant || !location || temporarilyOffline)
              throw new Error("An owner and an available shop stock location are required.");
            const form = new FormData(event.currentTarget);
            const trackSerials = form.get("track_serials") === "on";
            const units = String(form.get("units") ?? "")
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter(Boolean)
              .map((line) => {
                const values = line.split(",").map((value) => value.trim());
                if (values.length > 3)
                  throw new Error(
                    "Use asset tag, serial number and optional barcode on each line.",
                  );
                return {
                  asset_tag: values[0],
                  serial_number:
                    values[1] || (trackSerials && values.length === 1 ? values[0] : ""),
                  barcode: values[2] || undefined,
                };
              });
            const content = {
              variant_id: String(form.get("variant_id")),
              destination_location_id: location.id,
              unit_cost: String(form.get("unit_cost")),
              track_serials: trackSerials,
              units,
            };
            const signature = JSON.stringify(content);
            if (pending.current?.content !== signature)
              pending.current = { content: signature, key: `serialized:${randomUuid()}` };
            await post("/inventory/serialized-receipts", {
              ...content,
              event_key: pending.current.key,
            });
            await onSaved();
            onClose();
          } catch (failure) {
            setError(
              failure instanceof Error
                ? failure.message
                : "Serialized stock could not be received.",
            );
          }
        }}
      >
        <Field label="Product variant">
          <select name="variant_id" required defaultValue="">
            <option value="" disabled>
              Choose a stock-tracked product
            </option>
            {stock.data
              .filter((item) => item.is_stock_tracked)
              .map((item) => (
                <option key={item.id} value={item.id}>
                  {item.product_name} · {item.variant_name}
                </option>
              ))}
          </select>
        </Field>
        <Field label="Original unit cost">
          <input name="unit_cost" type="number" min="0" step="0.01" required />
        </Field>
        <label className="check-field">
          <input name="track_serials" type="checkbox" defaultChecked />
          <span>Track serial numbers</span>
        </label>
        <Field
          label="Stock units"
          hint="One unit per line: asset tag, serial number, optional barcode. A serial number alone uses that number as its asset tag and barcode. Maximum 500 units."
        >
          <textarea
            name="units"
            rows={7}
            required
            placeholder={"PHONE-001, IMEI-001\nPHONE-002, IMEI-002"}
          />
        </Field>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {temporarilyOffline && (
          <p>A connection is required for serialized receiving in the web application.</p>
        )}
        <Button
          type="submit"
          disabled={
            !isMerchant ||
            temporarilyOffline ||
            stock.loading ||
            locations.loading ||
            !!stock.error ||
            !!locations.error
          }
        >
          Receive units
        </Button>
      </Form>
    </Modal>
  );
}
