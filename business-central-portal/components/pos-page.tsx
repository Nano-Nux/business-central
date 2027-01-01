"use client";

import { HeldOrders } from "./held-orders";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "./icons";
import { Badge, Button, EmptyState, Loading, Modal, StatusBadge } from "./ui";
import { InvoiceReceipt } from "./invoice-receipt";
import { formatShopAddress } from "@/lib/shop-address";
import { api, post } from "@/lib/api";
import { useResource } from "@/lib/use-resource";
import { useShop } from "@/lib/shop";
import { checkForChanges } from "@/lib/change-watch";
import { useAuth } from "@/lib/auth";
import { useOffline } from "@/lib/offline";
import {
  listOfflineCheckouts,
  pendingCheckoutQuantities,
  queueOfflineCheckout,
  calculateOfflineCheckoutSnapshot,
  type OfflineCheckoutProjection,
} from "@/lib/offline-checkout";
import { currencyLabel, formatMoney } from "@/lib/currency";
import type {
  Delivery,
  DeliveryPaymentStatus,
  Invoice,
  PaymentType,
  Promotion,
  Variant,
} from "@/lib/types";
import { getMetadata, putMetadata } from "@/lib/offline-db";
import { BarcodeScanner } from "./barcode-scanner";
import { randomUuid } from "@/lib/random-uuid";
import { isServerUnreachable } from "@/lib/attempt-key";
import { matchCatalogBarcode } from "@/lib/offline-barcode";
import { useTranslation } from "@/lib/i18n";
import { usingFullyOfflineNativeDatabase } from "@/lib/native-database";

type SaleItem = Variant & {
  price?: string;
  product_name?: string;
  quantity_on_hand?: string;
  stock_asset_id?: string;
  barcode_match?: string;
  barcodes?: string[];
  has_price?: boolean;
  category_ids?: string[];
  category_names?: string[];
};
type CartItem = { item: SaleItem; quantity: number };
function addToCart(cart: CartItem[], item: SaleItem): CartItem[] {
  const same = (row: CartItem) =>
    row.item.id === item.id && row.item.stock_asset_id === item.stock_asset_id;
  return cart.some(same)
    ? cart.map((row) => (same(row) ? { ...row, quantity: row.quantity + 1 } : row))
    : [...cart, { item, quantity: 1 }];
}
function saleName(item: SaleItem) {
  const productName = item.product_name ?? item.name;
  return item.name === productName ? productName : `${productName} · ${item.name}`;
}
type SaleQuote = {
  subtotal: string;
  discount_total: string;
  tax_total: string;
  grand_total: string;
  currency_code: string;
};

