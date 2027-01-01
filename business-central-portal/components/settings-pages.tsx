"use client";

import { saveRecord } from "@/lib/offline-records";
import { randomUuid } from "@/lib/random-uuid";

import Link from "next/link";
import { takenValues } from "@/lib/form-rules";
import { FormEvent, useEffect, useMemo, useState } from "react";
import { Icon } from "./icons";
import { Badge, Button, EmptyState, Field, Form, Loading, PageHeader, StatusBadge } from "./ui";
import {
  bluetoothAvailable,
  connectPrinter,
  storedPrinterFontSizePx,
  storedPrinterPaperWidthMm,
  storePrinterFontSizePx,
  storePrinterPaperWidthMm,
  scanPrinter,
  getActivePrinter,
  printInvoice,
  storedPrintMode,
  storePrintMode,
  storedPrintType,
  storePrintType,
  type PrintMode,
  type PrintType,
  usingNativePrinterBridge,
  type PrinterDevice,
} from "@/lib/thermal-printer";
import { list, patch } from "@/lib/api";
import { useResource } from "@/lib/use-resource";
import type { CustomFieldDefinition, Merchant, Shop } from "@/lib/types";
import { useShop } from "@/lib/shop";
import { InvoiceReceipt } from "./invoice-receipt";
import { ImageSourceField, imageAction, prepareImageSubmissions } from "./image-source-input";
import { useAuth } from "@/lib/auth";
import type { Invoice } from "@/lib/types";
import { useOffline } from "@/lib/offline";
import { queueShopSettingsUpdate } from "@/lib/offline-settings";
import { queueMerchantUpdate } from "@/lib/offline-merchant";
import { imageUploadMarker } from "@/lib/offline-images";
import { putCachedResource } from "@/lib/offline-db";
import { formatShopAddress } from "@/lib/shop-address";
import { currencyLabel } from "@/lib/currency";
import { getCanonicalWorkspaceHref } from "@/lib/workspace-routes";
import { formatPosModeName, getLandingPageOptions, isAiWorkspacePath } from "@/lib/navigation";
import {
  AVAILABLE_THEMES,
  AVAILABLE_LAYOUTS,
  applyTheme,
  applyLayout,
  getStoredTheme,
  getStoredLayout,
  resolveInitialTheme,
  resolveInitialLayout,
  CUSTOM_COLOR_THEME_ID,
  getCustomThemeConfig,
  applyCustomTheme,
  generateHarmonious5ColorSetup,
  isValidHexColor,
  type MerchantCustomTheme,
  applyMerchantCustomTheme,
  getCachedMerchantCustomThemes,
  setCachedMerchantCustomThemes,
} from "@/lib/theme-storage";

import { useTranslation } from "@/lib/i18n";
import { usingFullyOfflineNativeDatabase } from "@/lib/native-database";
import { appUpdatesSupported } from "@/lib/app-update";
import { confirmDialog, alertDialog } from "@/components/app-dialogs";

export function SettingsPage() {
  const { isMerchant } = useAuth();
  const { t } = useTranslation();

  return (
    <>
      <PageHeader
        eyebrow={t("settings.language.eyebrow", "Settings")}
        title={t("settings.page_title", "Settings")}
        description={
          isMerchant
            ? t(
                "settings.page_description_merchant",
                "Manage your business details, language preferences, and how invoices are printed.",
              )
            : t(
                "settings.page_description_staff",
                "Manage workspace language, thermal printer connection, and receipt printing preferences for your workstation.",
              )
        }
      />
      <div className="settings-grid">
        {isMerchant && usingFullyOfflineNativeDatabase() && (
          <Link href="/settings/device-modules" className="settings-card">
            <span className="stat-icon mint">
              <Icon name="store" />
            </span>
            <div>
              <h2>Device modules</h2>
              <p>Enable repair services for this shop.</p>
            </div>
            <Icon name="arrow" />
          </Link>
        )}
        {isMerchant && usingFullyOfflineNativeDatabase() && (
          <Link href="/settings/device-backup" className="settings-card">
            <span className="stat-icon mint">
              <Icon name="store" />
            </span>
            <div>
              <h2>Device backup</h2>
              <p>Export a password-protected copy of local business data.</p>
            </div>
            <Icon name="arrow" />
          </Link>
        )}
        {isMerchant && (
          <Link href="/settings/payment-types" className="settings-card">
            <span className="stat-icon mint">
              <Icon name="receipt" />
            </span>
            <div>
              <h2>{t("settings.cards.payment_types.title", "Payment types")}</h2>
              <p>
                {t(
                  "settings.cards.payment_types.description",
                  "Merchant-wide Cash, Online, and future Digital payment choices.",
                )}
              </p>
            </div>
            <Icon name="arrow" />
          </Link>
        )}
        {isMerchant && (
          <Link href="/settings/merchant" className="settings-card">
            <span className="stat-icon mint">
              <Icon name="store" />
            </span>
            <div>
              <h2>{t("settings.cards.merchant_shops.title", "Merchant & shops")}</h2>
              <p>
                {t(
                  "settings.cards.merchant_shops.description",
                  "Business identity, contact details, shops and operating timezone.",
                )}
              </p>
            </div>
            <Icon name="arrow" />
          </Link>
        )}
        <Link href="/settings/printer" className="settings-card">
          <span className="stat-icon blue">
            <Icon name="printer" />
          </span>
          <div>
            <h2>{t("settings.cards.printer.title", "Printer")}</h2>
            <p>
              {t(
                "settings.cards.printer.description",
                "Bluetooth permission, device connection, image proof and font sizing.",
              )}
            </p>
          </div>
          <Icon name="arrow" />
        </Link>
        <Link href="/settings/theme" className="settings-card">
          <span className="stat-icon mint">
            <Icon name="palette" />
          </span>
          <div>
            <h2>{t("settings.cards.theme.title", "Theme")}</h2>
            <p>
              {t(
                "settings.cards.theme.description",
                "Visual theme appearance and interface styling preferences.",
              )}
            </p>
          </div>
          <Icon name="arrow" />
        </Link>
        <Link href="/settings/language" className="settings-card">
          <span className="stat-icon blue">
            <Icon name="globe" />
          </span>
          <div>
            <h2>{t("settings.cards.language.title", "Language setting")}</h2>
            <p>
              {t(
                "settings.cards.language.description",
                "Choose workspace language: English, Myanmar, or Thai.",
              )}
            </p>
          </div>
          <Icon name="arrow" />
        </Link>
        {!usingFullyOfflineNativeDatabase() && (
          <Link href="/settings/sync" className="settings-card">
            <span className="stat-icon blue">
              <Icon name="settings" />
            </span>
            <div>
              <h2>{t("settings.cards.sync.title", "Data sync")}</h2>
              <p>
                {t(
                  "settings.cards.sync.description",
                  "See changes waiting to be sent, fix problems, and sync now.",
                )}
              </p>
            </div>
            <Icon name="arrow" />
          </Link>
        )}
        {appUpdatesSupported() && (
          <Link href="/settings/app-update" className="settings-card">
            <span className="stat-icon mint">
              <Icon name="settings" />
            </span>
            <div>
              <h2>{t("settings.app_update.title")}</h2>
              <p>{t("settings.app_update.description")}</p>
            </div>
            <Icon name="arrow" />
          </Link>
        )}
        {isMerchant && (
          <Link href="/settings/application" className="settings-card">
            <span className="stat-icon amber">
              <Icon name="settings" />
            </span>
            <div>
              <h2>{t("settings.cards.application.title", "Application")}</h2>
              <p>
                {t(
                  "settings.cards.application.description",
                  "Startup behavior, confirmations and operational display preferences.",
                )}
              </p>
            </div>
            <Icon name="arrow" />
          </Link>
        )}
        {isMerchant && (
          <Link href="/settings/tax-notes" className="settings-card">
            <span className="stat-icon purple">
              <Icon name="receipt" />
            </span>
            <div>
              <h2>{t("settings.cards.tax_notes.title", "Tax & receipt notes")}</h2>
              <p>
                {t(
                  "settings.cards.tax_notes.description",
                  "Receipt wording, tax display and customer-facing notes.",
                )}
              </p>
            </div>
            <Icon name="arrow" />
          </Link>
        )}
        {isMerchant && (
          <Link href="/settings/repair-specs" className="settings-card">
            <span className="stat-icon mint">
              <Icon name="repair" />
            </span>
            <div>
              <h2>{t("settings.cards.repair_specs.title", "Repair specifications")}</h2>
              <p>
                {t(
                  "settings.cards.repair_specs.description",
                  "Fault presets and repair intake defaults.",
                )}
              </p>
            </div>
            <Icon name="arrow" />
          </Link>
        )}
      </div>
    </>
  );
}

