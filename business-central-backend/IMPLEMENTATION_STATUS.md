# Backend Implementation Status

Last reviewed: 2026-08-27

## Current state

- Merchant-scoped payment-type CRUD provides fixed CASH, ONLINE, and DIGITAL categories, default Cash provisioning, tenant-safe order/payment references, and shared POS/repair validation. DIGITAL capture is deliberately reserved for future improvement.

- Repair work items persist ordered multi-value issues and optional conditions while retaining `issue_description` as the first-item compatibility alias. Merchant owners manage unique ISSUE and CONDITION presets per shop through tenant-safe CRUD endpoints; ticket creation and work-item updates automatically persist any newly entered issues and conditions as shop presets if not already present. Invoice and synchronization projections preserve the arrays.
- Repair work items persist automatic waiting start dates and canonical waiting end dates. Requests accept either `waiting_days` or `waiting_end_date`; responses and invoices derive both forms plus the whole-ticket range without duplicate ticket-level columns.

- Repair billing supports catalog labor fees, shop-scoped tax inclusion/rates, repair payment states, notes, and calculated labor/tax/total fields. Repair orders use `total_cost` as their sole cost field.

- Repair ticket billing edits are available to merchant owners through `PATCH /api/v1/repairs/orders/{id}/billing`. Catalog services, labor overrides, per-device prices, and service promotions are recalculated atomically while replacement-part order lines remain intact. The compatibility field and database column remain `additional_fee`. Deposit/final payment and refund records remain canonical; the edit page uses those endpoints rather than overwriting payment status.

