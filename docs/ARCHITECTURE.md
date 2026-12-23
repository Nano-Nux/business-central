# Business Central Canonical Architecture

## Telegram shop-group automation

Telegram is an adapter over the canonical order aggregate, not a separate commerce system. `internal/telegram` owns parsing, pairing, provider calls, group/user observations, draft lifecycle use cases, and outbox delivery. A group resolves exactly one merchant, shop, and shop inventory location. `/takeorder` creates one canonical `orders` row with `channel = TELEGRAM`, up to 20 requested product lines, reservations for every stock-tracked variant, and trace metadata. Repeated variants are combined before checking availability. Each order links a new canonical guest customer through `orders.customer_id`, retaining the optional `customer=<name>` in `orders.billing_address.name`. Names are never used to merge customers. Customer metadata stores the source label `Online-Telegram-Customer`; omitted names remain blank/null rather than using that label as a person's name. Prices and rounded line totals come from PostgreSQL, and the order total is the sum of all lines.

Portal and Telegram confirmation/cancellation call the same locked application transitions. Merchant confirmation also acknowledges payment, captures the pending canonical Telegram payment, and emits one idempotent payment-capture accounting event. Confirmation consumes every line's reservation and creates a separate idempotent `SALE` movement per reserved line; cancellation or expiry releases every active reservation and voids the pending payment. A failure on any line rolls the complete transition back. Both record accounting, audit, and outbox events. PostgreSQL remains authoritative, and a failed Telegram edit is retried without reversing the database transition. Initial and final messages, outbox retries, and merchant/admin reads preserve the customer name, all items, and the order total.

Bot credentials remain backend environment secrets. Pairing codes and callback tokens are stored as hashes. Telegram chat and user IDs are external identity keys; titles, names, and usernames are snapshots.

The canonical commerce schema removes legacy duplicate models. Existing databases advance through versioned migrations.

## Canonical ownership

| Concern | System of record | Boundary |
|---|---|---|
| Tenant | `merchants` | Every operational row has exactly one `merchant_id` |
| Shop business classification | `business_types` and `shops.business_type_id` | Each shop selects one platform-managed business type; detailed catalog/unit/pricing configuration is future work |
| Authentication | `user_identities` | Email, password hash, lock state, and login tracking exist only here |
| Membership | `user_memberships` | Links an identity to one merchant and stores the tenant profile |
| Authorization | `roles`, `permissions`, `membership_roles` | Roles are tenant-owned and memberships receive permissions |
| Customer | `customers` | One customer master supports POS, online, CRM, loyalty, service, and guests |
| Product | `products`, `product_variants` | A variant is the sellable and stock-tracked SKU |
| Stock location | `locations` | Warehouses, bins, shops, stock rooms, fulfillment centers, transit, and virtual locations |
| Inventory | `inventory_movements` | Immutable movement ledger; `inventory_balances` is a derived/current balance |
| Costing | `inventory_cost_layers`, `inventory_cost_allocations` | Receipt layers are consumed FIFO and are traceable to sale movements |
| Pack conversion | `stock_conversion_rules`, `inventory_transformations`, `inventory_transformation_lines` | A same-product variant rule consumes source stock and creates destination stock while conserving FIFO value |
| Purchasing | `purchase_orders` → `goods_receipts` | Receipt lines are the only origin of normal inventory cost layers |
| Order | `orders` | One order aggregate for POS, online, wholesale, phone, and marketplace channels |
| Payment | `payment_type_categories`, `payment_types`, `payments`, `refunds` | Merchants configure payment types once per tenant; payments belong to orders and retain the selected type/name snapshot; refunds belong to payments and orders |
| Accounting boundary | `accounting_events` | Every financial/valuation event is posted through an explicit event |

`merchants.pos_complexity_level` controls catalog workflow, not the canonical
model. `COMPLEX` exposes normal multi-variant setup. `NANO`, `MINI`, and `SIMPLE` create
one managed standard variant with each new product and may retain or add more
sellable variants for pack sizes. Mode changes preserve variant IDs, prices,
balances, and conversion rules; simplified product edits rename only the
managed standard variant.

## Authentication and authorization

`user_identities` is the sole credential authority. A membership never stores an email, password hash, failed-attempt count, or login timestamp. A single identity can have one membership per merchant. Authorization is evaluated from the membership's tenant roles and permissions.

The platform-admin RLS path is based on the database role `platform_admin`, not a session variable. Application connections must set only `app.merchant_id`; they must not be members of `platform_admin`.

## Customer lifecycle