export function OperationalSettingsPage({
  section,
}: {
  section: "application" | "tax-notes" | "staff" | "repair-specs";
}) {
  const labels = {
    application: ["Application settings", "Choose the defaults used by the counter application."],
    "tax-notes": [
      "Tax & receipt notes",
      "Set the notes and display preferences printed for customers.",
    ],
    staff: ["Staff settings", "Control the defaults that keep staff workflows consistent."],
    "repair-specs": ["Repair specifications", "Keep common faults ready for fast repair intake."],
  } as const;
  const [message, setMessage] = useState("");
  const { currentShop, shops, selectShop } = useShop();
  const { merchant, isMerchant, can } = useAuth();
  const offline = useOffline();
  const [values, setValues] = useState<Record<string, string>>({});

  const posMode = useMemo(
    () => formatPosModeName(merchant?.pos_complexity_level),
    [merchant?.pos_complexity_level],
  );

  const landingPageGroups = useMemo(
    () =>
      getLandingPageOptions({
        posComplexityLevel: merchant?.pos_complexity_level,
        isMerchant,
        can,
        moduleCodes: currentShop?.module_codes,
        aiAssistantEnabled: merchant?.ai_assistant_enabled,
      }),
    [
      merchant?.pos_complexity_level,
      merchant?.ai_assistant_enabled,
      isMerchant,
      can,
      currentShop?.module_codes,
    ],
  );

  const allLandingHrefs = useMemo(
    () => new Set(landingPageGroups.flatMap((g) => g.items.map((i) => i.value))),
    [landingPageGroups],
  );

  // A background sync replaces the shop object. Depending on the saved values, not the
  // object, keeps edits that are not saved yet.
  const shopId = currentShop?.id;
  const savedView = currentShop?.default_view || currentShop?.address?.default_view;
  const savedStatus = currentShop?.default_status ?? currentShop?.address?.default_status;
  const savedConfirmation = currentShop?.confirmation ?? currentShop?.address?.confirmation;
  const savedIncludeTax = Boolean(currentShop?.include_tax);
  const savedTaxRate = currentShop?.tax_rate;
  const savedTaxLabel = currentShop?.tax_label;
  const savedReceiptNote = currentShop?.receipt_note;

  useEffect(() => {
    if (!shopId) return;
    const timer = window.setTimeout(() => {
      if (section === "application") {
        const saved = savedView
          ? getCanonicalWorkspaceHref(savedView, merchant?.pos_complexity_level)
          : undefined;
        const home = isMerchant && can("tenant.read") ? "/reports" : "/pos";
        setValues({
          defaultView:
            saved &&
            (["/dashboard", "/merchant/dashboard", "/staff/dashboard"].includes(saved) ||
              (isAiWorkspacePath(saved) && !allLandingHrefs.has(saved)))
              ? home
              : merchant?.pos_complexity_level === "NANO"
                ? allLandingHrefs.has(saved || "")
                  ? saved!
                  : "/pos"
                : saved || home,
        });
      } else if (section === "staff") {
        setValues({
          defaultStatus: savedStatus ?? "DIAGNOSING",
          confirmation: savedConfirmation ?? "always",
        });
      } else if (section === "tax-notes") {
        setValues({
          includeTax: String(savedIncludeTax),
          // The server sends four decimals, such as "7.0000".
          taxRate: String(Number(savedTaxRate ?? 0)),
          taxLabel: savedTaxLabel ?? "Tax",
          receiptNote: savedReceiptNote ?? "",
        });
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [
    shopId,
    savedView,
    savedStatus,
    savedConfirmation,
    savedIncludeTax,
    savedTaxRate,
    savedTaxLabel,
    savedReceiptNote,
    section,
    merchant?.pos_complexity_level,
    allLandingHrefs,
    isMerchant,
    can,
  ]);

  if (section === "repair-specs") return <RepairFormSettingsPage />;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!currentShop) return;
    try {
      if (offline.status === "offline" && (!offline.scope || !offline.storageAvailable)) {
        throw new Error("Offline storage is required to save settings while disconnected.");
      }

      let updateAddress: Record<string, string> = { ...(currentShop.address ?? {}) };
      let includeTax = currentShop.include_tax ?? false;
      let taxRate = currentShop.tax_rate ?? "0";
      let taxLabel = currentShop.tax_label ?? "Tax";
      let receiptNote = currentShop.receipt_note ?? "";
      let successMsg = "Settings saved for this shop.";

      if (section === "application") {
        updateAddress = {
          ...updateAddress,
          default_view: values.defaultView || "/reports",
        };
        successMsg = "Application settings saved and recorded in the database for this shop.";
      } else if (section === "staff") {
        updateAddress = {
          ...updateAddress,
          default_status: values.defaultStatus || "DIAGNOSING",
          confirmation: values.confirmation || "always",
        };
        successMsg = "Staff settings saved and recorded in the database for this shop.";
      } else if (section === "tax-notes") {
        includeTax = values.includeTax === "true";
        taxRate = values.taxRate ?? currentShop.tax_rate ?? "0";
        taxLabel = values.taxLabel ?? currentShop.tax_label ?? "Tax";
        receiptNote = values.receiptNote ?? currentShop.receipt_note ?? "";
        successMsg = "Tax settings saved and recorded in the database for this shop.";
      }

      const update = {
        name: currentShop.name,
        code: currentShop.code,
        timezone: currentShop.timezone,
        address: updateAddress,
        is_active: currentShop.is_active,
        include_tax: includeTax,
        tax_rate: taxRate,
        tax_label: taxLabel,
        receipt_note: receiptNote,
        footer_note: currentShop.footer_note ?? "",
      };

      if (offline.scope && offline.storageAvailable) {
        await queueShopSettingsUpdate(offline.scope, currentShop, update);
        if (navigator.onLine) await offline.syncNow();
        setMessage(
          navigator.onLine
            ? successMsg
            : "Saved on this device. The change will sync to the database once reconnected.",
        );
      } else {
        await patch(`/shops/${currentShop.id}`, {
          ...update,
          module_codes: currentShop.module_codes,
        });
        setMessage(successMsg);
      }

      // Keep localStorage in sync as local cache
      if (typeof window !== "undefined") {
        localStorage.setItem(`bc.settings.${section}`, JSON.stringify(values));
        localStorage.setItem(`bc.settings.${section}.${currentShop.id}`, JSON.stringify(values));
      }
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : "Settings could not be saved.");
    }
  }

  if (section === "tax-notes") {
    return (
      <>
        <PageHeader
          eyebrow="Settings"
          title="Tax & receipt notes"
          description="Tax is configured per shop and is hidden from totals and documents when disabled."
        />
        <Form className="card settings-stack" onSubmit={save}>
          <Field label="Shop">
            <select
              value={currentShop?.id ?? ""}
              onChange={(event) => selectShop(event.target.value)}
            >
              {shops.map((shop) => (
                <option key={shop.id} value={shop.id}>
                  {shop.name}
                </option>
              ))}
            </select>
          </Field>
          <label className="check-field">
            <input
              type="checkbox"
              checked={values.includeTax === "true"}
              onChange={(event) =>
                setValues({
                  ...values,
                  includeTax: String(event.target.checked),
                })
              }
            />
            <span>
              <strong>Include tax</strong>
              <small>Show and calculate tax for this shop.</small>
            </span>
          </label>
          <Field label="Tax rate (%)">
            <input
              type="number"
              min="0"
              max="100"
              step="0.01"
              value={values.taxRate ?? "0"}
              onChange={(event) => setValues({ ...values, taxRate: event.target.value })}
            />
          </Field>
          <Field label="Tax label">
            <input
              value={values.taxLabel ?? "Tax"}
              onChange={(event) => setValues({ ...values, taxLabel: event.target.value })}
            />
          </Field>
          <Field label="Receipt footer note">
            <input
              value={values.receiptNote ?? ""}
              onChange={(event) => setValues({ ...values, receiptNote: event.target.value })}
            />
          </Field>
          <Button type="submit">Save settings</Button>
          {message && <div className="notice">{message}</div>}
        </Form>
      </>
    );
  }

  if (section === "application") {
    return (
      <>
        <PageHeader
          eyebrow="Settings"
          title={labels[section][0]}
          description={labels[section][1]}
        />
        <Form className="card settings-stack" onSubmit={save}>
          <Field label="Shop">
            <select
              value={currentShop?.id ?? ""}
              onChange={(event) => selectShop(event.target.value)}
            >
              {shops.map((shop) => (
                <option key={shop.id} value={shop.id}>
                  {shop.name}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Default landing page"
            hint={`Available options adapt to ${posMode.name} (${posMode.code}) and match your sidebar navigation.`}
          >
            <select
              value={values.defaultView ?? "/reports"}
              onChange={(event) => setValues({ ...values, defaultView: event.target.value })}
            >
              {landingPageGroups.map((group) => (
                <optgroup key={group.label} label={group.label}>
                  {group.items.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </optgroup>
              ))}
              {values.defaultView && !allLandingHrefs.has(values.defaultView) && (
                <option value={values.defaultView}>{values.defaultView} (Custom)</option>
              )}
            </select>
          </Field>
          <Button type="submit">Save settings</Button>
          {message && <div className="notice">{message}</div>}
        </Form>
      </>
    );
  }

  return (
    <>
      <PageHeader eyebrow="Settings" title={labels[section][0]} description={labels[section][1]} />
      <Form className="card settings-stack" onSubmit={save}>
        <Field label="Shop">
          <select
            value={currentShop?.id ?? ""}
            onChange={(event) => selectShop(event.target.value)}
          >
            {shops.map((shop) => (
              <option key={shop.id} value={shop.id}>
                {shop.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Default ticket status">
          <select
            value={values.defaultStatus ?? "DIAGNOSING"}
            onChange={(event) => setValues({ ...values, defaultStatus: event.target.value })}
          >
            <option value="DIAGNOSING">Diagnosing — Initial intake inspection</option>
            <option value="RECEIVED">Received — Awaiting queue</option>
            <option value="IN_PROGRESS">In progress — Active repair</option>
          </select>
        </Field>
        <Field label="Confirmation behavior">
          <select
            value={values.confirmation ?? "always"}
            onChange={(event) => setValues({ ...values, confirmation: event.target.value })}
          >
            <option value="always">Always require confirmation for key workflow actions</option>
            <option value="critical_only">
              Require confirmation only for cancellations & deletes
            </option>
            <option value="never">Fast counter flow — minimal confirmation prompts</option>
          </select>
        </Field>
        <Button type="submit">Save settings</Button>
        {message && <div className="notice">{message}</div>}
      </Form>
    </>
  );
}

const formFieldRecords = {
  entityType: "FORM_FIELD" as const,
  collection: "/services/forms/definitions",
  lists: (path: string) => path.startsWith("/services/forms/definitions?"),
};

function RepairFormSettingsPage() {
  const offline = useOffline();
  const { currentShop, shops, selectShop } = useShop();
  const definitions = useResource<CustomFieldDefinition>(
    "/services/forms/definitions?page_index=0&page_size=200&filter=service_type:REPAIR",
  );
  const [message, setMessage] = useState("");
  const [fieldMessage, setFieldMessage] = useState("");
  const [showDeviceType, setShowDeviceType] = useState(false);
  const [showDeviceBrand, setShowDeviceBrand] = useState(false);
  const [showRepairTicketId, setShowRepairTicketId] = useState(false);
  const [showFullCustomerLabels, setShowFullCustomerLabels] = useState(false);
  const [showModelLabel, setShowModelLabel] = useState(true);
  const [waitingTimeFormat, setWaitingTimeFormat] = useState<"DAYS" | "DATE_RANGE">("DAYS");
  const shopId = currentShop?.id;
  const savedDeviceType = currentShop?.show_device_type_in_repair_invoice === true;
  const savedDeviceBrand = currentShop?.show_device_brand_in_repair_invoice === true;
  const savedTicketId = currentShop?.show_repair_ticket_id === true;
  const savedFullLabels = currentShop?.show_full_customer_labels === true;
  const savedModelLabel = currentShop?.show_model_label !== false;
  const savedWaitingFormat =
    currentShop?.waiting_time_format === "DATE_RANGE" ? "DATE_RANGE" : "DAYS";
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setShowDeviceType(savedDeviceType);
      setShowDeviceBrand(savedDeviceBrand);
      setShowRepairTicketId(savedTicketId);
      setShowFullCustomerLabels(savedFullLabels);
      setShowModelLabel(savedModelLabel);
      setWaitingTimeFormat(savedWaitingFormat);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [
    shopId,
    savedDeviceType,
    savedDeviceBrand,
    savedTicketId,
    savedFullLabels,
    savedModelLabel,
    savedWaitingFormat,
  ]);
  async function saveInvoiceDisplaySetting(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!currentShop) return;
    try {
      if (
        offline.status === "offline" &&
        !usingFullyOfflineNativeDatabase() &&
        (!offline.scope || !offline.storageAvailable)
      ) {
        throw new Error("Offline storage is required to save this repair invoice setting.");
      }
      const update = {
        name: currentShop.name,
        code: currentShop.code,
        timezone: currentShop.timezone,
        address: {
          ...(currentShop.address ?? {}),
          show_device_type_in_repair_invoice: String(showDeviceType),
          show_device_brand_in_repair_invoice: String(showDeviceBrand),
          show_repair_ticket_id: String(showRepairTicketId),
          show_full_customer_labels: String(showFullCustomerLabels),
          show_model_label: String(showModelLabel),
          waiting_time_format: waitingTimeFormat,
        },
        footer_note: currentShop.footer_note ?? "",
        is_active: currentShop.is_active,
        include_tax: currentShop.include_tax ?? false,
        tax_rate: currentShop.tax_rate ?? "0",
        tax_label: currentShop.tax_label ?? "Tax",
        receipt_note: currentShop.receipt_note ?? "",
      };
      if (offline.scope && offline.storageAvailable) {
        await queueShopSettingsUpdate(offline.scope, currentShop, update);
        if (navigator.onLine) await offline.syncNow();
        setMessage(
          navigator.onLine
            ? "Repair invoice display setting saved and synchronized for this shop."
            : "Repair invoice display setting saved locally; synchronization is pending.",
        );
      } else {
        await patch(`/shops/${currentShop.id}`, {
          ...update,
          module_codes: currentShop.module_codes,
        });
        setMessage("Repair invoice display setting saved for this shop.");
      }
    } catch (reason) {
      setMessage(
        reason instanceof Error
          ? reason.message
          : "Repair invoice display setting could not be saved.",
      );
    }
  }
  async function createDefinition(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const scope = String(form.get("field_scope"));
    const options = String(form.get("options") || "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean)
      .map((value) => ({ value, label: value }));
    const code = String(form.get("field_code")).trim().toLowerCase();
    const entity = scope === "TICKET" ? "REPAIR_TICKET" : "REPAIR_WORK_ITEM";
    if (
      definitions.data.some(
        (item) => item.entity_type === entity && item.field_code.toLowerCase() === code,
      )
    ) {
      setFieldMessage("A field with this code already exists.");
      return;
    }
    try {
      await saveRecord(offline.scope, {
        ...formFieldRecords,
        method: "POST",
        body: {
          entity_type: scope === "TICKET" ? "REPAIR_TICKET" : "REPAIR_WORK_ITEM",
          module_code: "REPAIR",
          service_type: "REPAIR",
          field_scope: scope,
          field_code: String(form.get("field_code")).trim(),
          label: String(form.get("label")).trim(),
          value_type: String(form.get("value_type")),
          is_required: form.get("required") === "on",
          printable: form.get("printable") === "on",
          section: String(form.get("section") || "").trim() || undefined,
          display_order: Number(form.get("display_order") || 0),
          options,
          validation_rules: {},
          visibility_rules: {},
          is_active: true,
        },
      });
      formElement.reset();
      setFieldMessage("Form field created. New tickets will use the updated form version.");
      await definitions.reload();
    } catch (reason) {
      setFieldMessage(
        reason instanceof Error ? reason.message : "Form field could not be created.",
      );
    }
  }
  async function deactivate(id: string) {
    try {
      await saveRecord(offline.scope, { ...formFieldRecords, method: "DELETE", id });
      setFieldMessage("Field deactivated. Existing ticket values remain unchanged.");
      await definitions.reload();
    } catch (reason) {
      setFieldMessage(reason instanceof Error ? reason.message : "Field could not be deactivated.");
    }
  }
  return (
    <>
      <PageHeader
        eyebrow="Settings"
        title="Repair form specifications"
        description="Configure versioned ticket and device fields rendered during repair intake and on printable invoices."
      />
      <div
        className="button-group"
        style={{
          marginBottom: "var(--space-section)",
          display: "flex",
          flexWrap: "wrap",
          gap: "0.5rem",
        }}
      >
        <Link href="/repairs/issue-presets" className="button button-secondary">
          Manage Issue Presets
        </Link>
        <Link href="/repairs/condition-presets" className="button button-secondary">
          Manage Condition Presets
        </Link>
      </div>
      <Form className="card settings-stack" onSubmit={saveInvoiceDisplaySetting}>
        <div className="card-head">
          <div>
            <h2>Repair invoice display</h2>
            <p>
              Choose which device details and ticket identifiers customers see in previews and
              printed invoices.
            </p>
          </div>
        </div>
        <Field label="Shop">
          <select
            value={currentShop?.id ?? ""}
            onChange={(event) => selectShop(event.target.value)}
          >
            {shops.map((shop) => (
              <option key={shop.id} value={shop.id}>
                {shop.name}
              </option>
            ))}
          </select>
        </Field>
        <label className="check-field switch-field">
          <input
            type="checkbox"
            role="switch"
            checked={showRepairTicketId}
            onChange={(event) => setShowRepairTicketId(event.target.checked)}
          />
          <span>
            <strong>Show repair ticket ID</strong>
            <small>
              Shows the repair ticket ID on repair invoice previews and prints. Off by default.
            </small>
          </span>
        </label>
        <label className="check-field switch-field">
          <input
            type="checkbox"
            role="switch"
            checked={showFullCustomerLabels}
            onChange={(event) => setShowFullCustomerLabels(event.target.checked)}
          />
          <span>
            <strong>Show full customer labels</strong>
            <small>
              When off (default), customer info is short (&ldquo;Name&rdquo; and
              &ldquo;Phone&rdquo;). When on, shows &ldquo;Customer Name&rdquo; and &ldquo;Customer
              Phone&rdquo;.
            </small>
          </span>
        </label>
        <Field label="Waiting time period display">
          <select
            value={waitingTimeFormat}
            onChange={(event) => setWaitingTimeFormat(event.target.value as "DAYS" | "DATE_RANGE")}
          >
            <option value="DAYS">Number of days - days (e.g. 3 - days)</option>
            <option value="DATE_RANGE">
              Start date - end date (e.g. Aug 26, 2026 – Aug 29, 2026)
            </option>
          </select>
        </Field>
        <label className="check-field switch-field">
          <input
            type="checkbox"
            role="switch"
            checked={showDeviceType}
            onChange={(event) => setShowDeviceType(event.target.checked)}
          />
          <span>
            <strong>Show device type</strong>
            <small>
              Shows values such as phone or laptop on repair invoice previews and prints. Off by
              default.
            </small>
          </span>
        </label>
        <label className="check-field switch-field">
          <input
            type="checkbox"
            role="switch"
            checked={showDeviceBrand}
            onChange={(event) => setShowDeviceBrand(event.target.checked)}
          />
          <span>
            <strong>Show brand</strong>
            <small>
              Shows the device brand on repair invoice previews and prints. Off by default.
            </small>
          </span>
        </label>
        <label className="check-field switch-field">
          <input
            type="checkbox"
            role="switch"
            checked={showModelLabel}
            onChange={(event) => setShowModelLabel(event.target.checked)}
          />
          <span>
            <strong>Show &ldquo;Model&rdquo; label</strong>
            <small>
              Shows the &ldquo;Model&rdquo; label in the same row with the model name. On by
              default.
            </small>
          </span>
        </label>
        <Button
          type="submit"
          disabled={
            offline.status === "offline" &&
            !usingFullyOfflineNativeDatabase() &&
            !offline.storageAvailable
          }
        >
          Save invoice display
        </Button>
        {message && <div className="notice">{message}</div>}
      </Form>
      <Form className="card settings-stack" onSubmit={createDefinition}>
        <div className="form-grid">
          <Field label="Scope">
            <select name="field_scope" defaultValue="WORK_ITEM">
              <option value="TICKET">Shared ticket</option>
              <option value="WORK_ITEM">Each device</option>
            </select>
          </Field>
          <Field label="Field type">
            <select name="value_type" defaultValue="TEXT">
              <option>TEXT</option>
              <option>NUMBER</option>
              <option>BOOLEAN</option>
              <option>DATE</option>
              <option>SELECT</option>
              <option>JSON</option>
            </select>
          </Field>
          <Field label="Field code">
            <input
              name="field_code"
              pattern="[A-Za-z0-9_\-]+"
              required
              placeholder="battery_health"
            />
          </Field>
          <Field label="Customer-facing label">
            <input name="label" required placeholder="Battery health" />
          </Field>
          <Field label="Section">
            <input name="section" placeholder="Device condition" />
          </Field>
          <Field label="Display order">
            <input name="display_order" type="number" defaultValue="0" />
          </Field>
          <div className="wide">
            <Field label="Select options (comma separated)">
              <input name="options" placeholder="Good, Fair, Replace" />
            </Field>
          </div>
          <label className="check-field">
            <input name="required" type="checkbox" />
            <span>
              <strong>Required</strong>
              <small>Backend validation blocks incomplete intake.</small>
            </span>
          </label>
          <label className="check-field">
            <input name="printable" type="checkbox" />
            <span>
              <strong>Print on invoice</strong>
              <small>Expose this value in canonical receipt projections.</small>
            </span>
          </label>
        </div>
        <Button type="submit">Add form field</Button>
        {fieldMessage && <div className="notice">{fieldMessage}</div>}
      </Form>
      <section className="card settings-stack">
        <div className="card-head">
          <div>
            <h2>Active repair fields</h2>
            <p>Definitions are versioned; deactivation never rewrites historical values.</p>
          </div>
        </div>
        {definitions.loading ? (
          <Loading />
        ) : definitions.data.length === 0 ? (
          <EmptyState
            icon="repair"
            title="No custom fields"
            message="Repair intake currently uses only the canonical device and issue fields."
          />
        ) : (
          <div className="variant-list">
            {definitions.data
              .filter((item) => item.is_active)
              .map((item) => (
                <div key={item.id}>
                  <div>
                    <strong>{item.label}</strong>
                    <small>
                      {item.field_scope.replace("_", " ")} · {item.value_type} · version{" "}
                      {item.form_version}
                      {item.printable ? " · printable" : ""}
                    </small>
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => void deactivate(item.id)}
                  >
                    Deactivate
                  </Button>
                </div>
              ))}
          </div>
        )}
      </section>
    </>
  );
}

export function MerchantSettingsPage() {
  const { merchant: authenticatedMerchant } = useAuth();
  const offline = useOffline();
  const shopsPath = "/shops?page_index=0&page_size=100";
  const shops = useResource<Shop>(shopsPath);
  const [merchantOverride, setMerchantOverride] = useState<Merchant | null>(null);
  const merchant =
    merchantOverride?.id === authenticatedMerchant?.id ? merchantOverride : authenticatedMerchant;
  const loading = !merchant;
  const [message, setMessage] = useState("");
  // Which shop's card the last shop result belongs to.
  const [shopNotice, setShopNotice] = useState<{ id: string; text: string } | null>(null);
  async function saveMerchant(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    try {
      const body = {
        name: String(values.get("name")),
        legal_name: String(values.get("legal_name") || "") || undefined,
        country_code: String(values.get("country_code") || "") || undefined,
      };
      if (offline.status === "offline" && (!offline.scope || !offline.storageAvailable)) {
        throw new Error(
          "Offline storage is required to save merchant settings while disconnected.",
        );
      }
      if (offline.scope && offline.storageAvailable && merchant) {
        const updated = { ...merchant, ...body };
        await queueMerchantUpdate(offline.scope, merchant, body);
        setMerchantOverride(updated);
        if (navigator.onLine) await offline.syncNow();
      } else {
        const updated = await patch<Merchant>("/merchant", body);
        setMerchantOverride(updated);
      }
      setMessage("Merchant details saved.");
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : "Merchant details could not be saved.");
    }
  }
  async function saveShop(event: FormEvent<HTMLFormElement>, shop: Shop) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    try {
      const logoAction = imageAction(values, "shop_logo");
      const currentLogoUrl = shop.logo_url || shop.address?.logo_url;
      const logo = (
        await prepareImageSubmissions(values, "shop_logo", {
          deferUploads: offline.status === "offline" || !navigator.onLine,
        })
      )[0];
      const offlineLogoUpload = logo && "offline_upload" in logo ? logo.offline_upload : undefined;
      const logoUrl =
        logoAction === "REMOVE"
          ? ""
          : offlineLogoUpload
            ? imageUploadMarker(offlineLogoUpload.id)
            : (logo?.image_url ?? currentLogoUrl ?? "");
      const logoSourceType =
        logoAction === "REMOVE"
          ? ""
          : (logo?.source_type ?? shop.logo_source_type ?? shop.address?.logo_source_type ?? "");
      const body = {
        name: String(values.get("name")),
        code: String(values.get("code")),
        timezone: String(values.get("timezone")),
        is_active: values.get("active") === "on",
        address: {
          ...(shop.address ?? {}),
          line1: String(values.get("address") || ""),
          city: String(values.get("city") || ""),
          logo_url: logoUrl,
          logo_source_type: logoSourceType,
          contact_info: String(values.get("contact_info") || ""),
        },
        footer_note: shop.footer_note ?? "",
        include_tax: shop.include_tax ?? false,
        tax_rate: shop.tax_rate ?? "0",
        tax_label: shop.tax_label ?? "Tax",
        receipt_note: shop.receipt_note ?? "",
      };
      if (offline.status === "offline" && (!offline.scope || !offline.storageAvailable)) {
        throw new Error("Offline storage is required to save shop settings while disconnected.");
      }
      let queued = false;
      if (offline.scope && offline.storageAvailable) {
        await queueShopSettingsUpdate(offline.scope, shop, body, {
          offlineImageUploads: offlineLogoUpload ? [offlineLogoUpload] : [],
          localLogoUrl: offlineLogoUpload
            ? `data:${offlineLogoUpload.content_type};base64,${offlineLogoUpload.data_base64}`
            : undefined,
        });
        queued = true;
      } else await patch(`/shops/${shop.id}`, body);
      const localLogoUrl = offlineLogoUpload
        ? `data:${offlineLogoUpload.content_type};base64,${offlineLogoUpload.data_base64}`
        : undefined;
      const optimisticAddress: Record<string, string> = { ...(shop.address ?? {}) };
      for (const [key, value] of Object.entries(body.address)) {
        if (typeof value === "string") optimisticAddress[key] = value;
      }
      if (localLogoUrl) optimisticAddress.logo_url = localLogoUrl;
      const optimisticShop: Shop = {
        ...shop,
        name: body.name,
        code: body.code,
        timezone: body.timezone,
        is_active: body.is_active,
        address: optimisticAddress,
        logo_url: localLogoUrl ?? (typeof logoUrl === "string" ? logoUrl : (currentLogoUrl ?? "")),
        logo_source_type: logoSourceType,
        contact_info: body.address.contact_info,
        footer_note: body.footer_note,
        include_tax: body.include_tax,
        tax_rate: body.tax_rate,
        tax_label: body.tax_label,
        receipt_note: body.receipt_note,
      };
      const nextShops = shops.data.map((item) => (item.id === shop.id ? optimisticShop : item));
      shops.updateLocal(() => nextShops);
      if (queued && !navigator.onLine && offline.scope && offline.storageAvailable) {
        await putCachedResource(offline.scope, shopsPath, nextShops, shops.meta);
      }
      setShopNotice({ id: shop.id, text: `${String(values.get("name"))} saved.` });
      if (navigator.onLine) {
        if (queued) await offline.syncNow();
        await shops.reload();
      }
    } catch (reason) {
      setShopNotice({
        id: shop.id,
        text: reason instanceof Error ? reason.message : "Shop details could not be saved.",
      });
    }
  }
  return (
    <>
      <PageHeader
        eyebrow="Settings"
        title="Merchant & shops"
        description="Keep the tenant details shown to staff and printed on customer documents accurate."
      />
      <section className="settings-stack">
        {loading ? (
          <Loading />
        ) : (
          merchant && (
            <Form className="card" onSubmit={saveMerchant}>
              <div className="card-head">
                <div>
                  <h2>Merchant profile</h2>
                  <p>Canonical tenant identity and regional defaults</p>
                </div>
                <Badge tone={merchant.is_active ? "success" : "danger"}>
                  {merchant.is_active ? "Active" : "Inactive"}
                </Badge>
              </div>
              <div className="form-grid">
                <Field label="Trading name">
                  <input name="name" defaultValue={merchant.name} required />
                </Field>
                <Field label="Legal name">
                  <input name="legal_name" defaultValue={merchant.legal_name} />
                </Field>
                <Field label="Country code">
                  <input name="country_code" defaultValue={merchant.country_code} maxLength={2} />
                </Field>
                <Field label="Currency">
                  <input value={currencyLabel(merchant.default_currency_code)} disabled />
                </Field>
                <Field label="Merchant slug">
                  <input value={merchant.slug} disabled />
                </Field>
              </div>
              <div className="modal-actions">
                <Button
                  type="submit"
                  disabled={offline.status === "offline" && !offline.storageAvailable}
                >
                  Save merchant
                </Button>
              </div>
              {message && <div className="notice">{message}</div>}
            </Form>
          )
        )}
        {shops.loading ? (
          <Loading />
        ) : shops.error ? (
          <EmptyState icon="store" title="Shops could not load" message={shops.error} />
        ) : (
          shops.data.map((shop) => (
            <Form className="card" key={shop.id} onSubmit={(event) => saveShop(event, shop)}>
              <div className="card-head">
                <div>
                  <h2>{shop.name}</h2>
                  <p>Shop identity, address and operating timezone</p>
                </div>
                <Badge tone={shop.is_active ? "success" : "neutral"}>
                  {shop.is_active ? "Active" : "Inactive"}
                </Badge>
              </div>
              <div className="form-grid">
                <Field label="Shop name">
                  <input name="name" defaultValue={shop.name} required />
                </Field>
                <Field label="Shop code">
                  <input
                    name="code"
                    defaultValue={shop.code}
                    required
                    data-taken={takenValues(shops.data, (item) => item.code, shop.id)}
                  />
                </Field>
                <Field label="Address">
                  <input name="address" defaultValue={shop.address?.line1} />
                </Field>
                <Field label="City">
                  <input name="city" defaultValue={shop.address?.city} />
                </Field>
                <Field label="Shop contact info">
                  <input
                    name="contact_info"
                    defaultValue={shop.contact_info ?? shop.address?.contact_info}
                    placeholder="Phone, email or website"
                  />
                </Field>
                <ImageSourceField
                  key={`${shop.id}:${shop.logo_url || shop.address?.logo_url || ""}`}
                  name="shop_logo"
                  label="Shop logo"
                  currentUrl={shop.logo_url || shop.address?.logo_url}
                  emptyMessage="No saved logo for this shop yet."
                  disabled={offline.status === "offline" && !offline.storageAvailable}
                />
                <div className="wide">
                  <Field label="Timezone">
                    <input name="timezone" defaultValue={shop.timezone} required />
                  </Field>
                </div>
                <label className="check-field wide">
                  <input type="checkbox" name="active" defaultChecked={shop.is_active} />
                  <span>
                    <strong>Shop active</strong>
                    <small>Available for staff assignment and operations</small>
                  </span>
                </label>
              </div>
              <div className="modal-actions">
                <Button
                  type="submit"
                  disabled={offline.status === "offline" && !offline.storageAvailable}
                >
                  Save shop
                </Button>
              </div>
              {shopNotice?.id === shop.id && <div className="notice">{shopNotice.text}</div>}
            </Form>
          ))
        )}
      </section>
    </>
  );
}

export function PrinterSettingsPage() {
  const { currentShop, shops, selectShop } = useShop();
  const { merchant, isMerchant, can } = useAuth();
  const offline = useOffline();
  const [available, setAvailable] = useState<boolean | null>(null);
  // The connection outlives this page, so show the connected printer again on return.
  const [devices, setDevices] = useState<PrinterDevice[]>(() => {
    const active = getActivePrinter();
    return active ? [active] : [];
  });
  const [connected, setConnected] = useState(() => getActivePrinter()?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [nativeBridge, setNativeBridge] = useState(false);
  const [deviceMessage, setDeviceMessage] = useState("");
  const [message, setMessage] = useState("");
  const [showLogo, setShowLogo] = useState(true);
  const [showDeviceCompletionStatus, setShowDeviceCompletionStatus] = useState(false);
  const [footerNote, setFooterNote] = useState(() =>
    typeof window === "undefined" ? "" : (localStorage.getItem("bc.printer.footerNote") ?? ""),
  );
  const [paperWidthMm, setPaperWidthMm] = useState(storedPrinterPaperWidthMm);
  const [fontSizePx, setFontSizePx] = useState(storedPrinterFontSizePx);
  const [printMode, setPrintMode] = useState<PrintMode>("standard");
  const [printType, setPrintType] = useState<PrintType>("image");
  const canEditShop = isMerchant || can("membership.manage");
  const shopId = currentShop?.id;
  const savedFooterNote = currentShop?.footer_note ?? currentShop?.address?.footer_note ?? "";
  const savedShowLogo = currentShop?.show_logo_in_printed_invoice !== false;
  const savedShowStatus = currentShop?.show_device_completion_status === true;
  const savedPaperWidth = currentShop?.address?.printer_paper_width_mm;
  const savedFontSize = currentShop?.address?.printer_font_size_px;
  useEffect(() => {
    if (!shopId) return;
    const timer = window.setTimeout(() => {
      setFooterNote(savedFooterNote);
      setShowLogo(savedShowLogo);
      setShowDeviceCompletionStatus(savedShowStatus);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [shopId, savedFooterNote, savedShowLogo, savedShowStatus]);
  useEffect(() => {
    if (!shopId) return;
    const address: Record<string, string> = {};
    if (savedPaperWidth) address.printer_paper_width_mm = savedPaperWidth;
    if (savedFontSize) address.printer_font_size_px = savedFontSize;
    const timer = window.setTimeout(() => {
      setPaperWidthMm(storedPrinterPaperWidthMm({ id: shopId, address }));
      setFontSizePx(storedPrinterFontSizePx({ id: shopId, address }));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [shopId, savedPaperWidth, savedFontSize]);
  async function checkBluetooth(notify = true) {
    const next = await bluetoothAvailable().catch(() => false);
    setAvailable(next);
    if (notify)
      setDeviceMessage(
        next
          ? "Bluetooth is available. Scanning will request device permission."
          : "Bluetooth is unavailable. Use Chrome or Edge over HTTPS and enable Bluetooth.",
      );
  }
  useEffect(() => {
    const refresh = () => {
      setNativeBridge(usingNativePrinterBridge());
      setPrintMode(storedPrintMode());
      setPrintType(storedPrintType());
      bluetoothAvailable()
        .then(setAvailable)
        .catch(() => setAvailable(false));
    };
    refresh();
    window.addEventListener("business-central-native-printer-ready", refresh);
    return () => window.removeEventListener("business-central-native-printer-ready", refresh);
  }, []);
  async function scan() {
    setBusy(true);
    setDeviceMessage("");
    try {
      const device = await scanPrinter();
      setDevices((current) =>
        current.some((item) => item.id === device.id) ? current : [...current, device],
      );
    } catch (reason) {
      setDeviceMessage(reason instanceof Error ? reason.message : "No printer selected.");
    } finally {
      setBusy(false);
    }
  }
  async function connect(device: PrinterDevice) {
    setBusy(true);
    try {
      await connectPrinter(device);
      setConnected(device.id);
      localStorage.setItem("bc.printer.name", device.name);
      setDeviceMessage(`${device.name} is connected and ready.`);
    } catch (reason) {
      setDeviceMessage(reason instanceof Error ? reason.message : "Connection failed.");
    } finally {
      setBusy(false);
    }
  }
  async function printTest() {
    const printer = getActivePrinter();
    if (!printer) {
      setMessage("Connect a printer before printing a test receipt.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      await printInvoice(printer, repairPreview, fontSizePx, paperWidthMm, printMode, printType);
      setMessage("Test receipt sent to the printer.");
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : "Printing failed.");
    } finally {
      setBusy(false);
    }
  }
  function changePrintMode(value: PrintMode) {
    setPrintMode(value);
    storePrintMode(value);
  }
  function changePrintType(value: PrintType) {
    setPrintType(value);
    storePrintType(value);
  }
  function changePaperWidth(value: number) {
    setPaperWidthMm(value);
    storePrinterPaperWidthMm(value, currentShop?.id);
  }
  function changeFontSize(value: number) {
    setFontSizePx(value);
    storePrinterFontSizePx(value, currentShop?.id);
  }
  async function savePrinterSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!currentShop) return;
    localStorage.setItem(`bc.printer.footerNote.${currentShop.id}`, footerNote);
    storePrinterPaperWidthMm(paperWidthMm, currentShop.id);
    storePrinterFontSizePx(fontSizePx, currentShop.id);
    try {
      if (offline.status === "offline" && (!offline.scope || !offline.storageAvailable)) {
        throw new Error("Offline storage is required to save the footer note while disconnected.");
      }
      if (offline.scope && offline.storageAvailable) {
        await queueShopSettingsUpdate(offline.scope, currentShop, {
          name: currentShop.name,
          code: currentShop.code,
          timezone: currentShop.timezone,
          address: {
            ...(currentShop.address ?? {}),
            show_logo_in_printed_invoice: String(showLogo),
            show_device_completion_status: String(showDeviceCompletionStatus),
            printer_paper_width_mm: String(paperWidthMm),
            printer_font_size_px: String(fontSizePx),
          },
          footer_note: footerNote,
          is_active: currentShop.is_active,
          include_tax: currentShop.include_tax ?? false,
          tax_rate: currentShop.tax_rate ?? "0",
          tax_label: currentShop.tax_label ?? "Tax",
          receipt_note: currentShop.receipt_note ?? "",
        });
        if (navigator.onLine) await offline.syncNow();
        setMessage(
          navigator.onLine
            ? "Printer settings saved and synchronized for this shop."
            : "Printer settings saved locally; synchronization is pending.",
        );
      } else {
        await patch(`/shops/${currentShop.id}`, {
          name: currentShop.name,
          code: currentShop.code,
          timezone: currentShop.timezone,
          address: {
            ...(currentShop.address ?? {}),
            show_logo_in_printed_invoice: String(showLogo),
            show_device_completion_status: String(showDeviceCompletionStatus),
            printer_paper_width_mm: String(paperWidthMm),
            printer_font_size_px: String(fontSizePx),
          },
          footer_note: footerNote,
          is_active: currentShop.is_active,
          module_codes: currentShop.module_codes,
        });
        setMessage("Printer settings saved for this shop.");
      }
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : "Printer settings could not be saved.");
    }
  }
  const sharedPreview = {
    currencyCode: merchant?.default_currency_code ?? "USD",
    shopName: currentShop?.name,
    shopTimezone: currentShop?.timezone,
    logoUrl: currentShop?.logo_url,
    showLogo,
    showDeviceCompletionStatus,
    showDeviceType: currentShop?.show_device_type_in_repair_invoice === true,
    showDeviceBrand: currentShop?.show_device_brand_in_repair_invoice === true,
    shopAddress: formatShopAddress(currentShop?.address),
    shopContact: currentShop?.contact_info,
    footerNote: footerNote,
    receiptNote: currentShop?.receipt_note,
    taxLabel: currentShop?.tax_label,
    createdAt: new Date().toISOString(),
    status: "Paid" as const,
  };
  const posPreview: Invoice = {
    ...sharedPreview,
    id: "pos-preview",
    number: "POS-PREVIEW",
    customer: null,
    subtotal: 24,
    discount: 0,
    tax: currentShop?.include_tax ? (24 * Number(currentShop.tax_rate || 0)) / 100 : 0,
    total: 24 + (currentShop?.include_tax ? (24 * Number(currentShop.tax_rate || 0)) / 100 : 0),
    items: [{ name: "Example product", quantity: 1, price: 24 }],
  };
  const repairPreview: Invoice = {
    ...sharedPreview,
    id: "repair-preview",
    number: "REPAIR-PREVIEW",
    customer: null,
    kind: "repair",
    paymentStatus: "Deposit",
    modelNumber: [
      ...(currentShop?.show_device_type_in_repair_invoice === true ? ["PHONE"] : []),
      ...(currentShop?.show_device_brand_in_repair_invoice === true ? ["Example"] : []),
      "Example model",
    ].join(" · "),
    errorDescription: "Screen replacement",
    imeiNumber: "356789012345678",
    subtotal: 145,
    discount: 0,
    tax: currentShop?.include_tax ? (145 * Number(currentShop.tax_rate || 0)) / 100 : 0,
    total: 145 + (currentShop?.include_tax ? (145 * Number(currentShop.tax_rate || 0)) / 100 : 0),
    note: "Device: Phone · Issue: screen replacement",
    items: [
      { name: "Screen replacement service", quantity: 1, price: 100 },
      { name: "Replacement screen", quantity: 1, price: 45 },
    ],
  };
  return (
    <>
      <PageHeader
        eyebrow="Settings"
        title="Printer"
        description="Connect a Bluetooth ESC/POS printer and tune the image-based receipt output."
      />
      <div className="printer-layout">
        <section className="card">
          <div className="permission-row">
            <span className={`permission-icon ${available ? "good" : "bad"}`}>
              <Icon name={available ? "check" : "close"} />
            </span>
            <div>
              <h2>Bluetooth access</h2>
              <p>
                {available === null
                  ? "Checking this browser…"
                  : available
                    ? "Bluetooth is available in this browser."
                    : "Bluetooth is unavailable or permission is blocked."}
              </p>
            </div>
            <Button variant="secondary" onClick={() => checkBluetooth()}>
              Check permission
            </Button>
            <Badge tone={available === null ? "neutral" : available ? "success" : "danger"}>
              {available === null ? "Checking" : available ? "Available" : "Unavailable"}
            </Badge>
          </div>
          <div className="printer-action">
            <div>
              <h3>Find a printer</h3>
              <p>
                {nativeBridge
                  ? "Scanning opens the mobile app's native Bluetooth printer chooser. Select a compatible ESC/POS printer; it will then appear below for connection."
                  : "Scanning opens the browser's secure chooser. Select a compatible BLE ESC/POS printer; it will then appear below for connection."}
              </p>
            </div>
            <Button icon="search" onClick={scan} disabled={!available || busy}>
              {busy ? "Scanning…" : "Scan devices"}
            </Button>
          </div>
          <div className="device-list">
            {devices.length === 0 ? (
              <EmptyState
                icon="printer"
                title="No printers selected"
                message="Turn on a compatible BLE printer, keep it nearby, then scan."
              />
            ) : (
              devices.map((device) => (
                <button
                  type="button"
                  className={connected === device.id ? "connected" : ""}
                  key={device.id}
                  onClick={() => connect(device)}
                >
                  <span className="stat-icon blue">
                    <Icon name="printer" />
                  </span>
                  <div>
                    <strong>{device.name}</strong>
                    <small>
                      {connected === device.id ? (
                        <StatusBadge status="CONNECTED_AND_READY" label="Connected and ready" />
                      ) : (
                        <StatusBadge status="TAP_TO_CONNECT" label="Tap to connect" />
                      )}
                    </small>
                  </div>
                  {connected === device.id ? (
                    <Badge tone="success">Connected</Badge>
                  ) : (
                    <Icon name="arrow" />
                  )}
                </button>
              ))
            )}
          </div>
          {deviceMessage && <div className="notice">{deviceMessage}</div>}
        </section>
        <aside className="card">
          <div className="card-head">
            <div>
              <h2>Invoice image</h2>
              <p>Printed as black and white pixels</p>
            </div>
          </div>
          <div className="image-flow">
            <span>Invoice</span>
            <Icon name="arrow" />
            <span>B&W image</span>
            <Icon name="arrow" />
            <span>ESC/POS</span>
          </div>
          <Form onSubmit={savePrinterSettings}>
            <Field label="Shop">
              <select
                value={currentShop?.id ?? ""}
                onChange={(event) => selectShop(event.target.value)}
              >
                {shops.map((shop) => (
                  <option key={shop.id} value={shop.id}>
                    {shop.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Paper width">
              <select
                value={paperWidthMm}
                onChange={(event) => changePaperWidth(Number(event.target.value))}
              >
                <option value={58}>57–58 mm (≈ 2¼ in) — small and mobile receipt printers</option>
                <option value={80}>80 mm (≈ 3⅛ in) — portable and desktop receipt printers</option>
                <option value={44}>
                  38–44 mm (≈ 1½–1¾ in) — mini, label and tax-meter printers
                </option>
                <option value={110}>110 mm (≈ 4.3 in) — wide portable document printers</option>
                <option value={210}>210 mm (≈ 8.3 in) — mobile A4 document printers</option>
              </select>
            </Field>
            <Field label="Print type (this device)">
              <select
                value={printType}
                onChange={(event) => changePrintType(event.target.value as PrintType)}
              >
                <option value="image">Image — the receipt prints exactly as previewed</option>
                <option value="text">Text — faster, in the printer&apos;s own font</option>
              </select>
              {printType === "text" && (
                <small>
                  English prints as text. Myanmar, Thai and the logo still print as small images,
                  because printers have no font for them. Font size applies to those images only.
                </small>
              )}
            </Field>
            {printType === "image" && (
              <Field label="Print mode (this device)">
                <select
                  value={printMode}
                  onChange={(event) => changePrintMode(event.target.value as PrintMode)}
                >
                  <option value="standard">Standard — works with every printer</option>
                  <option value="buffered">
                    Smooth — printer loads the receipt, then prints slowly and steadily
                  </option>
                  <option value="fast">Fast — less detail, for slow Bluetooth</option>
                </select>
                <small>
                  If printing stutters, try Smooth. If the test receipt is blank, cut off or shows
                  random characters, your printer does not support it; use Fast instead.
                </small>
              </Field>
            )}
            <Button type="button" variant="secondary" onClick={printTest} disabled={busy}>
              Print test receipt
            </Button>
            <Field label="Font size">
              <input
                type="range"
                min="10"
                max="24"
                step="1"
                value={fontSizePx}
                onChange={(event) => changeFontSize(Number(event.target.value))}
              />
              <div className="range-labels">
                <small>10 px</small>
                <strong>{fontSizePx} px</strong>
                <small>24 px</small>
              </div>
            </Field>
            <small>
              Paper width, font size and print mode are saved on this device as soon as you change
              them.
            </small>
            {canEditShop && (
              <>
                <label className="check-field">
                  <input
                    type="checkbox"
                    checked={showLogo}
                    onChange={(event) => setShowLogo(event.target.checked)}
                  />
                  <span>
                    <strong>Show shop logo on printed invoices</strong>
                    <small>Applies to sales and repair ticket invoices for this shop.</small>
                  </span>
                </label>
                <label className="check-field">
                  <input
                    type="checkbox"
                    checked={showDeviceCompletionStatus}
                    onChange={(event) => setShowDeviceCompletionStatus(event.target.checked)}
                  />
                  <span>
                    <strong>Show device completion status</strong>
                    <small>
                      Applies to each device on printed repair ticket invoices. Off by default.
                    </small>
                  </span>
                </label>
                <Field label="Footer note">
                  <textarea
                    rows={3}
                    value={footerNote}
                    onChange={(event) => setFooterNote(event.target.value)}
                    placeholder="Thank you for shopping with us."
                  />
                </Field>
                <Button
                  type="submit"
                  disabled={offline.status === "offline" && !offline.storageAvailable}
                >
                  Save printer settings
                </Button>
              </>
            )}
            {message && <div className="notice">{message}</div>}
          </Form>
          {printType === "image" && (
            <div className="notice">
              The complete invoice is rendered to a high-contrast monochrome image before
              transmission, preserving layout across compatible printer models.
            </div>
          )}
        </aside>
      </div>
      <section className="printer-previews">
        <div className="card">
          <div className="card-head">
            <div>
              <h2>POS invoice preview</h2>
              <p>Checkout receipt design</p>
            </div>
          </div>
          <InvoiceReceipt invoice={posPreview} variant="pos" />
        </div>
        <div className="card">
          <div className="card-head">
            <div>
              <h2>Repair ticket invoice preview</h2>
              <p>Repair service receipt design</p>
            </div>
          </div>
          <InvoiceReceipt invoice={repairPreview} variant="repair" />
        </div>
      </section>
    </>
  );
}

const SPECTRUM_PRESETS = [
  { name: "Ruby Red", hex: "#dc2626", hue: "0°" },
  { name: "Sunset Coral", hex: "#ea580c", hue: "20°" },
  { name: "Amber Gold", hex: "#d97706", hue: "40°" },
  { name: "Citrus Gold", hex: "#ca8a04", hue: "55°" },
  { name: "Lime Zest", hex: "#65a30d", hue: "80°" },
  { name: "Emerald Luxe", hex: "#059669", hue: "150°" },
  { name: "Ocean Teal", hex: "#0d9488", hue: "175°" },
  { name: "Glacier Cyan", hex: "#0284c7", hue: "195°" },
  { name: "Royal Sapphire", hex: "#2563eb", hue: "220°" },
  { name: "Deep Indigo", hex: "#4f46e5", hue: "245°" },
  { name: "Amethyst Violet", hex: "#7c3aed", hue: "275°" },
  { name: "Fuchsia Rose", hex: "#db2777", hue: "330°" },
  { name: "Matte Charcoal", hex: "#18181b", hue: "Black" },
];

// The studio keeps its own copy of the theme list.
const themeRecords = {
  entityType: "CUSTOM_THEME" as const,
  collection: "/custom-themes",
  lists: () => false,
};

export function ThemeCustomizationStudio({
  onApply,
  currentTheme,
  isMerchant,
}: {
  onApply: (themeId: string, label: string) => void;
  currentTheme: string;
  isMerchant: boolean;
}) {
  const { scope: themeScope } = useOffline();
  const initialConfig = useMemo(() => getCustomThemeConfig(), []);
  const [color, setColor] = useState<string>(initialConfig.color || "#2563eb");
  const [mode, setMode] = useState<"light" | "dark">(initialConfig.mode || "light");
  const [hexInput, setHexInput] = useState<string>(initialConfig.color || "#2563eb");
  const [hexError, setHexError] = useState<string | null>(null);

  // Cloud merchant custom themes
  const [merchantThemes, setMerchantThemes] = useState<MerchantCustomTheme[]>(
    getCachedMerchantCustomThemes,
  );
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [themeName, setThemeName] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<string | null>(null);

  const fiveColors = useMemo(() => {
    try {
      const validHex = isValidHexColor(color) ? color : "#2563eb";
      return generateHarmonious5ColorSetup(validHex, mode === "dark");
    } catch {
      return ["#2563eb", "#1d4ed8", "#60a5fa", "#e2e8f0", mode === "dark" ? "#0f172a" : "#ffffff"];
    }
  }, [color, mode]);

  useEffect(() => {
    let mounted = true;
    list<MerchantCustomTheme>("/custom-themes")
      .then((items) => {
        if (mounted && Array.isArray(items)) {
          setMerchantThemes(items);
          setCachedMerchantCustomThemes(items);
        }
      })
      .catch(() => {
        // Offline or permissions fallback
      });
    return () => {
      mounted = false;
    };
  }, []);

  const handleColorPick = (newColor: string) => {
    setColor(newColor);
    setHexInput(newColor);
    setHexError(null);
  };

  const handleHexChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    let val = e.target.value.trim();
    if (!val.startsWith("#") && val.length > 0) {
      val = "#" + val;
    }
    setHexInput(val);
    if (isValidHexColor(val)) {
      setColor(val);
      setHexError(null);
    } else if (val.length >= 7) {
      setHexError("Invalid 6-digit hex format (e.g. #2563eb)");
    }
  };

  const handleApply = () => {
    applyCustomTheme(color, mode);
    onApply(CUSTOM_COLOR_THEME_ID, "Custom Brand Color (360°)");
  };

  const handleSaveTheme = async (e: FormEvent) => {
    e.preventDefault();
    if (!themeName.trim()) return;
    setSaving(true);
    setSaveStatus(null);
    try {
      const payload = {
        name: themeName.trim(),
        mode,
        colors: fiveColors,
        primary_color: fiveColors[0],
        secondary_color: fiveColors[1],
        accent_color: fiveColors[2],
        border_color: fiveColors[3],
        canvas_color: fiveColors[4],
      };
      // The ID is chosen here so the theme can be listed before the server has it.
      const id = randomUuid();
      await saveRecord(themeScope, {
        ...themeRecords,
        method: "POST",
        body: { ...payload, id },
        id,
      });
      const created = { ...payload, id } as unknown as MerchantCustomTheme;
      const updated = [created, ...merchantThemes.filter((t) => t.id !== created.id)];
      setMerchantThemes(updated);
      setCachedMerchantCustomThemes(updated);
      setSaveStatus(`Theme "${created.name}" saved to organization!`);
      setSaveModalOpen(false);
      setThemeName("");
      setTimeout(() => setSaveStatus(null), 4000);
    } catch (err: unknown) {
      setSaveStatus(err instanceof Error ? err.message : "Failed to save theme.");
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteTheme = async (id: string, name: string) => {
    if (!(await confirmDialog(`Delete custom theme "${name}"?`))) return;
    try {
      await saveRecord(themeScope, { ...themeRecords, method: "DELETE", id });
      const updated = merchantThemes.filter((t) => t.id !== id);
      setMerchantThemes(updated);
      setCachedMerchantCustomThemes(updated);
      setSaveStatus(`Theme "${name}" deleted.`);
      setTimeout(() => setSaveStatus(null), 3000);
    } catch (err: unknown) {
      await alertDialog(err instanceof Error ? err.message : "Failed to delete theme.");
    }
  };

  const isCustomActive = currentTheme === CUSTOM_COLOR_THEME_ID;

  return (
    <div className="theme-studio-card" id="theme-customization-studio">
      <div className="theme-studio-header">
        <div>
          <h3>
            <Icon name="palette" size={20} />
            360° Custom Color & Brand Studio
            <span
              style={{
                fontSize: "11px",
                fontWeight: 700,
                padding: "2px 8px",
                borderRadius: "999px",
                background: "var(--accent, #2563eb)",
                color: "#ffffff",
                marginLeft: "8px",
              }}
            >
              360° Custom
            </span>
          </h3>
          <p
            style={{
              margin: "4px 0 0",
              fontSize: "13px",
              color: "var(--muted)",
              maxWidth: "680px",
            }}
          >
            Select any primary brand color or type a hex code. Business Central automatically
            generates a harmonious 5-color palette (Primary, Secondary, Accent, Border, Canvas)
            calibrated for optimal readability and contrast.
          </p>
        </div>
        {isCustomActive && <StatusBadge status="ACTIVE" label="Active on Workspace" />}
      </div>

      {saveStatus && (
        <div style={{ marginBottom: "16px" }}>
          <StatusBadge status="ACTIVE" label={saveStatus} />
        </div>
      )}

      <div className="theme-studio-layout">
        {/* Controls Column */}
        <div className="theme-studio-controls">
          <div>
            <label
              style={{ display: "block", fontSize: "12px", fontWeight: 700, marginBottom: "8px" }}
            >
              Primary Brand Color
            </label>
            <div className="color-picker-row">
              <div className="color-picker-wrapper" title="Click to open color wheel">
                <input
                  type="color"
                  value={isValidHexColor(color) ? color : "#2563eb"}
                  onChange={(e) => handleColorPick(e.target.value)}
                  aria-label="Color wheel picker"
                />
              </div>
              <input
                type="text"
                className="color-hex-input"
                value={hexInput}
                onChange={handleHexChange}
                maxLength={7}
                placeholder="#2563eb"
                aria-label="Hex color code"
              />
              <span style={{ fontSize: "12px", color: "var(--muted)" }}>
                Pick from wheel or enter Hex
              </span>
            </div>
            {hexError && (
              <p
                style={{
                  margin: "4px 0 0",
                  fontSize: "11px",
                  color: "var(--status-danger, #e11d48)",
                }}
              >
                {hexError}
              </p>
            )}
          </div>

          <div>
            <label
              style={{ display: "block", fontSize: "12px", fontWeight: 700, marginBottom: "8px" }}
            >
              360° Hue Spectrum Presets
            </label>
            <div className="spectrum-presets-grid">
              {SPECTRUM_PRESETS.map((preset) => (
                <button
                  key={preset.hex}
                  type="button"
                  className="spectrum-preset-btn"
                  onClick={() => handleColorPick(preset.hex)}
                  title={`${preset.name} (${preset.hue})`}
                >
                  <span className="spectrum-preset-dot" style={{ backgroundColor: preset.hex }} />
                  <span>{preset.name}</span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <label
              style={{ display: "block", fontSize: "12px", fontWeight: 700, marginBottom: "8px" }}
            >
              Canvas Appearance Mode
            </label>
            <div className="mode-toggle-group">
              <button
                type="button"
                className={`mode-toggle-btn ${mode === "light" ? "active" : ""}`}
                onClick={() => setMode("light")}
              >
                <span>☀️</span> Light Canvas
              </button>
              <button
                type="button"
                className={`mode-toggle-btn ${mode === "dark" ? "active" : ""}`}
                onClick={() => setMode("dark")}
              >
                <span>🌙</span> Dark Canvas
              </button>
            </div>
          </div>

          <div>
            <label
              style={{ display: "block", fontSize: "12px", fontWeight: 700, marginBottom: "8px" }}
            >
              Generated 5-Color Harmonic Palette
            </label>
            <div className="harmonic-swatches-grid">
              <div className="harmonic-swatch-item">
                <div className="harmonic-swatch-color" style={{ backgroundColor: fiveColors[0] }} />
                <span className="harmonic-swatch-role">Primary</span>
                <span className="harmonic-swatch-hex">{fiveColors[0]}</span>
              </div>
              <div className="harmonic-swatch-item">
                <div className="harmonic-swatch-color" style={{ backgroundColor: fiveColors[1] }} />
                <span className="harmonic-swatch-role">Secondary</span>
                <span className="harmonic-swatch-hex">{fiveColors[1]}</span>
              </div>
              <div className="harmonic-swatch-item">
                <div className="harmonic-swatch-color" style={{ backgroundColor: fiveColors[2] }} />
                <span className="harmonic-swatch-role">Accent</span>
                <span className="harmonic-swatch-hex">{fiveColors[2]}</span>
              </div>
              <div className="harmonic-swatch-item">
                <div className="harmonic-swatch-color" style={{ backgroundColor: fiveColors[3] }} />
                <span className="harmonic-swatch-role">Border</span>
                <span className="harmonic-swatch-hex">{fiveColors[3]}</span>
              </div>
              <div className="harmonic-swatch-item">
                <div className="harmonic-swatch-color" style={{ backgroundColor: fiveColors[4] }} />
                <span className="harmonic-swatch-role">Canvas</span>
                <span className="harmonic-swatch-hex">{fiveColors[4]}</span>
              </div>
            </div>
          </div>

          <div style={{ display: "flex", gap: "10px", marginTop: "8px" }}>
            <Button
              type="button"
              onClick={handleApply}
              style={{
                backgroundColor: fiveColors[0],
                color: mode === "dark" && fiveColors[0] === "#ffffff" ? "#000000" : "#ffffff",
                border: "none",
                fontWeight: 700,
                padding: "10px 20px",
                flex: 1,
              }}
            >
              Apply to Workspace
            </Button>
            {isMerchant && (
              <Button type="button" variant="secondary" onClick={() => setSaveModalOpen(true)}>
                Save for Team
              </Button>
            )}
          </div>
        </div>

        {/* Live Preview Column */}
        <div>
          <label
            style={{ display: "block", fontSize: "12px", fontWeight: 700, marginBottom: "8px" }}
          >
            Live Workspace Preview Mockup
          </label>
          <div
            className="studio-preview-box"
            style={{
              backgroundColor: fiveColors[4],
              borderColor: fiveColors[3],
              color: mode === "dark" ? "#f8fafc" : "#0f172a",
            }}
          >
            {/* Mock Header */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                paddingBottom: "12px",
                borderBottom: `1px solid ${fiveColors[3]}`,
                marginBottom: "14px",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <span
                  style={{
                    width: "24px",
                    height: "24px",
                    borderRadius: "6px",
                    backgroundColor: fiveColors[0],
                    display: "inline-block",
                  }}
                />
                <span style={{ fontWeight: 700, fontSize: "13px" }}>Business Central</span>
              </div>
              <span
                style={{
                  fontSize: "11px",
                  padding: "3px 8px",
                  borderRadius: "999px",
                  backgroundColor: mode === "dark" ? "rgba(255,255,255,0.1)" : "rgba(0,0,0,0.05)",
                  color: mode === "dark" ? "#94a3b8" : "#64748b",
                  fontWeight: 600,
                }}
              >
                {mode === "dark" ? "Dark Canvas" : "Light Canvas"}
              </span>
            </div>

            {/* Mock Content */}
            <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
              <div
                style={{
                  padding: "12px",
                  borderRadius: "8px",
                  backgroundColor: mode === "dark" ? "#1e293b" : "#ffffff",
                  border: `1px solid ${fiveColors[3]}`,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    marginBottom: "8px",
                  }}
                >
                  <span style={{ fontSize: "12px", fontWeight: 650 }}>Today&apos;s Revenue</span>
                  <span
                    style={{
                      fontSize: "11px",
                      fontWeight: 700,
                      color: fiveColors[2],
                    }}
                  >
                    +18.4%
                  </span>
                </div>
                <div
                  style={{
                    fontSize: "20px",
                    fontWeight: 700,
                    color: mode === "dark" ? "#ffffff" : "#0f172a",
                  }}
                >
                  $4,892.50
                </div>
              </div>

              {/* Mock Buttons */}
              <div style={{ display: "flex", gap: "8px" }}>
                <button
                  type="button"
                  style={{
                    flex: 1,
                    padding: "8px 12px",
                    borderRadius: "6px",
                    backgroundColor: fiveColors[0],
                    color: "#ffffff",
                    border: "none",
                    fontWeight: 600,
                    fontSize: "12px",
                    cursor: "default",
                  }}
                >
                  Primary Action
                </button>
                <button
                  type="button"
                  style={{
                    flex: 1,
                    padding: "8px 12px",
                    borderRadius: "6px",
                    backgroundColor: mode === "dark" ? "#334155" : "#f1f5f9",
                    color: mode === "dark" ? "#f1f5f9" : "#334155",
                    border: `1px solid ${fiveColors[3]}`,
                    fontWeight: 600,
                    fontSize: "12px",
                    cursor: "default",
                  }}
                >
                  Secondary
                </button>
              </div>

              {/* Mock Input */}
              <input
                type="text"
                readOnly
                value="Search catalog or barcode..."
                style={{
                  padding: "8px 10px",
                  borderRadius: "6px",
                  border: `1px solid ${fiveColors[3]}`,
                  backgroundColor: mode === "dark" ? "#0f172a" : "#ffffff",
                  color: mode === "dark" ? "#94a3b8" : "#64748b",
                  fontSize: "11px",
                }}
              />
            </div>
          </div>

          {/* Saved Organization Themes List */}
          {merchantThemes.length > 0 && (
            <div style={{ marginTop: "20px" }}>
              <h4 style={{ margin: "0 0 10px", fontSize: "13px", fontWeight: 700 }}>
                Saved Organization Themes ({merchantThemes.length})
              </h4>
              <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                {merchantThemes.map((mt) => {
                  const isActive = currentTheme === mt.id;
                  const themeColors =
                    mt.colors && mt.colors.length === 5
                      ? mt.colors
                      : [
                          mt.primary_color,
                          mt.secondary_color || mt.primary_color,
                          mt.accent_color || mt.primary_color,
                          mt.border_color || "#e2e8f0",
                          mt.canvas_color || "#ffffff",
                        ];
                  return (
                    <div
                      key={mt.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        padding: "8px 12px",
                        borderRadius: "8px",
                        border: isActive
                          ? "2px solid var(--accent, #2563eb)"
                          : "1px solid var(--line)",
                        background: "var(--paper, #ffffff)",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                        <div style={{ display: "flex", gap: "4px" }}>
                          {themeColors.map((c, idx) => (
                            <span
                              key={idx}
                              style={{
                                width: "14px",
                                height: "14px",
                                borderRadius: "50%",
                                backgroundColor: c,
                                border: "1px solid rgba(0,0,0,0.1)",
                              }}
                            />
                          ))}
                        </div>
                        <div>
                          <strong style={{ fontSize: "13px" }}>{mt.name}</strong>
                          <span
                            style={{ fontSize: "10px", color: "var(--muted)", marginLeft: "6px" }}
                          >
                            ({mt.mode || "light"})
                          </span>
                        </div>
                      </div>

                      <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                        {isActive ? (
                          <StatusBadge status="ACTIVE" label="Active" />
                        ) : (
                          <Button
                            variant="secondary"
                            className="mini-button"
                            onClick={() => {
                              applyMerchantCustomTheme(mt);
                              onApply(mt.id, mt.name);
                            }}
                          >
                            Apply
                          </Button>
                        )}
                        {isMerchant && (
                          <button
                            type="button"
                            className="danger"
                            onClick={() => handleDeleteTheme(mt.id, mt.name)}
                            style={{
                              background: "none",
                              border: "none",
                              cursor: "pointer",
                              padding: "4px",
                            }}
                            title="Delete custom theme"
                          >
                            <Icon name="trash" size={14} />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Save Modal */}
      {saveModalOpen && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            backgroundColor: "rgba(0,0,0,0.5)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 9999,
          }}
          onClick={() => setSaveModalOpen(false)}
        >
          <div
            className="card"
            style={{ width: "90%", maxWidth: "420px", padding: "20px" }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 style={{ margin: "0 0 8px", fontSize: "16px", fontWeight: 700 }}>
              Save Organization Custom Theme
            </h3>
            <p style={{ margin: "0 0 16px", fontSize: "12px", color: "var(--muted)" }}>
              This 5-color theme will be stored in your merchant account and synchronized to all
              staff and manager terminals.
            </p>
            <form onSubmit={handleSaveTheme}>
              <Field label="Theme Name">
                <input
                  type="text"
                  required
                  placeholder="e.g. Acme Corporate Navy"
                  maxLength={100}
                  value={themeName}
                  onChange={(e) => setThemeName(e.target.value)}
                  autoFocus
                />
              </Field>
              <div
                style={{
                  display: "flex",
                  gap: "8px",
                  justifyContent: "flex-end",
                  marginTop: "16px",
                }}
              >
                <Button variant="secondary" type="button" onClick={() => setSaveModalOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={saving || !themeName.trim()}>
                  {saving ? "Saving..." : "Save Theme"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export function ThemeSettingsPage() {
  const { isMerchant } = useAuth();
  const [currentTheme, setCurrentTheme] = useState<string>(getStoredTheme);
  const [currentLayout, setCurrentLayout] = useState<string>(getStoredLayout);
  const [activeCategory, setActiveCategory] = useState<"theme" | "layout" | "studio">("theme");
  const [appliedNotice, setAppliedNotice] = useState<string | null>(null);

  const customConfig = getCustomThemeConfig();
  const customPreviewColors = useMemo(() => {
    try {
      return generateHarmonious5ColorSetup(
        customConfig.color || "#2563eb",
        customConfig.mode === "dark",
      );
    } catch {
      return ["#2563eb", "#1d4ed8", "#60a5fa", "#93c5fd", "#ffffff"];
    }
  }, [customConfig.color, customConfig.mode]);

  useEffect(() => {
    void resolveInitialTheme().then(setCurrentTheme);
    void resolveInitialLayout().then(setCurrentLayout);
  }, []);

  const handleSelectTheme = (themeId: string, labelOverride?: string) => {
    applyTheme(themeId);
    setCurrentTheme(themeId);
    const themeObj = AVAILABLE_THEMES.find((t) => t.id === themeId);
    setAppliedNotice(`Applied theme: ${labelOverride ?? themeObj?.name ?? themeId}`);
    setTimeout(() => setAppliedNotice(null), 3000);
  };

  const handleSelectLayout = (layoutId: string) => {
    applyLayout(layoutId);
    setCurrentLayout(layoutId);
    const layoutObj = AVAILABLE_LAYOUTS.find((l) => l.id === layoutId);
    setAppliedNotice(`Applied layout: ${layoutObj?.name ?? layoutId}`);
    setTimeout(() => setAppliedNotice(null), 3000);
  };

  return (
    <>
      <PageHeader
        eyebrow="Settings"
        title="Theme & Layout"
        description="Customize your workspace appearance. Theme controls colors, while Layout controls workspace structure and density. Both operate independently."
        action={
          <Link href="/settings" className="button button-secondary">
            Back to settings
          </Link>
        }
      />

      {appliedNotice && (
        <div style={{ marginBottom: "16px" }}>
          <StatusBadge status="ACTIVE" label={appliedNotice} />
        </div>
      )}

      {/* Category Navigation Tabs */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: "8px",
          marginBottom: "var(--space-section)",
          borderBottom: "1px solid var(--line)",
          paddingBottom: "12px",
        }}
      >
        <button
          type="button"
          className="button"
          style={{
            background: activeCategory === "theme" ? "var(--accent, #2563eb)" : "transparent",
            color: activeCategory === "theme" ? "#ffffff" : "var(--muted)",
            border: activeCategory === "theme" ? "none" : "1px solid var(--line)",
            padding: "8px 12px",
            fontWeight: 700,
            fontSize: "13px",
            borderRadius: "8px",
            cursor: "pointer",
          }}
          onClick={() => setActiveCategory("theme")}
        >
          Theme
        </button>
        <button
          type="button"
          className="button"
          style={{
            background: activeCategory === "layout" ? "var(--accent, #2563eb)" : "transparent",
            color: activeCategory === "layout" ? "#ffffff" : "var(--muted)",
            border: activeCategory === "layout" ? "none" : "1px solid var(--line)",
            padding: "8px 12px",
            fontWeight: 700,
            fontSize: "13px",
            borderRadius: "8px",
            cursor: "pointer",
          }}
          onClick={() => setActiveCategory("layout")}
        >
          Layout
        </button>
        <button
          type="button"
          className="button"
          style={{
            background: activeCategory === "studio" ? "var(--accent, #2563eb)" : "transparent",
            color: activeCategory === "studio" ? "#ffffff" : "var(--muted)",
            border: activeCategory === "studio" ? "none" : "1px solid var(--line)",
            padding: "8px 12px",
            fontWeight: 700,
            fontSize: "13px",
            borderRadius: "8px",
            cursor: "pointer",
          }}
          onClick={() => setActiveCategory("studio")}
        >
          360 Theme Studio
        </button>
      </div>

      {activeCategory === "studio" ? (
        <ThemeCustomizationStudio
          onApply={handleSelectTheme}
          currentTheme={currentTheme}
          isMerchant={isMerchant}
        />
      ) : activeCategory === "theme" ? (
        <>
          <div style={{ marginBottom: "14px" }}>
            <h3 style={{ margin: 0, fontSize: "15px", fontWeight: 700 }}>Color Theme</h3>
            <p style={{ margin: "2px 0 0", fontSize: "12px", color: "var(--muted)" }}>
              Choose your visual color palette. Changing theme does not affect workspace layout.
            </p>
          </div>

          <div
            style={{
              display: "grid",
              gap: "16px",
              gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 280px), 1fr))",
            }}
          >
            {AVAILABLE_THEMES.map((theme) => {
              const isActive = currentTheme === theme.id;
              const isCustomTheme = theme.id === CUSTOM_COLOR_THEME_ID;
              const previewColors = isCustomTheme ? customPreviewColors : theme.previewColors;

              return (
                <div
                  key={theme.id}
                  className="card"
                  style={{
                    cursor: "pointer",
                    position: "relative",
                    border: isActive ? "2px solid var(--accent, #2563eb)" : "1px solid var(--line)",
                    transition: "all 0.18s ease",
                  }}
                  onClick={() => {
                    if (isCustomTheme) {
                      setActiveCategory("studio");
                    } else {
                      handleSelectTheme(theme.id);
                    }
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "flex-start",
                      marginBottom: "12px",
                    }}
                  >
                    <div>
                      <h3 style={{ margin: 0, fontSize: "16px", fontWeight: 650 }}>{theme.name}</h3>
                      {theme.badge && (
                        <span
                          style={{
                            fontSize: "10px",
                            fontWeight: 700,
                            padding: "2px 7px",
                            borderRadius: "999px",
                            background: isCustomTheme
                              ? "var(--accent, #2563eb)"
                              : "var(--green-soft)",
                            color: isCustomTheme ? "#ffffff" : "var(--green)",
                            marginTop: "4px",
                            display: "inline-block",
                          }}
                        >
                          {theme.badge}
                        </span>
                      )}
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                      {isCustomTheme && (
                        <Button
                          variant="secondary"
                          className="mini-button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setActiveCategory("studio");
                          }}
                        >
                          Customize
                        </Button>
                      )}
                      {isActive ? (
                        <StatusBadge status="ACTIVE" label="Active" />
                      ) : (
                        <Button
                          variant="secondary"
                          className="mini-button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleSelectTheme(theme.id);
                          }}
                        >
                          Select
                        </Button>
                      )}
                    </div>
                  </div>

                  <p
                    style={{
                      fontSize: "13px",
                      color: "var(--muted)",
                      lineHeight: 1.5,
                      margin: "0 0 16px",
                    }}
                  >
                    {theme.description}
                  </p>

                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "8px",
                      paddingTop: "12px",
                      borderTop: "1px solid var(--line)",
                    }}
                  >
                    <span style={{ fontSize: "11px", color: "var(--muted)", fontWeight: 600 }}>
                      {isCustomTheme ? "5-Color Setup:" : "Palette:"}
                    </span>
                    <div style={{ display: "flex", gap: "6px" }}>
                      {previewColors.map((color, idx) => (
                        <span
                          key={idx}
                          style={{
                            width: "18px",
                            height: "18px",
                            borderRadius: "50%",
                            backgroundColor: color,
                            border: "1px solid rgba(0,0,0,0.12)",
                            display: "inline-block",
                          }}
                          title={color}
                        />
                      ))}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      ) : (
        <>
          <div style={{ marginBottom: "14px" }}>
            <h3 style={{ margin: 0, fontSize: "15px", fontWeight: 700 }}>Workspace Layout</h3>
            <p style={{ margin: "2px 0 0", fontSize: "12px", color: "var(--muted)" }}>
              Choose your navigation structure and density. Changing layout does not affect active
              colors.
            </p>
          </div>

          <div
            style={{
              display: "grid",
              gap: "16px",
              gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 280px), 1fr))",
            }}
          >
            {AVAILABLE_LAYOUTS.map((layout) => {
              const isActive = currentLayout === layout.id;
              return (
                <div
                  key={layout.id}
                  className="card"
                  style={{
                    cursor: "pointer",
                    position: "relative",
                    border: isActive ? "2px solid var(--accent, #2563eb)" : "1px solid var(--line)",
                    transition: "all 0.18s ease",
                  }}
                  onClick={() => handleSelectLayout(layout.id)}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "flex-start",
                      marginBottom: "12px",
                    }}
                  >
                    <div>
                      <h3 style={{ margin: 0, fontSize: "16px", fontWeight: 650 }}>
                        {layout.name}
                      </h3>
                      {layout.badge && (
                        <span
                          style={{
                            fontSize: "10px",
                            fontWeight: 700,
                            padding: "2px 7px",
                            borderRadius: "999px",
                            background: "var(--green-soft)",
                            color: "var(--green)",
                            marginTop: "4px",
                            display: "inline-block",
                          }}
                        >
                          {layout.badge}
                        </span>
                      )}
                    </div>
                    {isActive ? (
                      <StatusBadge status="ACTIVE" label="Active" />
                    ) : (
                      <Button
                        variant="secondary"
                        className="mini-button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleSelectLayout(layout.id);
                        }}
                      >
                        Select
                      </Button>
                    )}
                  </div>

                  <p
                    style={{
                      fontSize: "13px",
                      color: "var(--muted)",
                      lineHeight: 1.5,
                      margin: "0 0 16px",
                    }}
                  >
                    {layout.description}
                  </p>

                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "8px",
                      paddingTop: "12px",
                      borderTop: "1px solid var(--line)",
                      fontSize: "12px",
                      color: "var(--muted)",
                    }}
                  >
                    <Icon
                      name={
                        layout.id === "compact-layout"
                          ? "box"
                          : layout.id === "modern-executive-layout"
                            ? "palette"
                            : "home"
                      }
                      size={16}
                    />
                    <span>
                      {layout.id === "compact-layout"
                        ? "72px icon rail navigation · Dense POS grid"
                        : layout.id === "modern-executive-layout"
                          ? "Floating island deck · Glassmorphic spatial register"
                          : "250px full sidebar · Balanced spacious grid"}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      <div
        className="card"
        style={{ marginTop: "24px", background: "var(--surface-muted, #f8fafc)" }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <Icon name="settings" size={18} />
          <div>
            <h4 style={{ margin: 0, fontSize: "13px", fontWeight: 600 }}>
              Independent device-local persistence
            </h4>
            <p style={{ margin: "2px 0 0", fontSize: "12px", color: "var(--muted)" }}>
              Theme and layout selections operate independently. Changing one never alters the
              other. Preferences are stored locally on this workstation and in mobile SQLite when
              using the mobile application.
            </p>
          </div>
        </div>
      </div>
    </>
  );
}