- Go module configuration exists.
- `schema.sql` contains the canonical multi-tenant database design.
- The schema contains commerce, service, repair, accounting, synchronization, and optional vertical capabilities.
- Repair is modeled as a specialized service: `repair_orders.service_order_id` remains the ticket-level billing/lifecycle record, while migration `0024_service_work_items_and_forms` adds repeatable `service_order_work_items` and `repair_work_item_devices` rows for device-specific intake data.
- Service work can connect to canonical orders through `service_orders.order_id` with `orders.channel = 'SERVICE'`.
- Payments and refunds remain attached to canonical orders.
- Service billing remains attached to `service_order_billings`.
- Health, authentication, authorization, platform-admin bootstrap, merchant provisioning, and user membership CRUD APIs are implemented; OpenAPI documentation is available at `docs/openapi.yaml` with a local Swagger UI viewer at `docs/index.html`.
- Platform-admin merchant listing and activation/deactivation APIs are implemented. Inactive merchants are rejected during login, refresh, and access-token session validation without deleting the merchant or its memberships.
- Merchant creation now has seeded USD, THB, EUR, and GBP currencies through migration `0004_seed_reference_currencies`; platform administrators can manage platform-wide currencies through `/api/v1/admin/currencies`, while supported currencies remain publicly listable through `/api/v1/currencies`.
- User membership management supports backend role assignment plus active/inactive restoration. DELETE remains a soft deactivation to preserve identity and audit history.
- Merchant role management supports platform-admin create, read, update, and delete operations plus permission-catalogue assignment. System role codes cannot change and system roles cannot be deleted.
- Startup first-admin bootstrap is implemented: when `ADMIN_EMAIL` and `ADMIN_PASSWORD` are configured, the backend creates a platform administrator only if `user_identities` is empty; otherwise it logs that bootstrap was skipped. `PLATFORM_ADMIN_*` remains supported as a legacy explicit bootstrap.
- The backend now uses context-first DDD + Hexagonal packages: each of `internal/auth`, `internal/catalog`, `internal/pos`, `internal/operations`, `internal/reports`, and `internal/services` owns `domain`, `application`, `ports`, and inbound/outbound adapters; global HTTP composition is under `internal/adapters/inbound/http`, with dependency composition in `cmd/server/main.go`.
- Catalog, POS, pricing, promotion, and inventory use cases apply domain validation before calling outbound ports. Product create/update saves hierarchical category selections atomically and product reads expose assignment IDs/names for portal editing. Domain tests cover product defaults, variant invariants, POS session transitions, pricing normalization, and inventory command requirements.
- Product pricing now has one canonical row per merchant price list and sellable variant. Direct upserts update that row, synchronization rejects duplicate creates, and migration `0027_one_price_per_variant` enforces the invariant in PostgreSQL.
- Merchant POS complexity is stored canonically as NANO, MINI, SIMPLE, or COMPLEX; new merchants default to NANO. Migration `0022_pos_complexity_level` `0042_pos_mini_mode`, and `0053_pos_nano_mode` enforce this level. In MINI mode, a default unit 'Pcs' ('PCS') without decimals and a 'RETAIL' price list are provisioned automatically if absent. Product creation defaults to PHYSICAL, combines direct original price (cost on standard variant) and sell price (in default retail price list), and hides standalone unit and pricing pages. Direct stock-in automatically falls back to product original cost, stock barcodes are hidden, and repair operations are consolidated under a unified Repair Hub.
- Merchant pricing model is recorded canonically in `merchants.business_central_pricing_model` as `starter`, `growth`, `professional`, or `enterprise` (defaulting to `starter`). Migration `0043_business_central_pricing_model` enforces this check constraint and backfills existing production data. It is assigned during merchant account/user provisioning and can be updated by platform administrators.
- Product deletion treats variants and configuration as aggregate children: unused products, including SIMPLE and MINI products with a managed standard variant, delete atomically; stock or immutable business-history references reject the complete delete and require deactivation.
- Product variant attributes now have merchant-scoped definition/value CRUD APIs, OpenAPI contracts, versioned synchronization entities, and server-side validation/storage for variant `attributes` values. The portal lets merchants configure reusable values and select them from dropdowns during variant creation, including configurable Color/RAM/length-style fields, and queues the same mutations while temporarily offline.
- Products and variants expose ordered multi-image collections. The catalog API accepts direct URLs, normalizes Google Drive sharing URLs, and sends validated direct uploads to a configured SeaweedFS filer before persisting the public URL. Image mutations are currently online-only.
- Reports and sales analysis use canonical orders, refunds, and FIFO inventory cost allocations. `sales-summary` and `profit-summary` expose profit metrics; `sales-by-day` and `top-products` expose paginated analysis.
- Financial reports apply the selected shop to all canonical order channels, including SERVICE/repair orders through `service_orders.shop_id`. `/api/v1/transaction-history` combines shop-scoped stock events, canonical orders from every channel, successful refunds, and repair deposit/final checkout payments without adding a duplicate transaction table; its detail route resolves events to full canonical order lines, FIFO cost/profit, totals, payments, and refunds. Each line exposes `cost_posted` so clients distinguish a legitimate zero cost from an inventory cost that is still pending fulfillment.
- Stock movement detail resolves the immutable movement to product/SKU, units, source and destination locations, current balances, receipt/purchase-order or checkout-order context, and FIFO allocation rows through `/api/v1/inventory/movements/{id}`.
- The view-only Storage projection exposes RETAIL prices to merchant and staff users, scopes staff balances to their assigned shop, reserves weighted original cost/profit for the Merchant role, and supports global search plus partial per-column filters, sorting, and zero-based pagination. Optional product manufacture/expiration dates are preserved through online and synchronized product edits.
- Services and repairs expose merchant-scoped CRUD APIs. Repair orders reference existing service orders and devices, while child records are constrained by their parent route and merchant scope.
- Portal operations add current-merchant settings, shop-scoped POS catalog and reports, direct product stock-in with explicit or API-reused recent original unit cost, receivable purchase-order lines, server-calculated POS quotes, atomic/idempotent sale checkout, canonical invoices, and single-shop staff assignment. Direct and purchase-order stock receipts are idempotent and create canonical FIFO cost layers; the first receipt for a variant still requires an explicit cost.
- Stock conversion migration `0052` adds merchant-scoped variant pack ratios and links applied transformations to rules. The new operation consumes unreserved source stock and FIFO cost, then creates destination stock with cent-preserving output cost tiers in one transaction. Merchant-only rule setup and staff/merchant shop-scoped posting use the same canonical variants in all POS modes. Configured-PostgreSQL end-to-end verification and mobile offline parity remain pending.
- Creating a repair service order also creates its canonical `SERVICE` order. Marking a catalog part `USED` writes the order line, validates any product promotion, and consumes shop inventory in one transaction; completing the repair exposes the pending service invoice.
- Initial repair intake uses one atomic and idempotent `POST /api/v1/repairs/tickets`. Device, canonical/service/repair orders, per-product quantities, authoritative final total, optional payment, and images commit together or roll back together; child POST APIs remain available for later lifecycle changes.
- Multi-device repair intake is backward-compatible: callers may submit `work_items[]` with a stable ID, device, issue, and fee per item; the backend validates every item, creates all devices/work items in the same idempotent transaction, backfills existing tickets as one work item, and returns per-item financial projections. Service/part lines and captured payments are attributed to work items while canonical totals, payments, and refunds remain ticket-owned.
- Service form definitions and values have merchant-scoped CRUD routes under `/api/v1/services/forms`, generic and repair-specific ticket/work-item entity types, form-version increments, stale-version rejection, typed value validation, select-option/range/pattern rules, printable metadata, and tenant-owned entity validation. Repair intake stores validated ticket/work-item fields and returns them in the repair projection; portal rendering, administration, printing, and its PWA outbox preserve the shape. Mobile definition/value synchronization is excluded from this release.
- Repair child records now accept an optional `work_item_id` with tenant-safe parent validation for diagnostics, parts, images, approvals, and warranties; omitted references remain ticket-level, while legacy records are backfilled to their first work item. Work-item status, assignment, device details, issue, notes, and validated fields can be updated through `PATCH /api/v1/repairs/work-items/{id}`. The canonical invoice projection includes all work-item/device details and printable fields.
- Work-item status changes derive the repair parent lifecycle (`RECEIVED`, `IN_PROGRESS`, or `READY_FOR_PICKUP`) and keep the linked service order aligned; explicit terminal parent states remain preserved. Payments remain canonical ticket transactions, with validated work-item allocations and refund-adjusted paid/balance projections; payment state does not gate printing or work-item status.
- Repair tickets may now be completed before the final payment is recorded. Parent completion atomically marks every child work item completed; recording the full final payment also completes the parent, all work items, and the service order, then advances the linked canonical order through legal `PENDING_PAYMENT` -> `CONFIRMED` -> `PROCESSING` -> `FULFILLED` transitions. Work-item update SQL uses explicit PostgreSQL parameter casts to avoid the previous `$3` type-inference 500; online and offline payment paths share the same transition behavior.
- Inventory-backed repair parts recorded as `USED` now advance the canonical service order legally to `CONFIRMED` and post their stock-out movement plus FIFO allocation in the same online or synchronized transaction. Final payment skips already-posted order lines, so it cannot deduct the part twice.
- Atomic repair-ticket intake has a 60-second HTTP request budget because it may create the parent, repeated work items, services, parts, images, and a provisional payment in one transaction. Other service endpoints retain the 15-second request budget.
- Service billings and repair creation accept unscoped promotions. The backend validates service promotion minimums, records canonical order promotions/redemptions, and applies the discount before service billing or repair deposits/final payments; product-scoped promotions remain for product and repair-part lines.
- All collection endpoints accept `query`, `filter`, `page_index`, `page`, and `page_size`; collection metadata reports total records and total pages.
- Temporary-offline synchronization now serves mobile ONLINE and portal PWA
  clients. Optional canonical payload hashes are verified, dependency IDs must
  reference an applied operation on the same tenant-scoped device, reused
  operation IDs must match entity/type/base-version/content, and authoritative
  result payload/version fields make applied/conflicted retries deterministic.
  Migrations through `0026_work_item_financial_allocations` and the OpenAPI
  contract record integrity, repair-draft, shop-scope, and change-type fields.
  Enabled policies are settings, delivery, selected product metadata, repair
  drafts/diagnostics, repeatable repair-ticket aggregate creation, and
  provisional POS checkout; unsupported domains remain explicitly rejected.