1. Create one `customers` row for a person or business within a merchant.
2. Optionally link it to a registered `user_identities` row.
3. Guest checkout creates a customer with `customer_type = 'GUEST'`; the order stores immutable billing/shipping snapshots.
4. POS, ecommerce, CRM, loyalty, and service records reference the same customer ID.
5. Addresses are reusable customer records; order addresses remain historical JSON snapshots.

There is no separate shop customer, ecommerce customer, or patient customer master in this commerce core.

## Order lifecycle

`orders` is authoritative for all channels:

```text
DRAFT → PENDING_PAYMENT → CONFIRMED → PROCESSING
                                      ↓
                         PARTIALLY_FULFILLED → FULFILLED
```

Cancellation is allowed before fulfillment. Refund completion is represented by `refunds` and the order eventually transitions to `REFUNDED`. Channel-specific behavior belongs in application services or future extension tables; it does not create another order aggregate.

`order_lines` are the commercial quantities. `fulfillments` and `fulfillment_lines` record physical fulfillment. `payments` and `refunds` record money movement.

Service work uses the same canonical `orders` aggregate with `channel = 'SERVICE'`. A `service_orders` row may link one-to-one to the canonical order, and a `repair_orders` row is a one-to-one specialized service order with `service_type = 'REPAIR'`. Therefore repair payments and refunds remain attached to the canonical order, while service billing remains attached to `service_orders`.

Service orders may contain repeatable `service_order_work_items`. A work item
represents the operational subject being serviced and may be specialized by a
module, such as `repair_work_item_devices` for device intake and issue data.
The repair order remains the ticket-level billing/lifecycle boundary, so work
items never create competing orders or payments. Billable service and part
lines reference their work item, device fees are stored with the repair work
item, and `service_work_item_payment_allocations` assigns portions of a
canonical captured payment to child work without changing payment ownership.

## Inventory flow

Repair device work items own ordered `issues[]` and `conditions[]` text
collections. The legacy `issue_description` is retained as the first-issue
alias for older clients. Merchant-managed repair presets are tenant-owned and
shop-scoped; presets autofill intake but never replace values stored on a
ticket.

Each repair device work item also owns an automatic `waiting_start_date` and a
canonical `waiting_end_date`. Clients may enter either a non-negative number of
calendar days or the end date; the backend derives the other representation.
The parent ticket waiting period is a read projection from the earliest child
start through the latest child end and is never entered independently.

All stock is represented by a product variant at a location:

```text
Purchase order line
    → goods receipt line
    → RECEIPT inventory movement
    → FIFO cost layer
    → inventory balance
```

Transfers use one immutable movement with both `source_location_id` and `destination_location_id`. Sales use a source location and an order line. Receipts use a destination location and a receipt line. The movement trigger updates balances and allocates sale quantities against the oldest available cost layers.

`inventory_cost_allocations` proves which location-specific receipt or transfer layers funded a sale. A transfer consumes source-location layers and creates destination-location layers with `transferred_from_layer_id`. A return must reference the original consumption movement and restores every original allocation as a new cost layer. Reversal records preserve the original movement instead of mutating it.

## Purchasing traceability

The required chain is enforced by tenant-safe foreign keys:

```text
purchase_order_lines.id
  → goods_receipt_lines.purchase_order_line_id
  → inventory_movements.receipt_line_id
  → inventory_cost_layers.receipt_line_id
  → inventory_cost_allocations.cost_layer_id
  → inventory_cost_allocations.consumption_movement_id
  → inventory_movements.order_line_id
```

Receipt insertion locks and increments the purchase-order line's received quantity and rejects over-receipt.

## Accounting ownership

Operational domains do not write journal lines implicitly. They emit one immutable `accounting_events` record per business event. Accounting services create one `journal_entries` record per accounting event and post balanced `journal_lines` using tenant-safe account references.

Expected event ownership:

- Order confirmation: revenue/receivable event
- Payment capture: cash/receivable event
- Refund completion: refund liability/cash event
- Inventory receipt: inventory/clearing event
- Inventory sale: cost-of-goods-sold/inventory event using FIFO allocation totals
- Purchase invoicing: payable/clearing event

This keeps accounting integration explicit, idempotent, and auditable.

## Multi-tenancy

Every tenant-owned table includes `merchant_id`. Cross-tenant references use composite foreign keys beginning with `merchant_id`. RLS is enabled and forced on tenant-owned tables. The only bypass is membership in the database role `platform_admin`; there is no application-controlled bypass setting.

## Deliberately removed legacy models

