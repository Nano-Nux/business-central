import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { dateOnlyInZone } from "./date-time";
import { clearOfflineScope, listOperations } from "./offline-db";
import { deferredRequestFromPayload } from "./offline-deferred";
import { queueRepairTicketCreate } from "./offline-repairs";
import type { RepairOrder } from "./types";

const scope = {
  merchantId: "00000000-0000-0000-0000-000000000021",
  membershipId: "00000000-0000-0000-0000-000000000022",
};
const shopID = "00000000-0000-0000-0000-000000000023";

beforeEach(async () => {
  await clearOfflineScope(scope).catch(() => undefined);
});

async function queue(receivedAt: string, timezone: string | undefined, item: object) {
  const projection = {
    id: crypto.randomUUID(),
    shop_id: shopID,
    service_order_id: "offline-service-order",
    device_id: "offline-device",
    order_number: "REP-DATE",
    status: "RECEIVED",
    issue_description: "Screen",
    received_at: receivedAt,
    deposit_paid: "0",
    payment_status: "UNPAID",
    labor_fee: "0",
    additional_fee: "0",
    tax_amount: "0",
    total_cost: "0",
  } satisfies RepairOrder;
  const body = {
    shop_id: shopID,
    work_items: [{ device: { device_type: "PHONE" }, issue_description: "Screen", ...item }],
  };
  return queueRepairTicketCreate(scope, shopID, body, projection, { timezone });
}

describe("offline repair waiting dates", () => {
  it.each([
    ["ahead of UTC, early morning", "2026-03-01T20:00:00Z", "Asia/Yangon", "2026-03-02"],
    ["ahead of UTC, Thailand", "2026-03-01T20:00:00Z", "Asia/Bangkok", "2026-03-02"],
    ["behind UTC, evening", "2026-03-02T02:00:00Z", "America/Los_Angeles", "2026-03-01"],
    ["no shop zone", "2026-03-01T20:00:00Z", undefined, "2026-03-01"],
    ["unknown shop zone", "2026-03-01T20:00:00Z", "Not/AZone", "2026-03-01"],
  ])("starts on the shop's day: %s", async (_, receivedAt, timezone, start) => {
    const { projectedRepair } = await queue(receivedAt, timezone, { waiting_days: 0 });
    expect(projectedRepair.work_items?.[0]).toMatchObject({
      waiting_start_date: start,
      waiting_end_date: start,
      waiting_days: 0,
    });
    const [operation] = await listOperations(scope);
    expect(deferredRequestFromPayload(operation.payload)?.body).toMatchObject({
      received_at: receivedAt,
    });
  });

  it("counts from the day the form showed when it was left open past midnight", async () => {
    const { projectedRepair } = await queue("2026-03-02T00:05:00Z", "UTC", {
      waiting_days: 0,
      waiting_end_date: "2026-03-01",
    });
    expect(projectedRepair).toMatchObject({
      waiting_start_date: "2026-03-01",
      waiting_end_date: "2026-03-01",
      waiting_days: 0,
    });
  });

  it("does not fail on an unreadable instant or zone", () => {
    expect(dateOnlyInZone("nonsense", "Asia/Yangon")).toBe("");
    expect(dateOnlyInZone("2026-03-01T20:00:00Z", "  ")).toBe("2026-03-01");
  });
});