- Tenant-scoped `SHOP_SETTINGS` conflicts support explicit, idempotent
  `KEEP_SERVER` and validated `APPLY_CLIENT` resolution. Applying the client
  change allocates a fresh server sequence so every device can pull it.
- `DELIVERY` CREATE/UPDATE/DELETE operations are now a controlled low-risk
  synchronization policy. They require an explicit shop scope, active staff
  assignment, valid payloads, stable client/entity IDs, base-version checks,
  append an ordered change, and reject stale or invalid operations without
  silently overwriting server state.
- `POS_CHECKOUT` reuses the canonical POS transaction with the client operation
  ID as its idempotency key. Active membership/permission/shop scope, prices,
  taxes, promotions, stock, FIFO allocations, audit, payments, numbering, and
  ordered changes commit together. Snapshot differences roll back the attempted
  sale and return a durable review payload. Only cash can be captured; external
  intents require provider authorization.
- Pull changes carry explicit operation type and optional shop scope. Assigned
  staff receive merchant-wide plus assigned-shop changes only, and server/device
  checkpoints advance safely across filtered sequence gaps.
- Normal online writes for shop settings, deliveries, product metadata, repair
  diagnostics, complete repair-ticket intake, and POS orders publish ordered
  changes in their domain transaction. Repair-ticket sync creation validates
  tenant/shop scope, repeatable work items, versioned custom fields, and
  server-authoritative totals. Typed repair child CREATE operations for
  diagnostics, images, approvals, warranties, parts, and cash payments now
  reconcile in dependency order with tenant/work-item scope checks and
  authoritative result payloads. Migration 0026 attributes every billable
  service/part line and device fee to a work item and validates captured
  payment allocations while retaining the canonical ticket payment.

