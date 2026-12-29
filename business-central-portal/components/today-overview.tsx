"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Icon } from "@/components/icons";
import { EmptyState, Loading, StatCard } from "@/components/ui";
import { useAuth } from "@/lib/auth";
import type { RepairOrder } from "@/lib/types";
import { useShop } from "@/lib/shop";
import { formatMoney, formatQuantity } from "@/lib/currency";
import { cachedApi } from "@/lib/offline-resource";

type Summary = {
  order_count: number;
  item_quantity: string;
  net_sales: string;
  refunds?: string;
  gross_profit?: string;
  gross_margin_percent?: string;
};
type Day = { day: string; net_sales: string };

export function TodayOverview() {
  const { user, merchant, can } = useAuth();
  const { currentShop } = useShop();
  const [summary, setSummary] = useState<Summary | null>(null);
  const [days, setDays] = useState<Day[]>([]);
  const [repairs, setRepairs] = useState<RepairOrder[]>([]);
  const [error, setError] = useState("");
  const [cachedAt, setCachedAt] = useState<string | null>(null);
  const scope = useMemo(
    () => (user ? { merchantId: user.merchant_id, membershipId: user.membership_id } : null),
    [user],
  );
  useEffect(() => {
    let active = true;
    if (!scope || !currentShop) return;
    const now = new Date();
    const from = new Date(now);
    from.setHours(0, 0, 0, 0);
    const weekFrom = new Date(from);
    weekFrom.setDate(weekFrom.getDate() - 6);
    const shop = currentShop ? `&shop_id=${encodeURIComponent(currentShop.id)}` : "";
    const today = `?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(now.toISOString())}${shop}`;
    const cachePrefix = `dashboard:${currentShop?.id ?? "all"}`;
    Promise.all([
      cachedApi<Summary>(scope, `/reports/sales-summary${today}`, `${cachePrefix}:today`),
      cachedApi<Day[]>(
        scope,
        `/reports/sales-by-day?from=${encodeURIComponent(weekFrom.toISOString())}&to=${encodeURIComponent(now.toISOString())}${shop}&page_index=0&page_size=7`,
        `${cachePrefix}:seven-days`,
      ),
      currentShop?.module_codes?.includes("repair")
        ? cachedApi<RepairOrder[]>(
            scope,
            `/repairs/orders?page_index=0&page_size=100&filter=shop_id:${encodeURIComponent(currentShop.id)}`,
            `${cachePrefix}:repairs`,
          )
        : Promise.resolve({ data: [] as RepairOrder[], cachedAt: null }),
    ])
      .then(([nextSummary, nextDays, nextRepairs]) => {
        if (!active) return;
        setSummary(nextSummary.data);
        setDays(nextDays.data);
        setRepairs(nextRepairs.data);
        setCachedAt(
          [nextSummary.cachedAt, nextDays.cachedAt, nextRepairs.cachedAt]
            .filter((value): value is string => Boolean(value))
            .sort()
            .at(0) ?? null,
        );
        setError("");
      })
      .catch((reason) => {
        if (active)
          setError(reason instanceof Error ? reason.message : "Today's overview could not load.");
      });
    return () => {
      active = false;
    };
  }, [currentShop, scope]);
  const money = (value?: string) => formatMoney(value, merchant?.default_currency_code, 0);
  const maximum = Math.max(...days.map((day) => Number(day.net_sales)), 1);
  const activeRepairs = repairs.filter(
    (repair) => !["COMPLETED", "REFUNDED"].includes(repair.status),
  );

  return (
    <section aria-label="Today overview" className="today-overview">
      <div className="card-head">
        <div>
          <h2>Today</h2>
          <p>Current activity at {currentShop?.name ?? "your selected shop"}</p>
        </div>
        {can("tenant.write") && (
          <Link href="/pos" className="button button-secondary">
            <Icon name="cart" size={18} /> Open POS
          </Link>
        )}
      </div>
      {error && (
        <div className="form-error">
          <Icon name="close" size={16} />
          {error}
        </div>
      )}
      {cachedAt && (
        <p className="offline-snapshot-notice" role="status">
          Offline snapshot saved{" "}
          {new Intl.DateTimeFormat("en", {
            dateStyle: "medium",
            timeStyle: "short",
          }).format(new Date(cachedAt))}
        </p>
      )}
      {!summary && !error && <Loading />}
      {summary && (
        <section className="stats-grid">
          <StatCard
            label="Net sales today"
            value={money(summary?.net_sales)}
            note={
              Number(summary?.refunds ?? 0) > 0
                ? `Before ${money(summary?.refunds)} in refunds`
                : `${summary?.order_count ?? 0} completed orders`
            }
            icon="chart"
            tone="mint"
          />
          <StatCard
            label="Orders"
            value={String(summary?.order_count ?? 0)}
            note={`${formatQuantity(summary?.item_quantity)} items sold`}
            icon="receipt"
            tone="blue"
          />
          {summary.gross_profit !== undefined && (
            <StatCard
              label="Gross profit"
              value={money(summary?.gross_profit)}
              note={`${summary?.gross_margin_percent ?? "0"}% margin`}
              icon="tag"
              tone="amber"
            />
          )}
          {currentShop?.module_codes?.includes("repair") && (
            <StatCard
              label="Repairs in progress"
              value={String(activeRepairs.length)}
              note={`${repairs.length} total repair tickets`}
              icon="repair"
              tone="purple"
            />
          )}
        </section>
      )}
      {summary && (
        <section className="grid-2">
          <article className="card">
            <div className="card-head">
              <div>
                <h2>Sales rhythm</h2>
                <p>Your last seven trading days</p>
              </div>
            </div>
            {days.length === 0 ? (
              <EmptyState
                icon="chart"
                title="No sales in the last seven days"
                message="Completed POS orders will build this chart."
              />
            ) : (
              <div className="chart-wrap">
                {days.map((day, index) => (
                  <div
                    className={`chart-col ${index === days.length - 1 ? "active" : ""}`}
                    key={day.day}
                  >
                    <i
                      style={{
                        height: `${Math.max(3, (Number(day.net_sales) / maximum) * 88)}%`,
                      }}
                    />
                    <span>
                      {new Intl.DateTimeFormat("en", { weekday: "short" }).format(
                        new Date(day.day),
                      )}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </article>
          <article className="card">
            <div className="card-head">
              <div>
                <h2>Right now</h2>
                <p>Live tenant data</p>
              </div>
            </div>
            <div className="activity-list">
              <div className="activity">
                <span className="activity-icon">
                  <Icon name="cart" size={16} />
                </span>
                <div>
                  <strong>{summary?.order_count ?? 0} sales completed</strong>
                  <small>{money(summary?.net_sales)} in net sales today</small>
                  {Number(summary?.refunds ?? 0) > 0 && (
                    <small>{money(summary?.refunds)} refunded today</small>
                  )}
                </div>
                <strong>Today</strong>
              </div>
              <div className="activity">
                <span className="activity-icon">
                  <Icon name="package" size={16} />
                </span>
                <div>
                  <strong>Inventory ledger</strong>
                  <small>Review receipts, sales and adjustments</small>
                </div>
                <Link
                  className="text-link"
                  href={
                    merchant?.pos_complexity_level === "NANO"
                      ? "/products-and-storage"
                      : "/stock-history"
                  }
                >
                  View
                </Link>
              </div>
              {currentShop?.module_codes?.includes("repair") && can("tenant.write") && (
                <div className="activity">
                  <span className="activity-icon">
                    <Icon name="repair" size={16} />
                  </span>
                  <div>
                    <strong>{activeRepairs.length} active repairs</strong>
                    <small>
                      {activeRepairs.filter((repair) => repair.status.includes("WAIT")).length}{" "}
                      waiting
                    </small>
                  </div>
                  <Link className="text-link" href="/repairs">
                    Open
                  </Link>
                </div>
              )}
            </div>
          </article>
        </section>
      )}
    </section>
  );
}