The replacement schema does not retain duplicate `sales`, `ecommerce_orders`, `shop_customers`, `ecommerce_customer_accounts`, `warehouse_inventory`, or `warehouse_inventory_movements` tables. POS and ecommerce are channels on the canonical order and inventory models.

## Backend code layers

The Go backend implements the conceptual architecture context-first. Each
bounded context owns its domain rules, use cases, ports, and adapters:

```text
internal/<bounded-context>/
    domain/                 entities, value objects, events, domain services
    application/            commands, queries, DTOs, use-case services
    ports/inbound/           inbound use-case contracts
    ports/outbound/          persistence and integration contracts
    adapters/inbound/http/   transport handlers and route registration
    adapters/outbound/       PostgreSQL and future integration adapters
```

Current contexts are `auth`, `catalog`, `pos`, `operations`, `reports`, and
`services`. Shared image URL normalization and upload validation live in
`internal/media`; its outbound storage port is implemented by the SeaweedFS
adapter and reused by catalog, shop, and repair workflows. Resource application
services remain responsible for validating and persisting the returned URL.
Direct uploads are validated as real image content, capped at 500 KB and a
240-by-240-pixel bounding box before the storage adapter is invoked.
The global
`internal/adapters/inbound/http` package is only the delivery composition
root: it creates the Fiber app, middleware, health checks, Swagger serving, and
connects each context's route registrar. It does not contain feature handlers.

The composition root is `cmd/server/main.go`. It constructs each context's
PostgreSQL adapter, wraps it with the context application service, and injects
the resulting inbound use case into that context's HTTP adapter. Dependencies
flow inward: inbound adapters call application ports, application services
depend on domain rules and outbound ports, and outbound adapters implement
those ports.

The domain packages are pure Go and contain validation, defaults, and state
transitions for identity, catalog, POS, pricing/promotion, and inventory
commands. Tenant context remains an application concern and is enforced again
by PostgreSQL RLS and tenant-safe foreign keys. Root package DTO aliases remain
only as a compatibility seam for existing clients and tests; canonical DTOs
live inside their bounded context's `application/dto` package.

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

POS Nano uses the same managed standard variant and direct price workflow as Mini. New merchant provisioning defaults to `NANO`; mode changes preserve existing products, variants, prices, and stock. Nano combines portal presentation without introducing new domain masters. Opening stock remains a separate canonical receipt after catalog creation.

## Independent POS delivery payment

See [delivery payment workflow, financial rules, migration and offline behavior](DELIVERY_PAYMENT.md).

## Authorized transaction corrections

Merchant-owner transaction Edit and permanent Delete are explicit exceptions to
the append-only sale ledger (migration 0055). A guarded order-delete trigger
restores stock and original FIFO capacity before removing dependent commercial,
financial and sale-history records. Ledger guards otherwise remain enforced;
triggers are never disabled. Edits reconstruct the same canonical order ID,
number and dates inside the same transaction, with new line/payment/stock
records. Customer edits use order billing snapshots without changing other
orders' shared customer data. Only POS and confirmed Telegram sales support
this flow. Cross-order return-cost dependencies reject the entire correction.
Minimal hashed idempotency and sync tombstones survive permanent deletion.


## AI read boundary

The model proposes a domain `ReadQuery`; the PostgreSQL adapter compiles only approved datasets, projections, filters and aggregates with bound values and immutable tenant/shop constraints. No model-generated SQL is executed. The application owns permission checks and immutable shop conversation scope. Chat lifecycle persistence/quota reservation is distinct from the sole read-only business-data tool. See [AI security policy](AI_CHAT_SECURITY.md).

## Public receptionist module

`internal/receptionist` is a separate platform bounded context inside the existing Go backend. Public support has only approved product knowledge and Calendar availability tools; it cannot invoke merchant analytics tools. Explicit visitor confirmation creates an idempotent, locally reserved Google appointment. Admin-only APIs expose transcripts and booking details. Platform support conversations and bookings are not merchant customer/order masters. See [module setup, invariants and limits](../business-central-backend/internal/receptionist/README.md).

## Embedded FULLY_OFFLINE module adapter (2026-10-23)

The packaged portal calls authenticated native `localRequest` for retail,
serialized inventory and repair/service operations. Drift typed ledgers and
merchant-scoped canonical extension records use the same domain IDs. Extension
fields cover decimal/service lines and asset/work-item metadata absent in legacy
typed mobile tables; they are not independent customer/order/inventory masters.
The loopback listener only serves assets. The Go backend remains the sole HTTP
business backend and authoritative ONLINE implementation. Local owner module
selection applies only to independently provisioned FULLY_OFFLINE shops.