## Remaining migration work

- The context application services currently preserve the existing endpoint-compatible method surface while delegating persistence through each context's outbound port. They should be split into smaller aggregate/table repositories as each bounded context gains new behavior.
- Root context packages expose only thin DTO/type aliases for compatibility with existing admin, portal, mobile, and API tests. Canonical request/response DTOs and new command/query contracts live in each context's `application` package.
- Generated clients
- Domain-specific synchronization for refunds, inventory transfers/generic
  adjustments, pricing/promotions, staff/permissions/modules, service billing,
  repair lifecycle deletes, work-item delete operations, mobile dynamic-form
  definition/value synchronization, and reversals

## Update rules

Record completed work with the date, affected package/schema area, and validation performed. Do not mark a feature implemented merely because its database tables exist; distinguish schema, backend behavior, and end-to-end completion.
# Telegram automation increment

Migration `0049` and `internal/telegram` implement the Bot API adapter, secret-validated idempotent webhook, merchant/admin APIs, pairing and callback security, exact product matching, canonical TELEGRAM drafts, reservation lifecycle, locked confirm/cancel, expiry, audit, and retrying message synchronization. Live Telegram/PostgreSQL integration requires deployment credentials and was not exercised by unit tests.

The Telegram aggregate now accepts an optional customer name and a linked guest and up to
20 product lines per message. Repeated variants combine quantities; PostgreSQL
prices/rounds each line and derives the order total. Draft, confirmation,
cancellation, and expiry process the whole aggregate. Merchant/admin reads,
bot replies, and outbox retries include every item and the customer snapshot.
Canonical guest customers and payments are reused; migration 0050 backfills existing Telegram records. Tests now exercise the actual
canonical PostgreSQL schema, including reservations, FIFO sales, duplicate-line
aggregation, tenant isolation, expiry, and rollback after later write/transition
failures; live Telegram delivery still requires deployment validation.

Telegram customer/payment behavior: each order links a canonical guest customer;
omitted names stay blank/null and `Online-Telegram-Customer` is source metadata.
Invoices are Pending until merchant confirmation atomically captures payment,
then Paid. Cancellation/expiry void pending payment. Migration 0050 preserves
existing ledgers and backfills Telegram orders without payments. Native Telegram
remains online-only and outside the native mobile increment.

Telegram automatic confirmation is saved per group as
`telegram_group_connections.auto_confirm_orders` (BOOLEAN NOT NULL DEFAULT FALSE).
Migration `0051_telegram_auto_confirm` defaults existing groups to OFF; it never
processes existing drafts. `telegram_order_sources.auto_confirmed` records how
an order was confirmed, independent of later setting changes.

