"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { list, NetworkUnavailableError } from "./api";
import { useAuth } from "./auth";
import type { Shop } from "./types";
import { keepIfEqual } from "./keep-if-equal";
import { usingFullyOfflineNativeDatabase } from "./native-database";
import { applyNativeDeliverySettings } from "./native-delivery-settings";
import {
  getCachedEntities,
  getCachedResource,
  putCachedResource,
  type OfflineScope,
} from "./offline-db";

type ShopValue = {
  shops: Shop[];
  currentShop: Shop | null;
  loading: boolean;
  error: string;
  cachedAt: string | null;
  selectShop: (shopId: string) => void;
};

const ShopContext = createContext<ShopValue | null>(null);
const SHOP_KEY = "bc.current-shop";

function preferredShopId(shops: Shop[], assignedId: string | null | undefined) {
  const stored = typeof window === "undefined" ? "" : (localStorage.getItem(SHOP_KEY) ?? "");
  const allowed = new Set(shops.map((shop) => shop.id));
  if (assignedId && allowed.has(assignedId)) return assignedId;
  if (stored && allowed.has(stored)) return stored;
  return shops[0]?.id ?? "";
}

export function ShopProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const [shops, setShops] = useState<Shop[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [loadedFor, setLoadedFor] = useState("");
  const [error, setError] = useState("");
  const [cachedAt, setCachedAt] = useState<string | null>(null);

  const merchantId = user?.merchant_id;
  const membershipId = user?.membership_id;
  const assignedShopId = user?.shop_id;
  const scope = useMemo<OfflineScope | null>(
    () => (merchantId && membershipId ? { merchantId, membershipId } : null),
    [merchantId, membershipId],
  );
  const path = "/shops?page_index=0&page_size=100";

  const normalize = useCallback(
    (items: Shop[]) =>
      items.map((shop) => ({
        ...shop,
        logo_url: shop.logo_url ?? shop.address?.logo_url,
        show_logo_in_printed_invoice:
          shop.show_logo_in_printed_invoice ??
          shop.address?.show_logo_in_printed_invoice !== "false",
        show_device_completion_status:
          shop.show_device_completion_status ??
          shop.address?.show_device_completion_status === "true",
        show_device_type_in_repair_invoice:
          shop.show_device_type_in_repair_invoice ??
          shop.address?.show_device_type_in_repair_invoice === "true",
        show_device_brand_in_repair_invoice:
          shop.show_device_brand_in_repair_invoice ??
          shop.address?.show_device_brand_in_repair_invoice === "true",
        contact_info: shop.contact_info ?? shop.address?.contact_info,
        footer_note: shop.footer_note ?? shop.address?.footer_note,
        default_view: shop.default_view ?? shop.address?.default_view,
        currency_display: shop.currency_display ?? shop.address?.currency_display,
        default_status: shop.default_status ?? shop.address?.default_status,
        confirmation: shop.confirmation ?? shop.address?.confirmation,
        show_repair_ticket_id:
          shop.show_repair_ticket_id ?? shop.address?.show_repair_ticket_id === "true",
        waiting_time_format: (shop.waiting_time_format ??
          shop.address?.waiting_time_format ??
          "DAYS") as "DAYS" | "DATE_RANGE",
        show_full_customer_labels:
          shop.show_full_customer_labels ?? shop.address?.show_full_customer_labels === "true",
        show_model_label:
          shop.show_model_label !== undefined
            ? shop.show_model_label
            : shop.address?.show_model_label !== undefined
              ? shop.address.show_model_label !== "false"
              : true,
      })),
    [],
  );

  const loadCached = useCallback(async () => {
    if (!scope) return null;
    const [resource, settings] = await Promise.all([
      getCachedResource<Shop[]>(scope, path),
      getCachedEntities<Partial<Shop>>(scope, "SHOP_SETTINGS"),
    ]);
    if (!resource) return null;
    const overrides = new Map(settings.map((entry) => [entry.entityId, entry.payload]));
    return {
      shops: normalize(
        await applyNativeDeliverySettings(
          scope.merchantId,
          resource.data.map((shop) => ({
            ...shop,
            ...(overrides.get(shop.id) ?? {}),
          })),
        ),
      ),
      cachedAt: resource.cachedAt,
    };
  }, [normalize, scope]);

  useEffect(() => {
    if (!scope) return;
    const loadedKey = `${scope.merchantId}:${scope.membershipId}`;
    let active = true;
    let answered = false;
    let slowTimer: number | undefined;
    const show = (items: Shop[]) => {
      setShops((current) => keepIfEqual(current, items));
      const next = preferredShopId(items, assignedShopId);
      setSelectedId(next);
      setLoadedFor(loadedKey);
      if (next) localStorage.setItem(SHOP_KEY, next);
    };
    // Open with the saved shops while the server is asked for the current ones.
    if (!usingFullyOfflineNativeDatabase()) {
      void loadCached()
        .then((cached) => {
          if (!active || answered || !cached?.shops.length) return;
          show(cached.shops);
          slowTimer = window.setTimeout(() => {
            if (active && !answered) setCachedAt(cached.cachedAt);
          }, 3_000);
        })
        .catch(() => undefined);
    }
    list<Shop>(path)
      .then(async (loadedItems) => {
        const items = await applyNativeDeliverySettings(scope.merchantId, loadedItems);
        if (!active) return;
        answered = true;
        setError("");
        setCachedAt(null);
        show(normalize(items));
        void putCachedResource(scope, path, items);
      })
      .catch(async (reason) => {
        answered = true;
        if (active) {
          const cached =
            reason instanceof NetworkUnavailableError ? await loadCached().catch(() => null) : null;
          if (cached) {
            show(cached.shops);
            setCachedAt(cached.cachedAt);
            setError("");
          } else {
            setError(reason instanceof Error ? reason.message : "Unable to load shops.");
          }
          setLoadedFor(loadedKey);
        }
      });
    return () => {
      active = false;
      window.clearTimeout(slowTimer);
    };
  }, [assignedShopId, loadCached, normalize, scope]);

  useEffect(() => {
    const updateDeliveryPreference = (event: Event) => {
      const preference = (
        event as CustomEvent<{ merchantId: string; shopId: string; enabled: boolean }>
      ).detail;
      if (preference?.merchantId !== scope?.merchantId) return;
      setShops((current) =>
        current.map((shop) =>
          shop.id === preference.shopId
            ? { ...shop, delivery_payment_status_auto_complete: preference.enabled }
            : shop,
        ),
      );
    };
    const refreshCached = () => {
      void loadCached().then((cached) => {
        if (!cached) return;
        setShops((current) => keepIfEqual(current, cached.shops));
        setCachedAt(cached.cachedAt);
      });
    };
    window.addEventListener("bc-offline-data-changed", refreshCached);
    window.addEventListener("business-central-native-database-ready", refreshCached);
    window.addEventListener("bc-delivery-preference-changed", updateDeliveryPreference);
    return () => {
      window.removeEventListener("bc-offline-data-changed", refreshCached);
      window.removeEventListener("business-central-native-database-ready", refreshCached);
      window.removeEventListener("bc-delivery-preference-changed", updateDeliveryPreference);
    };
  }, [loadCached, scope]);

  const selectShop = useCallback(
    (shopId: string) => {
      if (!shops.some((shop) => shop.id === shopId)) return;
      setSelectedId(shopId);
      localStorage.setItem(SHOP_KEY, shopId);
    },
    [shops],
  );
  const loading = Boolean(user) && loadedFor !== `${user?.merchant_id}:${user?.membership_id}`;
  const value = useMemo(() => {
    const visibleShops = user ? shops : [];
    return {
      shops: visibleShops,
      currentShop: visibleShops.find((shop) => shop.id === selectedId) ?? null,
      loading,
      error,
      cachedAt,
      selectShop,
    };
  }, [user, shops, selectedId, loading, error, cachedAt, selectShop]);
  return <ShopContext.Provider value={value}>{children}</ShopContext.Provider>;
}

export function useShop() {
  const value = useContext(ShopContext);
  if (!value) throw new Error("useShop must be used inside ShopProvider");
  return value;
}