export function PosPage() {
  const router = useRouter();
  const { currentShop } = useShop();
  const { merchant } = useAuth();
  const { t } = useTranslation();
  const simple =
    merchant?.pos_complexity_level === "SIMPLE" ||
    merchant?.pos_complexity_level === "MINI" ||
    merchant?.pos_complexity_level === "NANO";
  const offline = useOffline();
  const catalog = useResource<SaleItem>(
    `/pos/catalog?page_index=0&page_size=200${currentShop ? `&shop_id=${encodeURIComponent(currentShop.id)}` : ""}`,
  );
  const promotions = useResource<Promotion>(
    "/promotions?page_index=0&page_size=100&filter=is_active:true",
  );
  const paymentTypes = useResource<PaymentType>("/payment-types?active_only=true");
  const [query, setQuery] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [barcodeMatches, setBarcodeMatches] = useState<SaleItem[]>([]);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [mobileCartOpen, setMobileCartOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [invoicePreview, setInvoicePreview] = useState(false);
  const [promotionId, setPromotionId] = useState("");
  const [quote, setQuote] = useState<SaleQuote | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [deliveryId, setDeliveryId] = useState("");
  const [deliveryFee, setDeliveryFee] = useState("0");
  const [deliveryPaymentStatus, setDeliveryPaymentStatus] =
    useState<DeliveryPaymentStatus>("UN_PAID");
  const effectiveDeliveryPaymentStatus: DeliveryPaymentStatus =
    currentShop?.delivery_payment_status_auto_complete ? "COMPLETE" : deliveryPaymentStatus;
  const [manualPromotion, setManualPromotion] = useState("0");
  const [note, setNote] = useState("");
  const [paymentType, setPaymentType] = useState("CASH");
  const [reserved, setReserved] = useState(new Map<string, number>());
  const [savedCheckouts, setSavedCheckouts] = useState<
    Awaited<ReturnType<typeof listOfflineCheckouts>>
  >([]);
  const [provisionalReceipt, setProvisionalReceipt] = useState<OfflineCheckoutProjection | null>(
    null,
  );
  const restoredDraftFor = useRef<string | null>(null);
  const earlyItems = useRef<SaleItem[]>([]);
  // The key of the sale in the cart. It stays the same until the sale is saved or
  // the cart changes, so pressing Checkout again cannot sell the cart twice.
  const attempt = useRef<{ content: string; key: string } | null>(null);
  const latestQuoteRequest = useRef<(() => Promise<SaleQuote>) | null>(null);
  const deliveryResource = useResource<Delivery>(
    currentShop ? `/shops/${currentShop.id}/deliveries?page_index=0&page_size=100` : "",
  );
  const deliveries = deliveryResource.data;
  const usablePaymentTypes = paymentTypes.data.filter((item) => item.category_code !== "DIGITAL");
  const selectedPaymentType =
    usablePaymentTypes.find((item) => item.id === paymentType) ??
    usablePaymentTypes.find((item) => item.category_code === "CASH") ??
    usablePaymentTypes[0];
  const selectedPaymentTypeId = selectedPaymentType?.id ?? "";

  useEffect(() => {
    if (!offline.scope || !currentShop) return;
    const shopID = currentShop.id;
    let active = true;
    restoredDraftFor.current = null;
    earlyItems.current = [];
    void getMetadata<{
      cart?: CartItem[];
      customerName?: string;
      customerPhone?: string;
      deliveryId?: string;
      deliveryFee?: string;
      deliveryPaymentStatus?: DeliveryPaymentStatus;
      manualPromotion?: string;
      note?: string;
      paymentType?: string;
      promotionId?: string;
    }>(offline.scope, `pos-draft:${shopID}`)
      .then((saved) => {
        if (!active || restoredDraftFor.current !== null) return;
        // A draft without products only holds details of a finished sale.
        const draft = saved?.cart?.length ? saved : null;
        // Keep anything tapped while the saved cart was still loading.
        setCart(earlyItems.current.reduce(addToCart, draft?.cart ?? []));
        setCustomerName(draft?.customerName ?? "");
        setCustomerPhone(draft?.customerPhone ?? "");
        setDeliveryId(draft?.deliveryId ?? "");
        setDeliveryFee(draft?.deliveryFee ?? "0");
        setDeliveryPaymentStatus(draft?.deliveryPaymentStatus ?? "UN_PAID");
        setManualPromotion(draft?.manualPromotion ?? "0");
        setNote(draft?.note ?? "");
        setPaymentType(draft?.paymentType ?? "CASH");
        setPromotionId(draft?.promotionId ?? "");
        setQuote(null);
        restoredDraftFor.current = shopID;
      })
      .catch(() => {
        if (active) restoredDraftFor.current = shopID;
      });
    return () => {
      active = false;
    };
  }, [currentShop, offline.scope]);

  useEffect(() => {
    if (!offline.scope || !currentShop || restoredDraftFor.current !== currentShop.id) return;
    void putMetadata(offline.scope, `pos-draft:${currentShop.id}`, {
      cart,
      customerName,
      customerPhone,
      deliveryId,
      deliveryFee,
      deliveryPaymentStatus: effectiveDeliveryPaymentStatus,
      manualPromotion,
      note,
      paymentType,
      promotionId,
    }).catch(() => undefined);
  }, [
    cart,
    currentShop,
    customerName,
    customerPhone,
    deliveryFee,
    effectiveDeliveryPaymentStatus,
    deliveryId,
    manualPromotion,
    note,
    offline.scope,
    paymentType,
    promotionId,
  ]);
  const categories = new Map(
    catalog.data.flatMap((item) =>
      (item.category_ids ?? []).map((id, index) => [id, item.category_names?.[index] ?? ""]),
    ),
  );
  const categoryOptions = [...categories].sort((a, b) => a[1].localeCompare(b[1]));
  // Another shop may not sell the chosen category, so fall back to all of them.
  const activeCategoryId = categories.has(categoryId) ? categoryId : "";
  const visible = catalog.data.filter(
    (item) =>
      (!activeCategoryId || item.category_ids?.includes(activeCategoryId)) &&
      `${item.name} ${item.product_name ?? ""} ${item.sku} ${item.barcode ?? ""} ${item.barcodes?.join(" ") ?? ""}`
        .toLowerCase()
        .includes(query.toLowerCase()),
  );
  const subtotal = cart.reduce((sum, row) => sum + Number(row.item.price ?? 0) * row.quantity, 0);
  const promotion = promotions.data.find((item) => item.id === promotionId);
  const currencyCode = quote?.currency_code ?? merchant?.default_currency_code;
  const refreshOfflineCheckouts = useCallback(async () => {
    if (!offline.scope) return;
    const [nextReserved, nextCheckouts] = await Promise.all([
      pendingCheckoutQuantities(offline.scope, currentShop?.id),
      listOfflineCheckouts(offline.scope),
    ]);
    setReserved(nextReserved);
    setSavedCheckouts(nextCheckouts);
  }, [offline.scope, currentShop?.id]);
  useEffect(() => {
    const initialLoad = window.setTimeout(() => void refreshOfflineCheckouts(), 0);
    window.addEventListener("bc-offline-data-changed", refreshOfflineCheckouts);
    return () => {
      window.clearTimeout(initialLoad);
      window.removeEventListener("bc-offline-data-changed", refreshOfflineCheckouts);
    };
  }, [refreshOfflineCheckouts]);
  const availableQuantity = (item: SaleItem) =>
    Math.max(0, Number(item.quantity_on_hand ?? 0) - (reserved.get(item.id) ?? 0));
  const quantityInCart = (item: SaleItem) =>
    cart.find((row) => row.item.id === item.id && row.item.stock_asset_id === item.stock_asset_id)
      ?.quantity ?? 0;
  function add(item: SaleItem) {
    setQuote(null);
    setError("");
    if (item.has_price === false) {
      setError(`${saleName(item)} has no selling price yet. Add a price before selling it.`);
      return;
    }
    if (restoredDraftFor.current === null) earlyItems.current.push(item);
    setCart((current) => addToCart(current, item));
  }
  async function lookupBarcode(code: string) {
    const barcode = code.trim();
    if (!barcode || !currentShop) return;
    setError("");
    try {
      let matches: SaleItem[];
      try {
        matches = await api<SaleItem[]>(
          `/pos/barcode-lookup?barcode=${encodeURIComponent(barcode)}&shop_id=${encodeURIComponent(currentShop.id)}`,
        );
      } catch (reason) {
        if (!isServerUnreachable(reason)) throw reason;
        matches = matchCatalogBarcode<SaleItem>(catalog.data, barcode);
      }
      if (matches.length > 1) {
        setBarcodeMatches(matches);
        return;
      }
      const item = matches[0];
      if (!item) {
        setError(`No product or stock item matches barcode ${barcode}.`);
        return;
      }
      add(item);
      setQuery("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Barcode lookup failed.");
    }
  }
  function changeQuantity(id: string, change: number, assetID?: string) {
    setQuote(null);
    setError("");
    setCart((current) =>
      current
        .map((row) =>
          row.item.id === id && row.item.stock_asset_id === assetID
            ? { ...row, quantity: row.quantity + change }
            : row,
        )
        .filter((row) => row.quantity > 0),
    );
  }
  async function requestQuote(nextPromotionId = promotionId) {
    if (!currentShop) throw new Error("Select an active shop before checkout.");
    if (!cart.length || subtotal <= 0)
      throw new Error("Add at least one priced item before checkout.");
    if (!usingFullyOfflineNativeDatabase() && (!navigator.onLine || offline.status === "offline")) {
      const snapshot = calculateOfflineCheckoutSnapshot({
        scope: offline.scope ?? { merchantId: "preview", membershipId: "preview" },
        shop: currentShop,
        currencyCode: merchant?.default_currency_code ?? "USD",
        lines: cart,
        promotion: promotions.data.find((item) => item.id === nextPromotionId),
        manualPromotion,
        delivery: deliveries.find((item) => item.id === deliveryId),
        deliveryFee,
        deliveryPaymentStatus: effectiveDeliveryPaymentStatus,
        customerName,
        customerPhone,
        note,
        paymentMethod: selectedPaymentType?.name ?? "Cash",
        paymentTypeId: selectedPaymentType?.id,
        paymentCategory: selectedPaymentType?.category_code ?? "CASH",
      });
      return snapshot;
    }
    return post<SaleQuote>("/pos/quote", {
      shop_id: currentShop.id,
      lines: cart.map((row) => ({
        variant_id: row.item.id,
        quantity: String(row.quantity),
        asset_id: row.item.stock_asset_id,
      })),
      promotion_id: nextPromotionId || undefined,
      customer_name: customerName.trim() || null,
      customer_phone: customerPhone || undefined,
      delivery_id: deliveryId || undefined,
      delivery_fee: deliveryFee || undefined,
      delivery_payment_status: effectiveDeliveryPaymentStatus,
      manual_promotion: manualPromotion || undefined,
      note: note || undefined,
      payment_type_id: selectedPaymentType?.id,
      payment_method: selectedPaymentType?.name,
    });
  }

  useEffect(() => {
    latestQuoteRequest.current = requestQuote;
  });
  // Show the full amount, with fees, discounts and tax, before anyone pays.
  const quoteNeeded = cart.length > 0 && subtotal > 0 && !quote && !busy && Boolean(currentShop);
  useEffect(() => {
    if (!quoteNeeded) return;
    let active = true;
    const timer = window.setTimeout(() => {
      latestQuoteRequest
        .current?.()
        .then((next) => {
          if (active) setQuote(next);
        })
        .catch(() => undefined);
    }, 350);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [quoteNeeded, cart, deliveryFee, manualPromotion, effectiveDeliveryPaymentStatus]);

  async function applyPromotion(nextPromotionId: string) {
    setPromotionId(nextPromotionId);
    setQuote(null);
    setError("");
    if (!nextPromotionId || !cart.length || subtotal <= 0) return;
    setBusy(true);
    try {
      setQuote(await requestQuote(nextPromotionId));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The promotion could not be applied.");
    } finally {
      setBusy(false);
    }
  }

  async function previewInvoice() {
    setBusy(true);
    // Prices and stock of other devices are read before the person takes payment.
    void checkForChanges();
    setError("");
    try {
      setQuote(await requestQuote());
      setInvoicePreview(true);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "The invoice preview could not be prepared.",
      );
    } finally {
      setBusy(false);
    }
  }

  /** Nothing about one customer may carry over to the next one. */
  function startNextSale() {
    attempt.current = null;
    // Saved here too: opening another screen closes this one before the effect
    // above can save the empty cart, and the sold products would come back.
    if (offline.scope && currentShop) {
      void putMetadata(offline.scope, `pos-draft:${currentShop.id}`, { cart: [] }).catch(
        () => undefined,
      );
    }
    setCart([]);
    setCustomerName("");
    setCustomerPhone("");
    setDeliveryId("");
    setDeliveryFee("0");
    setDeliveryPaymentStatus("UN_PAID");
    setManualPromotion("0");
    setNote("");
    setPromotionId("");
    setQuote(null);
    setInvoicePreview(false);
  }

  async function openCheckout() {
    setBusy(true);
    setError("");
    try {
      if (usingFullyOfflineNativeDatabase() || !navigator.onLine || offline.status === "offline") {
        await saveOfflineCheckout(selectedPaymentTypeId, checkoutKey(selectedPaymentTypeId));
        return;
      }
      const nextQuote = await requestQuote();
      const shownTotal = Number(quote?.grand_total ?? subtotal);
      setQuote(nextQuote);
      if (Math.abs(Number(nextQuote.grand_total) - shownTotal) >= 0.005) {
        setError(
          `The total to pay is ${formatMoney(nextQuote.grand_total, nextQuote.currency_code)}. Check it with the customer, then press Checkout again.`,
        );
        return;
      }
      await pay(selectedPaymentTypeId, nextQuote);
    } catch (reason) {
      if (isServerUnreachable(reason)) {
        try {
          await saveOfflineCheckout(selectedPaymentTypeId, checkoutKey(selectedPaymentTypeId));
          return;
        } catch (offlineReason) {
          setError(
            offlineReason instanceof Error
              ? offlineReason.message
              : "The provisional checkout could not be saved.",
          );
          return;
        }
      }
      setError(
        reason instanceof Error ? reason.message : "The order could not be prepared for checkout.",
      );
    } finally {
      setBusy(false);
    }
  }
  /** The sale as the server receives it. */
  function saleRequest(method: string) {
    return {
      shop_id: currentShop?.id,
      lines: cart.map((row) => ({
        variant_id: row.item.id,
        quantity: String(row.quantity),
        asset_id: row.item.stock_asset_id,
      })),
      promotion_id: promotionId || undefined,
      payment_type_id: method,
      payment_method: usablePaymentTypes.find((item) => item.id === method)?.name,
      customer_name: customerName.trim() || null,
      customer_phone: customerPhone || undefined,
      delivery_id: deliveryId || undefined,
      delivery_fee: deliveryFee || undefined,
      delivery_payment_status: effectiveDeliveryPaymentStatus,
      manual_promotion: manualPromotion || undefined,
      note: note || undefined,
    };
  }
  function checkoutKey(method: string) {
    const content = JSON.stringify(saleRequest(method));
    if (attempt.current?.content !== content) attempt.current = { content, key: randomUuid() };
    return attempt.current.key;
  }
  async function saveOfflineCheckout(method = selectedPaymentTypeId, provisionalId?: string) {
    if (!currentShop || !offline.scope)
      throw new Error("An authenticated shop scope is required for offline checkout.");
    const delivery = deliveries.find((item) => item.id === deliveryId);
    const { projection } = await queueOfflineCheckout({
      scope: offline.scope,
      provisionalId,
      shop: currentShop,
      currencyCode: merchant?.default_currency_code ?? "USD",
      lines: cart,
      promotion,
      manualPromotion,
      customerName,
      customerPhone,
      delivery,
      deliveryFee,
      deliveryPaymentStatus: effectiveDeliveryPaymentStatus,
      note,
      paymentMethod: usablePaymentTypes.find((item) => item.id === method)?.name ?? "Cash",
      paymentTypeId: method,
      paymentCategory:
        usablePaymentTypes.find((item) => item.id === method)?.category_code ?? "CASH",
    });
    setProvisionalReceipt(projection);
    startNextSale();
    // Checkout is already committed at this point. A refresh failure must not
    // be presented as a failed sale or encourage the cashier to retry it.
    await Promise.all([offline.refresh(), refreshOfflineCheckouts(), catalog.reload()]).catch(
      () => undefined,
    );
  }
  async function pay(method: string, confirmedQuote: SaleQuote | null = quote) {
    setBusy(true);
    setError("");
    const checkoutId = checkoutKey(method);
    try {
      if (!currentShop || !confirmedQuote)
        throw new Error("Confirm the checkout total before charging.");
      const result = await post<{ id: string }>("/pos/orders", {
        ...saleRequest(method),
        idempotency_key: checkoutId,
      });
      startNextSale();
      router.push(`/transaction-history?invoice=${result.id}`);
    } catch (reason) {
      if (isServerUnreachable(reason)) {
        // The sale may already be saved. The device sends it again with the same
        // key, and the server then returns the first sale.
        try {
          await saveOfflineCheckout(method, checkoutId);
        } catch {
          setError(reason instanceof Error ? reason.message : "Checkout could not be confirmed.");
        }
        return;
      }
      setError(reason instanceof Error ? reason.message : "Checkout could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  const invoiceDraft: Invoice = {
    id: "preview",
    number: "PREVIEW",
    customer: customerName.trim() || null,
    customerPhone,
    currencyCode: currencyCode ?? "USD",
    shopName: currentShop?.name,
    shopTimezone: currentShop?.timezone,
    logoUrl: currentShop?.logo_url,
    showLogo: currentShop?.show_logo_in_printed_invoice !== false,
    showDeviceCompletionStatus: currentShop?.show_device_completion_status === true,
    shopAddress: formatShopAddress(currentShop?.address),
    shopContact: currentShop?.contact_info,
    deliveryName: deliveries.find((item) => item.id === deliveryId)?.name,
    deliveryContact: deliveries.find((item) => item.id === deliveryId)?.contact_info,
    deliveryFee: Number(deliveryFee || 0),
    deliveryPaymentStatus: effectiveDeliveryPaymentStatus,
    note,
    paymentType: selectedPaymentType?.name ?? "Cash",
    footerNote:
      currentShop?.footer_note ||
      (typeof window !== "undefined" && currentShop
        ? (localStorage.getItem(`bc.printer.footerNote.${currentShop.id}`) ?? "")
        : ""),
    receiptNote: currentShop?.receipt_note,
    taxLabel: currentShop?.tax_label,
    createdAt: new Date().toISOString(),
    status: "Pending",
    subtotal: Number(quote?.subtotal ?? subtotal),
    discount: Number(quote?.discount_total ?? 0),
    tax: Number(quote?.tax_total ?? 0),
    total: Number(quote?.grand_total ?? subtotal),
    items: cart.map((row) => ({
      name: saleName(row.item),
      quantity: row.quantity,
      price: Number(row.item.price ?? 0),
    })),
  };

  return (
    <div className="pos-page">
      <Modal
        open={barcodeMatches.length > 1}
        title="Choose a matching variant"
        description="This barcode belongs to more than one sellable variant."
        onClose={() => setBarcodeMatches([])}
      >
        <div className="modal-list">
          {barcodeMatches.map((item) => (
            <button
              type="button"
              className="stock-product-row"
              key={`${item.id}-${item.stock_asset_id ?? "variant"}`}
              onClick={() => {
                add(item);
                setBarcodeMatches([]);
                setQuery("");
              }}
            >
              <span className="stock-product-icon">
                <Icon name="box" size={18} />
              </span>
              <span className="stock-product-name">
                <strong>{item.product_name ?? "Product"}</strong>
                <small>
                  {item.name} · SKU {item.sku}
                </small>
              </span>
              <span className="stock-product-balance">
                <strong>{formatMoney(item.price, currencyCode)}</strong>
              </span>
            </button>
          ))}
        </div>
      </Modal>
      <section className="pos-catalog">
        <header className="page-header pos-header">
          <div>
            <h1>{t("nav.pos", "Point of sale")}</h1>
            {/* <h1>{t("pos.new_sale", "New sale")}</h1> */}
            {/* <p className="page-description">
              {t("pos.description", "Ring up sales, scan barcodes, and process customer checkouts")}
            </p> */}
          </div>
          <div className="page-actions pos-header-actions">
            <Badge tone={currentShop ? "success" : "warning"}>
              {currentShop?.name ?? t("nav.no_shop_selected", "Select a shop")}
            </Badge>
            <div className="pos-mobile-actions">
              <Button
                variant="secondary"
                icon="users"
                disabled={busy || !currentShop}
                onClick={() => setDetailsOpen(true)}
              >
                {t("common.details", "Details")}
              </Button>
              <Button
                variant="secondary"
                icon="receipt"
                disabled={!cart.length || busy || !currentShop}
                onClick={previewInvoice}
              >
                {t("invoices.print_invoice", "Print slip")}
              </Button>
            </div>
          </div>
        </header>
        <div className="pos-search-row">
          <BarcodeScanner
            value={query}
            onChange={setQuery}
            onScan={(code) => void lookupBarcode(code)}
            placeholder="Search or scan barcode"
          />
          <select
            aria-label={t("pos.filter_category", "Filter by category")}
            value={activeCategoryId}
            onChange={(event) => setCategoryId(event.target.value)}
          >
            <option value="">{t("pos.all_categories", "All categories")}</option>
            {categoryOptions.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </div>
        <div className="pos-search legacy-search">
          <Icon name="search" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={
              simple ? "Search products or scan barcode…" : "Search products, SKU or scan barcode…"
            }
            autoFocus
          />
        </div>
        {catalog.loading ? (
          <Loading />
        ) : catalog.error ? (
          <EmptyState title="Catalog unavailable" message={catalog.error} />
        ) : visible.length === 0 ? (
          <EmptyState
            title="No matching products"
            message="Try another search or add products to the catalog."
          />
        ) : (
          <div className="product-grid">
            {visible.map((item) => {
              const displayName = saleName(item);
              const quantity = quantityInCart(item);
              const atStockLimit = item.is_stock_tracked && quantity >= availableQuantity(item);
              return (
                <article className="product-tile" key={`${item.id}:${item.stock_asset_id ?? ""}`}>
                  <button
                    type="button"
                    className="product-tile-main"
                    aria-label={`Add ${displayName} to cart`}
                    disabled={
                      item.has_price === false ||
                      (item.is_stock_tracked && availableQuantity(item) <= 0)
                    }
                    onClick={() => add(item)}
                  >
                    <span className="product-tile-head">
                      <span className="product-tile-icon">
                        <Icon name="box" />
                      </span>
                      {Boolean(item.category_names?.length) && (
                        <small>{item.category_names!.join(", ")}</small>
                      )}
                    </span>
                    <div>
                      <strong>{simple ? displayName : (item.product_name ?? item.name)}</strong>
                      {!simple && item.product_name && item.product_name !== item.name && (
                        <small>{item.name}</small>
                      )}
                      <p className="product-tile-stock">
                        {!simple && <>{item.sku} · </>}
                        {availableQuantity(item).toLocaleString()} available stock
                      </p>
                    </div>
                    <b>
                      {item.has_price === false
                        ? "No price yet"
                        : formatMoney(item.price, currencyCode)}
                    </b>
                  </button>
                  <div className="mobile-product-quantity">
                    <button
                      type="button"
                      aria-label={`Decrease ${displayName} quantity`}
                      disabled={quantity === 0}
                      onClick={() => changeQuantity(item.id, -1, item.stock_asset_id)}
                    >
                      −
                    </button>
                    <output aria-label={`${displayName} quantity in cart`}>{quantity}</output>
                    <button
                      type="button"
                      aria-label={`Increase ${displayName} quantity`}
                      disabled={atStockLimit || item.has_price === false}
                      onClick={() => add(item)}
                    >
                      +
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
      <aside className={`cart-panel ${mobileCartOpen ? "mobile-open" : ""}`}>
        <button
          type="button"
          className="mobile-cart-toggle"
          aria-expanded={mobileCartOpen}
          aria-controls="current-order-panel"
          onClick={() => setMobileCartOpen((open) => !open)}
        >
          <span className="mobile-cart-toggle-icon">
            <Icon name={mobileCartOpen ? "close" : "cart"} size={18} />
          </span>
          <span>
            <strong>
              {mobileCartOpen
                ? t("common.close", "Close current order")
                : t("pos.cart", "View current order")}
            </strong>
            <small>
              {t("pos.items_count", { count: cart.reduce((sum, row) => sum + row.quantity, 0) })}
            </small>
          </span>
          <b>{formatMoney(quote?.grand_total ?? subtotal, currencyCode)}</b>
        </button>
        <div id="current-order-panel" className="cart-panel-content">
          <div className="cart-head">
            <div>
              <p className="eyebrow">{t("pos.title", "Sale details")}</p>
              <h2>{t("pos.cart", "Current order")}</h2>
            </div>
            <div className="cart-head-meta">
              <span>
                {t("pos.items_count", { count: cart.reduce((sum, row) => sum + row.quantity, 0) })}
              </span>
              {cart.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    startNextSale();
                    setError("");
                  }}
                >
                  {t("pos.clear_cart", "Clear order")}
                </button>
              )}
            </div>
          </div>
          <HeldOrders
            scope={offline.scope}
            shopId={currentShop?.id ?? ""}
            current={{
              items: cart.reduce((sum, row) => sum + row.quantity, 0),
              label: customerName.trim(),
              draft: {
                cart,
                customerName,
                customerPhone,
                deliveryId,
                deliveryFee,
                deliveryPaymentStatus: effectiveDeliveryPaymentStatus,
                manualPromotion,
                note,
                paymentType,
                promotionId,
              },
            }}
            onHeld={() => {
              startNextSale();
              setError("");
            }}
            onResume={(draft) => {
              startNextSale();
              setCart(draft.cart);
              setCustomerName(draft.customerName);
              setCustomerPhone(draft.customerPhone);
              setDeliveryId(draft.deliveryId);
              setDeliveryFee(draft.deliveryFee);
              setDeliveryPaymentStatus(draft.deliveryPaymentStatus);
              setManualPromotion(draft.manualPromotion);
              setNote(draft.note);
              setPaymentType(draft.paymentType);
              setPromotionId(draft.promotionId);
            }}
          />
          <div className="cart-lines">
            {cart.length === 0 ? (
              <EmptyState
                icon="cart"
                title={t("pos.empty_cart_title", "Cart is empty")}
                message={t("pos.empty_cart_message", "Tap a product to add it to this sale.")}
              />
            ) : (
              cart.map((row) => (
                <div className="cart-line" key={`${row.item.id}:${row.item.stock_asset_id ?? ""}`}>
                  <span className="cart-product">
                    <Icon name="box" size={16} />
                  </span>
                  <div>
                    <strong>{saleName(row.item)}</strong>
                    <small>{formatMoney(row.item.price, currencyCode)}</small>
                    <div className="qty">
                      <button
                        type="button"
                        onClick={() => changeQuantity(row.item.id, -1, row.item.stock_asset_id)}
                      >
                        −
                      </button>
                      <span>{row.quantity}</span>
                      <button
                        type="button"
                        disabled={
                          row.item.is_stock_tracked && row.quantity >= availableQuantity(row.item)
                        }
                        onClick={() => changeQuantity(row.item.id, 1, row.item.stock_asset_id)}
                      >
                        +
                      </button>
                    </div>
                  </div>
                  <div className="cart-line-total">
                    <b>{formatMoney(Number(row.item.price ?? 0) * row.quantity, currencyCode)}</b>
                    <small>{row.quantity} × item</small>
                  </div>
                </div>
              ))
            )}
          </div>
          <div className="cart-totals">
            <div className="cart-actions">
              <Button
                variant="secondary"
                icon="users"
                disabled={busy || !currentShop}
                onClick={() => setDetailsOpen(true)}
              >
                {t("common.details", "Add more detail")}
              </Button>
              <Button
                variant="secondary"
                icon="receipt"
                disabled={!cart.length || busy || !currentShop}
                onClick={previewInvoice}
              >
                {t("invoices.print_invoice", "Preview invoice")}
              </Button>
            </div>
            <div>
              <span>{t("pos.subtotal_amount", "Catalog subtotal")}</span>
              <strong>{formatMoney(subtotal, currencyCode)}</strong>
            </div>
            {quote && Number(quote.discount_total) > 0 && (
              <div className="discount">
                <span>
                  {promotion?.name ?? t("pos.item_discount", "Promotion")}{" "}
                  {t("pos.item_discount", "discount")}
                </span>
                <strong>−{formatMoney(quote.discount_total, currencyCode)}</strong>
              </div>
            )}
            <div className="grand-total">
              <span>{t("pos.total_amount", "Order total")}</span>
              <strong>{formatMoney(quote?.grand_total ?? subtotal, currencyCode)}</strong>
            </div>
            {quote && Number(quote.tax_total) > 0 && (
              <div>
                <span>{t("pos.tax_amount", "Tax")}</span>
                <strong>{formatMoney(quote.tax_total, currencyCode)}</strong>
              </div>
            )}
            {quote && Number(deliveryFee) > 0 && (
              <>
                <div>
                  <span>
                    Delivery fee ·{" "}
                    {effectiveDeliveryPaymentStatus === "COMPLETE" ? "Complete" : "Un-paid"}
                  </span>
                  <strong>{formatMoney(deliveryFee, currencyCode)}</strong>
                </div>
                <div>
                  <span>Collect at checkout</span>
                  <strong>
                    {formatMoney(
                      (
                        Number(quote.grand_total) -
                        (effectiveDeliveryPaymentStatus === "UN_PAID" ? Number(deliveryFee) : 0)
                      ).toFixed(2),
                      currencyCode,
                    )}
                  </strong>
                </div>
                <div>
                  <span>Delivery outstanding</span>
                  <strong>
                    {formatMoney(
                      effectiveDeliveryPaymentStatus === "UN_PAID" ? deliveryFee : "0",
                      currencyCode,
                    )}
                  </strong>
                </div>
              </>
            )}
            {error && <div className="form-error">{error}</div>}
            <Button
              disabled={!cart.length || subtotal <= 0 || busy || !currentShop}
              onClick={() => void openCheckout()}
            >
              {busy
                ? t("common.loading", "Preparing…")
                : t(
                    "pos.checkout_button",
                    { amount: formatMoney(quote?.grand_total ?? subtotal, currencyCode) },
                    "Checkout",
                  )}
            </Button>
          </div>
        </div>
      </aside>
      <Modal
        open={detailsOpen}
        onClose={() => setDetailsOpen(false)}
        title="Add more detail"
        description="Optional information to include with this sale."
      >
        <div className="order-details-form">
          <div className="order-details-section">
            <p className="eyebrow">Customer</p>
            <div className="order-details-grid">
              <label>
                <span>Name</span>
                <input
                  value={customerName}
                  onChange={(event) => setCustomerName(event.target.value)}
                />
              </label>
              <label>
                <span>Phone</span>
                <input
                  value={customerPhone}
                  onChange={(event) => setCustomerPhone(event.target.value)}
                  placeholder="Optional"
                />
              </label>
            </div>
          </div>
          <div className="order-details-section">
            <p className="eyebrow">Fulfilment & payment</p>
            <div className="order-details-grid">
              <label>
                <span>Delivery</span>
                <select value={deliveryId} onChange={(event) => setDeliveryId(event.target.value)}>
                  <option value="">No delivery name</option>
                  {deliveries.map((item) => (
                    <option value={item.id} key={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Delivery fee</span>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={deliveryFee}
                  onChange={(event) => {
                    setDeliveryFee(event.target.value);
                    setQuote(null);
                  }}
                  placeholder="0.00"
                />
              </label>
              <label>
                <span>Delivery payment status</span>
                <select
                  value={effectiveDeliveryPaymentStatus}
                  disabled={Boolean(currentShop?.delivery_payment_status_auto_complete)}
                  onChange={(event) =>
                    setDeliveryPaymentStatus(event.target.value as DeliveryPaymentStatus)
                  }
                >
                  <option value="UN_PAID">Un-paid</option>
                  <option value="COMPLETE">Complete</option>
                </select>
                {currentShop?.delivery_payment_status_auto_complete && (
                  <small>Auto-complete is on for this shop.</small>
                )}
              </label>
              <label>
                <span>Payment type</span>
                <select
                  value={selectedPaymentTypeId}
                  onChange={(event) => setPaymentType(event.target.value)}
                >
                  {usablePaymentTypes.map((item) => (
                    <option value={item.id} key={item.id}>
                      {item.name} · {item.category_code}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>
          <div className="order-details-section">
            <p className="eyebrow">Adjustments</p>
            <div className="order-details-grid">
              <label>
                <span>Promotion</span>
                <select
                  value={promotionId}
                  onChange={(event) => void applyPromotion(event.target.value)}
                >
                  <option value="">No promotion</option>
                  {promotions.data.map((item) => (
                    <option value={item.id} key={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Manual promotion</span>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  max={subtotal.toFixed(2)}
                  value={manualPromotion}
                  onChange={(event) => {
                    setManualPromotion(event.target.value);
                    setQuote(null);
                  }}
                  placeholder="0.00"
                />
              </label>
              <label className="field-wide">
                <span>Additional note</span>
                <textarea
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  placeholder="Add a note to this order"
                  rows={3}
                />
              </label>
            </div>
          </div>
          <Button
            onClick={() => {
              setDetailsOpen(false);
              if (cart.length)
                void requestQuote()
                  .then(setQuote)
                  .catch((reason) =>
                    setError(
                      reason instanceof Error
                        ? reason.message
                        : "Unable to calculate checkout total.",
                    ),
                  );
            }}
          >
            Done
          </Button>
        </div>
      </Modal>
      <Modal
        open={false}
        onClose={() => undefined}
        title="Take payment"
        description="This amount is confirmed from current prices and promotion rules."
      >
        <div className="payment-total">
          <small>Amount due</small>
          <strong>{formatMoney(quote?.grand_total, currencyCode)}</strong>
        </div>
        {quote && Number(quote.discount_total) > 0 && (
          <div className="notice">
            {promotion?.name}: <strong>−{formatMoney(quote.discount_total, currencyCode)}</strong>
          </div>
        )}
        {error && <div className="form-error">{error}</div>}
        <div className="payment-methods">
          <button
            type="button"
            disabled={busy || !quote}
            onClick={() => pay(selectedPaymentTypeId)}
          >
            <span>{currencyLabel(currencyCode)}</span>
            <strong>Cash</strong>
            <small>Record a cash payment</small>
          </button>
          <button
            type="button"
            disabled={busy || !quote}
            onClick={() => {
              setPaymentType("CARD");
              void pay("CARD");
            }}
          >
            <span>□</span>
            <strong>Card</strong>
            <small>External card terminal</small>
          </button>
          <button
            type="button"
            disabled={busy || !quote}
            onClick={() => {
              setPaymentType("QR");
              void pay("QR");
            }}
          >
            <span>⌗</span>
            <strong>QR payment</strong>
            <small>Scan-to-pay transfer</small>
          </button>
        </div>
      </Modal>
      <Modal
        open={invoicePreview}
        onClose={() => setInvoicePreview(false)}
        title="Invoice preview"
        description="This is how the invoice will appear after checkout."
      >
        <div className="invoice-preview-body">
          <InvoiceReceipt invoice={invoiceDraft} />
        </div>
      </Modal>
      <Modal
        open={Boolean(provisionalReceipt)}
        onClose={() => setProvisionalReceipt(null)}
        title={
          usingFullyOfflineNativeDatabase()
            ? "Local checkout receipt"
            : "Provisional offline receipt"
        }
        description={
          usingFullyOfflineNativeDatabase()
            ? "Saved in this device's database. Fully offline operation does not synchronize."
            : "Saved on this device. It is sent to the server when the connection returns, and then gets its invoice number."
        }
      >
        {provisionalReceipt && (
          <div className="invoice-preview-body">
            <InvoiceReceipt
              invoice={{
                id: provisionalReceipt.provisional_id,
                number: provisionalReceipt.order_number ?? "PENDING SYNCHRONIZATION",
                customer: provisionalReceipt.customer_name ?? null,
                customerPhone: provisionalReceipt.customer_phone,
                currencyCode: provisionalReceipt.snapshot.currency_code,
                shopName: currentShop?.name,
                logoUrl: currentShop?.logo_url,
                showLogo: currentShop?.show_logo_in_printed_invoice !== false,
                showDeviceCompletionStatus: currentShop?.show_device_completion_status === true,
                shopTimezone: currentShop?.timezone,
                deliveryName: provisionalReceipt.delivery?.name,
                deliveryContact: provisionalReceipt.delivery?.contact_info,
                deliveryFee: Number(provisionalReceipt.delivery_fee ?? 0),
                deliveryPaymentStatus: provisionalReceipt.delivery_payment_status,
                note: provisionalReceipt.note,
                paymentType: `${provisionalReceipt.payment.method} · ${provisionalReceipt.payment.status.replaceAll("_", " ")}`,
                createdAt: provisionalReceipt.saved_at,
                status: provisionalReceipt.payment.status === "CAPTURED" ? "Paid" : "Pending",
                subtotal: Number(provisionalReceipt.snapshot.subtotal),
                discount: Number(provisionalReceipt.snapshot.discount_total),
                tax: Number(provisionalReceipt.snapshot.tax_total),
                total: Number(provisionalReceipt.snapshot.grand_total),
                items: provisionalReceipt.line_snapshots.map((line) => ({
                  name: simple ? line.product_name : `${line.product_name} · ${line.variant_name}`,
                  quantity: Number(line.quantity),
                  price: Number(line.unit_price),
                })),
              }}
            />
          </div>
        )}
      </Modal>
      {savedCheckouts.length > 0 && (
        <section className="card provisional-checkouts">
          <div className="card-head">
            <div>
              <p className="eyebrow">This device</p>
              <h2>Offline checkouts</h2>
            </div>
            <Badge
              tone={
                savedCheckouts.some(
                  (item) =>
                    item.operationStatus === "REJECTED" || item.operationStatus === "CONFLICT",
                )
                  ? "warning"
                  : "neutral"
              }
            >
              {savedCheckouts.length} saved
            </Badge>
          </div>
          {savedCheckouts.map((item) => (
            <article className="sync-operation-list" key={item.entityId}>
              <button
                type="button"
                className="row-action"
                onClick={() => {
                  const payload = item.payload as unknown as OfflineCheckoutProjection;
                  if (payload.line_snapshots) setProvisionalReceipt(payload);
                }}
              >
                <strong>{item.entityId.slice(0, 8)}</strong> ·{" "}
                <StatusBadge status={item.operationStatus} />
              </button>
              {item.lastError && <small className="sync-status-error">{item.lastError}</small>}
              {Boolean(item.serverPayload?.review_required) && (
                <small>
                  Server totals or delivery payment defaults differ. Review the authoritative quote
                  in the synchronization panel before taking corrective action.
                </small>
              )}
              {(() => {
                const canonical = (item.payload.canonical_order ?? null) as {
                  id?: string;
                  order_number?: string;
                } | null;
                return canonical?.id ? (
                  <button
                    type="button"
                    className="button button-secondary"
                    onClick={() => router.push(`/transaction-history?invoice=${canonical.id}`)}
                  >
                    Open {canonical.order_number ?? "invoice"}
                  </button>
                ) : null;
              })()}
            </article>
          ))}
        </section>
      )}
    </div>
  );
}