When ON, new valid orders are created and confirmed in one database transaction,
using the same payment capture, accounting, and stock-sale logic as manual
confirmation. Successful orders are Confirmed/Paid; their receipts have no manual
action buttons. Any creation/confirmation failure rolls back the entire new order
and returns the error. Failed orders are never automatically retried; sellers
must correct the issue and send a new command. The existing outbox retries only
receipt delivery for successfully committed orders, never the commerce operation.
Turning OFF restores manual confirmation for subsequent orders. Existing pending
orders remain pending, and already confirmed orders remain confirmed.

## Storage stock management ? 2026-10-02

The portal combines receiving and stock checking in Storage (/stock-in redirects there). Only active merchant/owner roles can receive or reduce stock and see original cost/profit. Staff, managers and custom roles cannot modify stock through Storage or the stock-in API, even with legacy stock_in permission. Reductions append audited immutable ADJUSTMENT movements and consume FIFO cost while preserving reservations. Portal reductions queue through deferred API replay; receipts retain typed synchronization with merchant-only role and shop checks. No schema migration is required; native mobile parity remains pending.

Verified: gofmt, `go test ./...`, `go vet ./...`, the configured HTTP merchant provisioning/receiving integration flow, and the configured PostgreSQL stock reduction integration test using a non-superuser application role. Database coverage includes tenant/shop scope, original-price redaction, role expiry, reservation protection, concurrent reductions, FIFO allocation, audit/history publication and permanent idempotent retries. Generic reductions reject batch/expiry/serial/unique-asset inventory until a traceable workflow supplies its identity.

- POS mode now accepts NANO/MINI/SIMPLE/COMPLEX. NANO is the new-merchant default in provisioning and migration `0053_pos_nano_mode`; existing merchant values are unchanged. Nano reuses Mini catalog provisioning and pricing without changing the stock ledger, tenant scope or sync schema.

## Independent delivery payment

Implemented for all four POS modes with scoped defaults, separate receipts,
transaction detail edits, migration and offline/mobile parity. See
[workflow and acceptance evidence](../docs/DELIVERY_PAYMENT.md).

POS/Telegram transaction corrections now have owner-only PATCH/DELETE routes,
atomic stock/FIFO restoration and owned-history cleanup, optimistic versions and
hashed idempotency. Migration 0055 preserves ledger guards outside the scoped
order-delete trigger. Configured private-schema PostgreSQL tests cover edit,
retry, stock rollback, merchant/staff scope, stale versions, refunds and deletion.
Linked services and stock-return dependencies remain protected.


## AI chat security refactor

AI chat supports up to five sequential read-only planning steps with dependent queries and safe compiler-error correction. Current-turn query/result observations are explicitly untrusted; stored answers/results are excluded. Limits cover steps, rows, observation bytes and elapsed time, access/roles are rechecked throughout, and the tool-free formatter retains sanitized HTML plus server-enforced partial-result notices. API DTOs, schema, online/offline behavior and one-unit quota accounting are unchanged.

AI chat now uses structured read proposals and enforced shop relationships instead of model-generated SQL and regex checks. Customer/delivery fields are available; user and credential data are excluded. Legacy unscoped conversations are inaccessible. See [security limits and rollout](../docs/AI_CHAT_SECURITY.md).

## Public receptionist increment

Migration 0056 and the isolated hexagonal receptionist module implement public support chat, a bounded Gemini availability-tool loop, visitor-confirmed Google appointments, encrypted OAuth/PKCE, session privacy, quotas, pending recovery and Admin history/settings APIs. Provider credentials and Admin enablement are required; live account authorization is environment setup. No merchant tools, Slack/CRM, automatic sandbox provisioning or Google edit synchronization are introduced. See [setup and verification](internal/receptionist/README.md).

Verification (2026-10-20): `go test ./...` and `go vet ./...` passed. The receptionist PostgreSQL lifecycle suite ran against a temporary PostgreSQL 18 instance under a restricted RLS role. Provider HTTP tests cover tool state, OAuth parameters, event retries and definite rejection. Real Google credentials and live LLM calls were not used.
