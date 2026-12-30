# API Contract

## Storage stock management

Storage replaces the portal's separate stock-in screen; `/stock-in` redirects to
`/storage`. System `merchant`/`owner` roles see the full table and may increase
or reduce stock. Other roles receive a read-only product/unit/stock/RETAIL-price
view; `original_price` and `profit` are omitted from their API responses.
`GET /api/v1/inventory/storage` adds `base_unit_id`, `allows_decimal`, and
`is_stock_tracked` to drive the merchant form without duplicating inventory rules.

`GET /api/v1/inventory/storage`, `/inventory/movements`, and `/inventory/assets`
accept an optional `shop_id`. Stock count, average cost, profit, movements, and
assets are then limited to that shop's locations; a transfer appears for both its
source and destination shop. Members assigned to a shop always receive their own
shop, whatever is requested. Omitting `shop_id` keeps the merchant-wide view for
unassigned members, and a malformed value returns 400. Clients must send the
selected shop. Which products
a shop lists depends on its switch; see the next section.

### Product list of a shop

`share_merchant_products` on a shop decides which products it uses. `true` (the
default) means the shared list of the merchant. `false` means only the shop's own
products: its list starts empty and no other shop sees it. Stock is separate per
shop in both cases. Categories, brands, units, and price-list names stay
merchant-wide.

- Only platform administrators may change the value (`POST`/`PATCH /shops`);
  others receive `403`. Leaving it out keeps the current value.
- The change is refused with `409` while the shop still has stock of a product
  that it would stop seeing. Old sales and invoices never change.
- `POST /catalog/products` accepts `shop_id`. The product joins the list that this
  shop uses. `owner_shop_id` in product responses names the shop of a private
  product and is absent for shared products. A product never moves between lists.
- `GET /catalog/products`, `/pos/catalog`, `/pricing/price-lists/{id}/prices`,
  `/inventory/storage`, and `/inventory/stock-conversion-rules` accept `shop_id`
  and return the products of that shop. Without it, an unassigned member gets
  every list. Members assigned to a shop always get their own shop's list, and a
  product of another list answers `404`.
- Storage also keeps showing a product while the shop still has stock of it.
- Barcode lookup, quotes, checkout, stock receipt, repairs, stock conversion,
  Telegram orders, and the assistant only find products of the shop's list.
- SKU and barcode are unique inside one product list, so a private list may repeat
  a code of the shared list.

`POST /api/v1/inventory/stock-in` requires `tenant.write`. A `unit_cost` sent by
anyone but the merchant owner is ignored, and purchase-order receipts stay owner only.
Typed `STOCK_RECEIPT` synchronization enforces the same role and shop scope.

`POST /api/v1/inventory/stock-reductions` accepts `variant_id`,
`source_location_id`, positive base-unit `quantity` (string, maximum six decimal
places), required `reason` (maximum 1000 characters), and stable `event_key`
(maximum 255 characters). It requires an active merchant/owner role and
`tenant.write`. A transaction locks the location balance, rejects quantities
above unreserved stock, appends an `ADJUSTMENT` movement, consumes FIFO cost,
records actor/reason in `audit_events`, and publishes a shop-scoped
`STOCK_REDUCTION` change. Responses are 201 with a movement envelope, 400 for
invalid quantity/scope/policy, 403 for nonmerchant roles, and 409 for insufficient
stock or an event key reused with different content. The event key protects
retries permanently through the immutable ledger. No database migration is
required. Direct reductions support non-batch/non-expiry/non-serial/non-asset
stock; traceable stock requires its dedicated lifecycle.

Portal temporary-offline reductions persist a payload-hashed deferred request
and local projection together, replay this same API, and retain backend
rejections for review. Generic sync push still rejects `STOCK_REDUCTION`
mutations. Mobile native parity is pending; FULLY_OFFLINE remains local only.

## Telegram automation

`GET /api/v1/admin/telegram/webhook` and `POST /api/v1/admin/telegram/webhook` require an authenticated platform administrator. GET reads Telegram's current webhook; POST accepts `{"url":"https://your-backend-domain/api/v1/webhooks/telegram"}`, registers it with the backend's bot token and webhook secret, then reads the status. Both return `{"data":{"url":"","pending_update_count":0,"bot_username":"NanonuxBusinessCentralBot","token_configured":true,"secret_configured":true,"suggested_url":""},"meta":{}}`, with optional `last_error_date` (Unix seconds), `last_error_message`, and `allowed_updates`. Empty `url` means not registered. Configuration booleans expose readiness only; credentials are never returned. `suggested_url` is derived from a valid public HTTPS `PUBLIC_BASE_URL`.

POST requires public HTTPS, the exact path `/api/v1/webhooks/telegram`, no URL credentials/query/fragment, and a Telegram-supported port (443, 80, 88, or 8443). Local/private literal addresses are rejected. The backend secret must have 32–256 characters from `A-Z`, `a-z`, `0-9`, `_`, or `-`. Errors: 400 `VALIDATION_ERROR` or `TELEGRAM_NOT_CONFIGURED`, 401 unauthenticated, 403 `FORBIDDEN`, 502 `TELEGRAM_API_ERROR`. Registration replaces the shared bot's webhook, requests `message`, `callback_query`, and `my_chat_member`, and preserves pending updates. If registration succeeds but the follow-up status read fails, the 502 message instructs the administrator to refresh status before retrying. No database schema or tenant pairing contract changes.

`GET /api/v1/telegram/bot` requires authentication and `tenant.read`. It returns
`{"data":{"username":"NanonuxBusinessCentralBot"},"meta":{}}`, using the
backend's `TELEGRAM_BOT_NAME` without a leading `@`. An unset name returns an
empty username; the portal disables pairing-code creation and shows a setup
message rather than displaying a placeholder command. Bot tokens and webhook
secrets are never included in this response. Existing pairing responses remain
unchanged.

`POST /api/v1/webhooks/telegram` requires Telegram's `X-Telegram-Bot-Api-Secret-Token` and deduplicates `update_id`. Authenticated merchant routes under `/api/v1/telegram` cover shop pairing codes, groups, metadata refresh, status/disconnect, observed users/seller revocation, and Telegram order listing/confirmation/cancellation. Platform administrators use protected `/api/v1/admin/telegram` equivalents for global access.

Handled Telegram business rejections (such as invalid pairing codes, already
connected groups, or missing draft orders) acknowledge webhook delivery with
HTTP 200 after processing the bot response. `/takeorder` in an unconnected or
disabled group replies with setup instructions and returns HTTP 200. Database
and provider failures remain webhook errors; they are not presented as invalid
pairing codes or existing connections. Pairing consumes its code, creates the
connection and observed administrator, and records audit/outbox events in one
transaction; any failed write rolls those changes back. Previously seen update
IDs remain deduplicated, so retry pairing with a new command after a server fix.

`/takeorder wo phone qty=1` resolves the active product/variant by normalized
name and its current default price. The bot reports `PRODUCT_NOT_FOUND` only for
an actual lookup miss; database failures during draft creation receive a generic
server-error reply and remain webhook errors. Draft creation commits the canonical
order, order line, stock reservation (when tracked), Telegram source, callback
tokens, audit, and outbox records atomically. Confirmation/cancellation likewise
keeps stock, order state, callback consumption, and audit/outbox writes in one
transaction even though each SQL statement executes separately.

`/takeorder[@BotUsername] [product name] qty=<positive number> [SKU]` requires exactly one positive, finite quantity and at least one of product name or SKU. Put the name before `qty=` and the SKU after it. Name-only commands use exact normalized product/variant matching; SKU-only commands use exact case-insensitive SKU matching. When both are supplied, both must match the same variant. Matching remains scoped to the group's merchant and shop inventory location. Add an SKU when a name is ambiguous.

Examples: `/takeorder electric wheelchair qty=2`, `/takeorder qty=2 WC-002`, and `/takeorder electric wheelchair qty=2 WC-002`. `/takeorder qty=2` is rejected. `/connect`, `/help`, and `/cancelorder <order number>` are also supported. Website and Telegram actions invoke the same canonical draft transition use cases.

`qty=` and `quantity=` are equivalent, case-insensitive keywords. Each product
line must contain exactly one of them; supplying both on a line is rejected.
Existing `quantity=` commands remain supported.

Multiple products use one message with one product per line:

```text
/takeorder
customer=KyawKyaw
wo phone qty=2
travel-mate-p214 qty=1
```

`customer=<name>` is optional, may follow `/takeorder` on the first line or appear
on its own line, and must precede all product lines. It may appear once and
contains 1–255 characters without control characters. The `customer=` prefix is
required when supplying a name. A bare name such as `KyawKyaw` is treated as a
product line and rejected for missing `qty=` before product lookup. Omit
the entire customer line when no name is needed. Send the command, customer,
and product lines together in one Telegram message.
Customer names are saved as `orders.billing_address.name` and linked to a new
canonical `GUEST` customer
via `orders.customer_id`. Each order creates a separate guest; names are never
used to merge people. Customer metadata records `source: TELEGRAM` and
`label: Online-Telegram-Customer`. An omitted name is null in the order snapshot
and API; the existing NOT NULL customer display-name column stores an empty
string. The source label is never substituted for a personal name.
Each product line uses the existing name/quantity/SKU syntax. Quantities must
fit the canonical numeric column: positive, below 100000000000000, and at most
six decimal places. Blank lines are
ignored; at most 20 product lines are accepted. Repeated matches for the same
variant combine their quantities. All products must use the same currency.
Any missing/ambiguous product, inadequate stock, or failed write rejects the
entire draft. One confirm/cancel action applies to all lines; expiry releases all
reservations and consumes callback tokens. Existing single-line commands remain
valid. Migration `0050_telegram_customers_payments` backfills customer links and
payments for existing Telegram orders without payments; it preserves existing
payment ledgers. No SQLite schema change is required; Telegram is
online-only and remains unavailable in FULLY_OFFLINE mode.

Merchant/admin order-list and transition responses add nullable `customer_name`,
`payment_status` (`Pending`, `Paid`, `Cancelled`, or `Refunded`), and `items[]`,
ordered by `line_number`. Each item includes
`line_number`, `variant_id`, `sku`, `description`, `quantity`, `unit_price`, and
`line_total`; numeric quantities and money remain strings. `grand_total` is the
whole-order total. Existing `description`, `quantity`, and `unit_price` retain
the first item's values for older clients. Current portal/admin clients render
the complete `items[]`; pending/final bot messages and outbox retries do too.

Telegram drafts have a canonical `PENDING` payment for their full positive total,
with method `Telegram` and an order-specific idempotency key. Merchant confirmation
acknowledges full payment: the same transaction captures that payment, emits a
`PAYMENT_CAPTURED` accounting event, confirms the order, and posts every stock sale.
Failed/repeated transitions cannot duplicate payment or leave partial capture.
Cancellation/expiry void the pending payment. Zero-total orders have no payment
row, but confirmation settles their zero balance.

`GET /api/v1/invoices` includes Telegram drafts as Pending invoices and confirmed
orders as Paid invoices, using actual captured payments. Cancelled/expired Telegram
orders are excluded. Invoice `channel` identifies TELEGRAM; nullable `customer`
contains the recorded name or null. Print/PDF previews leave unnamed Telegram
customer fields blank. The list accepts `shop_id` and is paged like every other
list. `amount_due` is the unpaid part, including a delivery fee that is still to
be collected; status is `Paid` only when it is zero, otherwise `Partially paid` or
`Pending`. `GET /api/v1/invoices/{id}` returns one invoice in the same shape and
`404` when it does not exist or belongs to a shop the user cannot open. All channels leave unnamed customers blank in the UI and
return `customer: null` on invoices; no fallback customer name is generated.
POS quote/checkout accepts omitted, null, empty, or whitespace-only
`customer_name` as unnamed. Temporary-offline projections and replay requests
store `customer_name: null` when no name is entered.

This document defines the contract between `business-central-backend` and the admin, portal, and mobile clients. The backend is the authority for business behavior, validation, permissions, merchant modules, and state transitions.

## Current status

Repair work-item requests and responses expose canonical `issues[]` and
`conditions[]` collections (maximum 20 values of 500 characters each).
`issue_description` remains the first-issue compatibility alias. Shop-scoped
merchant-managed presets use `GET/POST /api/v1/repairs/presets` and
`PATCH/DELETE /api/v1/repairs/presets/{id}` with `preset_type` equal to
`ISSUE` or `CONDITION`.
Device waiting time accepts either `waiting_days` or `waiting_end_date`.
Responses return the automatic `waiting_start_date`, canonical end date, and
derived day count. Repair-order and invoice projections return the derived
whole-ticket range using the earliest work-item start and latest work-item end.

The API runtime includes health, authentication, authorization, platform-admin
merchant management, merchant-owner onboarding, user membership, catalog, pricing,
promotion, inventory, transactional POS, invoice, reporting, service, and repair endpoints. Platform administrators
use `GET /api/v1/admin/merchants` and `PATCH /api/v1/admin/merchants/{id}` to
inspect and change merchant state (including `default_currency_code`, `pos_complexity_level`,
`business_central_pricing_model`, `ai_assistant_enabled`, `ai_usage_limit`, `ai_usage_count`, `name`, `legal_name`, `country_code`, and `is_active`).
The canonical business central pricing model values are `starter`, `growth`, `professional`, and `enterprise` (defaulting to `starter`). Setting `is_active` to `false` is a
deactivation (not deletion); the backend rejects login, refresh, and existing
access-token validation for memberships belonging to that merchant.
Supported currencies are returned by `GET /api/v1/currencies`; merchant
creation and currency updates must use one of those active currency codes. Platform administrators load
and manage merchant roles under `/api/v1/admin/merchants/{id}/roles`, load the
permission catalogue from `GET /api/v1/admin/permissions`, and send selected
role IDs in user create/update requests. Shops are tenant-scoped resources
under `/api/v1/shops`; platform administrators select their merchant scope

Business types are platform reference data. Public reads use
`GET /api/v1/business-types`; platform administrators manage them through
`GET/POST /api/v1/admin/business-types` and
`GET/PATCH/DELETE /api/v1/admin/business-types/{id}`. Shop create/update
requests accept `business_type_id` and `share_merchant_products`, and shop
responses include them with `business_type_name`. The business type currently only
classifies a shop; relationships to catalog, units, conversions, price lists,
and product variants are intentionally deferred.
with `X-Merchant-ID`.
The admin Add User flow uses `POST /api/v1/admin/merchant-users` when the
selected account role is Merchant. This atomically creates the merchant,
default roles, owner user, membership, and owner role assignment. Other roles
require an existing merchant scope.

Portal operations include the current merchant at `/api/v1/merchant`, shop-aware
sellable inventory at `/api/v1/pos/catalog`, authoritative totals at
`POST /api/v1/pos/quote`, atomic/idempotent checkout at `POST /api/v1/pos/orders`,
canonical POS refunds at `POST /api/v1/pos/orders/{orderId}/refunds`,
canonical invoices at `/api/v1/invoices` (including the selected shop's optional
`shop_logo_url` and `show_shop_logo` print preference), and receivable purchase-order lines at
`/api/v1/inventory/receivable-lines`. Staff inventory, repair, invoice, and report
reads are constrained to the membership's assigned shop.
Customer master reads are available at `/api/v1/customers` and
`/api/v1/customers/{id}`. Only memberships carrying the system `owner` or
`merchant` role may update customers, delivery options, or repair ticket intake
details. Repair intake details use `PATCH /api/v1/repairs/orders/{id}/details`
so staff lifecycle/status operations remain separate and cannot modify those
merchant-owned fields.

Merchant payment types are tenant-wide rather than shop-scoped. Authenticated
users read the fixed `CASH`, `ONLINE`, and `DIGITAL` categories from
`GET /api/v1/payment-type-categories` and active merchant choices from
`GET /api/v1/payment-types?active_only=true`. Membership managers use
`POST /api/v1/payment-types` and `PATCH/DELETE /api/v1/payment-types/{id}`.
Used types cannot be deleted or moved to another category and must be made inactive or replaced. POS and repair payment
commands select an active `payment_type_id`; CASH and ONLINE types are
captured without additional type configuration, while DIGITAL returns
`FUTURE_IMPROVEMENT` until its integration contract is implemented.
Merchant owners can update the ticket billing boundary through
`PATCH /api/v1/repairs/orders/{id}/billing`. The request replaces catalog
service lines, labor fee, work-item prices (using the unchanged `additional_fee` field), and the current service
promotion; the backend recalculates canonical subtotal, discount, tax, total,
and work-item financial projections while preserving replacement-part lines.
Payment status is not overwritten by this command: deposit/final payment and
refund endpoints remain the source of truth for moving between unpaid,
deposit-paid, and paid states.
The details command accepts optional `work_items[]` entries containing an
existing work-item `id`, issue description, note, waiting time, and optional device
identifiers (`device_type`, manufacturer, model, and serial number). When
supplied, all entries must belong to the ticket, each child intake record is
updated atomically, and the parent issue summary follows the first work item.
`POST /api/v1/repairs/tickets` accepts a repeatable `work_items[]` array. Each
work item carries its subject/device, issue, optional note, and dynamic field
payload. The response returns `work_items[]`, `service_items[]`, and typed child
arrays for parts, diagnostics, approvals, warranties, and images, together with
ticket custom fields and form version. The legacy singular `device` and
`issue_description` fields remain compatibility aliases and normalize to the
first work item. Images may remain ticket-level. On multi-work-item tickets,
every billable service and part identifies its work item; single-work-item
legacy requests are allocated automatically. Each work item exposes subtotal,
discount, tax, total, paid, and balance projections. Payments remain canonical
ticket-level records and accept allocations whose sum must equal the payment;
online requests may omit allocations and use deterministic balance allocation.
Updating a work-item status derives the parent repair lifecycle through
`RECEIVED`, `IN_PROGRESS`, and `READY_FOR_PICKUP`; explicit parent terminal
states remain preserved. Printing is read-only and does not require payment.
Moving a repair ticket to `COMPLETED` does not require a final payment. The
parent completion command marks every child work item `COMPLETED` atomically;
the final payment endpoint remains available as an optional later operation.
When no payment has been captured and no inventory part has been consumed, the
linked canonical order remains in `PENDING_PAYMENT` rather than being forced
directly from `DRAFT` to `FULFILLED`. Adding a stock-tracked repair part as
`USED` advances the canonical order legally to `CONFIRMED` and atomically posts
the stock-out/FIFO allocation; this inventory effect does not wait for payment.
A later final payment remains valid after completion and advances
the canonical order through its legal lifecycle (`CONFIRMED`, `PROCESSING`,
then `FULFILLED`). Paying in full never finishes work that is still open: the
ticket becomes `PAID` and keeps its status. A final payment closes the ticket,
its work items, and the service order only when the ticket is already
`READY_FOR_PICKUP`. The order is `FULFILLED` when the ticket is both `PAID` and
`COMPLETED`, in either order of events. Adding a part or service to a paid ticket
makes it `DEPOSIT_PAID` again. The repair ticket does not otherwise require payment in
order to be completed.

Service forms use merchant-scoped versioned definitions at
`/api/v1/services/forms/definitions` and values at
`/api/v1/services/forms/values/{entityType}/{entityId}`. Generic
`SERVICE_TICKET` and `SERVICE_WORK_ITEM` definitions apply across GENERAL,
REPAIR, and CLINICAL service orders, while specialized repair definitions may
extend or override them. Value writes validate the referenced tenant-owned
entity and service type. Definitions declare the supported field type and scope,
options, validation rules, visibility metadata, ordering, section, and
printability. Repair ticket and work-item commands validate submitted field
values against the active definition version and return the stored field
map. Work-item child records may reference `work_item_id`; omitting it keeps
the legacy ticket-level association.
`GET /api/v1/transaction-history` is the unified operational history read. It
combines stock-in/out and other stock events, canonical orders from every
channel, successful refunds, and repair deposit/final checkout/refund payments. It is
distinct from `/api/v1/inventory/movements` (the stock ledger) and from
`/api/v1/reports` (financial aggregates). Its `filter` supports `event_type`,
`from`, `to`, `status`, and `shop_id`; shop-scoped users cannot escape their
assigned shop. Financial report queries also apply the selected `shop_id` to
every canonical order channel, including SERVICE/repair orders through
`service_orders.shop_id`.
`GET /api/v1/transaction-history/{id}` returns the tenant-scoped detail record
for one history entry.

Canonical invoice responses identify their projection with `kind`. Repair
invoices include `ticket_status`, `payment_status`, the derived ticket waiting
range, every printable work-item device/issue/waiting projection, and printable
ticket fields in the same response, so
clients do not need to join repair orders and devices to render a ticket.
`POST /api/v1/inventory/stock-in` also supports direct stock-in without a
purchase order by accepting a tracked variant, destination, quantity, optional
original unit cost, and event key. When `unit_cost` is omitted, the backend
reuses the most recent receipt cost for that merchant-owned variant. The first
stock-in for a variant must include `unit_cost`. Direct receipts create
canonical FIFO cost layers; purchase-order identifiers must still be supplied
together when that workflow is used. `GET /api/v1/pos/catalog` supports server-side
querying over product name, variant name, SKU, and barcode, equality filtering
via `filter=is_stock_tracked:true`, and zero-based pagination (`page_index`, `page_size`).

Stock conversion uses one rule and operation in every POS mode. Merchant users
create or update a same-product, stock-tracked variant rule with
`POST /api/v1/inventory/stock-conversion-rules` (`source_variant_id`,
`destination_variant_id`, `destination_quantity`, optional `is_active`).
`GET /api/v1/inventory/stock-conversion-rules` is available to staff and merchants.
`GET /api/v1/inventory/stock-conversions/preview` accepts `rule_id`,
`location_id`, and whole `quantity` and returns source/destination before and
after quantities without changing stock; confirmation rechecks availability.
Staff and merchants apply an active rule with
`POST /api/v1/inventory/stock-conversions` (`rule_id`, `location_id`, positive
whole `quantity`, optional `notes`) and a required `Idempotency-Key` header.
`GET /api/v1/inventory/stock-conversions` returns applied conversions, newest
first, with `shop_id` and normal paging. The operation consumes source FIFO stock and creates
destination FIFO stock at the same location atomically; reservations and
insufficient stock reject it. Cost is split in whole cents across at most two
output layers so total inventory value is preserved. Staff responses omit
`total_cost`. Batch-, expiry-, serial-, and unique-asset-tracked variants are
currently rejected. Source and destination remain separate sellable variants;
POS mode changes do not change their IDs, stock, or conversion history.
Service billing creation accepts an optional `promotion_id`; unscoped promotions
can reduce a service total and are reflected in the canonical SERVICE order.
Repair creation accepts the same field and applies the reduction to the repair
balance before deposits or final checkout. Product-scoped promotions remain
available for product lines and repair stock parts, while they are rejected for
service-only totals.
POS quotes expose the authoritative `currency_code`, and invoice records expose
the currency stored on their canonical order. Clients must use those values for
all monetary display and printing instead of assuming a tenant-independent
currency.
Shop settings persist `footer_note`; payment settings persist `tax_label` and
`receipt_note`, and invoice responses include those values for receipt output.

POS checkout and repair payments capture active merchant payment types in the
`CASH` and `ONLINE` categories. Temporary-offline capture remains limited to
`CASH`; an offline ONLINE intent stays pending for an online retry. `DIGITAL`
returns `FUTURE_IMPROVEMENT` and is never captured.

Product requests and reads also support an optional product-level `barcode`.
Catalog barcode administration uses `POST /api/v1/catalog/barcodes` with
`code`, `target_type` (`PRODUCT`, `VARIANT`, `ASSET`, or `BATCH`), and
`target_id`; `DELETE /api/v1/catalog/barcodes/{id}` removes an assignment.
Barcode resolution uses `GET /api/v1/pos/barcode-lookup?barcode=...&shop_id=...`
and searches product, variant, and active stock-asset registry entries.
Stock-asset matches return `stock_asset_id`; POS sale lines may carry
`asset_id`, which the backend validates against the selected shop and marks
sold during checkout.
`GET /api/v1/inventory/assets` returns tenant- and membership-shop-scoped
serialized stock assets with their current asset barcode identity. Asset barcode
assignment uses the catalog barcode endpoint with `target_type: ASSET`.

Catalog product reads expose `category_ids` and `category_names`. Product create
and update requests may send `category_ids` to save the complete category
selection atomically. Omitting this field during update preserves existing
assignments; sending an empty array removes them.

Product and variant reads expose ordered `images[]` collections. URL submissions
use `source_type: URL`; Google Drive submissions use `source_type: GOOGLE_DRIVE`
and the backend converts sharing links to viewable URLs before persistence.
Multipart image uploads accept JPEG, PNG, WebP, or GIF files up to 10 MB, store
the file through the configured SeaweedFS filer, and persist its public URL.
Products and variants both support multiple images. The portal currently edits
only the first image; in POS SIMPLE mode that image belongs to the product and
the managed Standard variant receives no image.

Merchants expose `pos_complexity_level` as `SIMPLE` or `COMPLEX`. New merchants
default to `SIMPLE`; merchants that existed before migration `0022` remain
`COMPLEX`. A SIMPLE product create must include `standard_variant.base_unit_id`
and may include `standard_variant.attributes` and `is_stock_tracked`. The backend
creates the product and its sole standard variant atomically. Separate variant
create/delete operations are rejected for SIMPLE merchants. COMPLEX merchants
retain the existing product-then-variant workflow unchanged.

Deleting a product deletes its variant aggregate and configuration records when
the product is unused. The delete returns `409 DELETE_REJECTED` when stock,
purchasing, sales, repair, or other immutable business history references any
variant; clients should offer deactivation in that case.

The contract-first OpenAPI document is available at
[`business-central-backend/docs/openapi.yaml`](../business-central-backend/docs/openapi.yaml),
with a local Swagger UI viewer at
[`business-central-backend/docs/index.html`](../business-central-backend/docs/index.html).
It contains reusable schemas and conventions plus the implemented health,
authentication, platform-admin merchant, and user membership paths.

## Shared reads, combined reads and change check (2026-12-30)

All are read-only, need the same sign-in as other calls, and keep shop scope and cost hiding. A portal that finds them missing (404 or 405) uses the older calls.

| Call | Answer |
| --- | --- |
| `GET /catalog/shared-list?shop_id&page_index&page_size&fingerprint` | `{fingerprint, products, variants, pos, storage, assets}`; page size up to 500 (default 500). Sending the fingerprint of an unchanged answer gives `{fingerprint, not_modified: true}`. |
| `GET /changes` | `{versions: {catalog, stock, history, lists, customers, sales, repairs}}`. A version is an opaque text; a different text means "read this set again". Staff of a shop see their shop and merchant-wide changes only. |
| `GET /batch?get=<path>&get=<path>` | `[{path, status, body}]`; 1 to 40 reads. Only small lists, repair ticket lists and service order lists are accepted. Each runs with the permissions of the single call, and `body` is that call's answer. |
| `GET /transaction-history-details?ids=a,b` | The `GET /transaction-history/{id}` answers for up to 50 records. Unknown records and records outside the person's reach are left out. |
| `GET /inventory/movement-details?ids=a,b` | The same for `GET /inventory/movements/{id}`. |

The address of a request and its headers must fit in 4 KB together, which limits the number of ids and paths in one call.

## Route coverage index

`docs/openapi.yaml` covers every route registered in the backend HTTP adapters
(checked against the route registrations on 2026-12-22). Receptionist routes are
described in `docs/receptionist.openapi.json` and referenced from the main spec.
All routes below are under `/api/v1` unless noted.

- Configuration: `GET /business-types` (public); `GET|POST /admin/business-types`
  and `GET|PATCH|DELETE /admin/business-types/{id}` (platform administrator).
- AI maintenance (platform administrator): `GET /admin/ai/stats`,
  `POST /admin/ai/purge`, `GET /admin/ai/deletion-logs`.
- Telegram (merchant scope): `GET /telegram/shops/{shopId}/groups`;
  `GET|DELETE /telegram/groups/{id}`; `POST /telegram/groups/{id}/refresh`;
  `PATCH /telegram/groups/{id}/status` (`ACTIVE` or `PAUSED`);
  `GET /telegram/groups/{id}/users`;
  `POST /telegram/groups/{id}/users/{telegramUserId}/revoke`.
- Telegram (platform administrator): `GET|DELETE /admin/telegram/groups/{id}`;
  `POST /admin/telegram/groups/{id}/refresh`,
  `.../refresh-members`, `.../rotate-pairing-code`, `.../retry-sync`;
  `PATCH /admin/telegram/groups/{id}/status`;
  `GET /admin/telegram/groups/{id}/users`, `.../orders`, `.../audit`;
  `POST /admin/telegram/groups/{id}/users/{telegramUserId}/revoke`;
  `GET /admin/telegram/orders`;
  `POST /admin/telegram/orders/{orderId}/confirm` and `.../cancel`.
- Catalog and POS: `POST /catalog/barcodes`, `DELETE /catalog/barcodes/{id}`,
  `GET /pos/barcode-lookup?barcode=...`.
- Inventory: `GET /inventory/assets`; `GET|POST /inventory/stock-conversion-rules`;
  `GET|POST /inventory/stock-conversions`; `GET /inventory/stock-conversions/preview`.
- Backups: `POST|GET /merchants/{id}/backups`;
  `GET /merchants/{id}/backups/latest`;
  `GET /merchants/{id}/backups/{backupId}/download`. Downloads return
  `application/octet-stream` with `X-Backup-ID`, `X-Backup-Checksum`, and
  `X-Device-ID` headers. The upload response includes `file_path`. Upload accepts
  the multipart field `backup` or `file`. Listing and downloading need the
  merchant/owner role or a platform administrator. Restoring starts from the first
  item of the list, which is the newest.
- Portal bundle (public, no bearer token): `GET /portal-bundle/version`,
  `GET /portal-bundle/download`. The version response describes the uploaded
  archive (`version`, `built_at`, `native_api`, `sha256`, `size_bytes`, `notes`).
  Both return `503 BUNDLE_STORAGE_UNAVAILABLE` when the file server is unreachable.
- Promotions and pricing: `PATCH|DELETE /promotions/{id}`;
  `DELETE /promotions/codes/{id}`; `POST /promotions/products` and
  `DELETE /promotions/products/{id}`; `PATCH|DELETE /pricing/price-lists/{id}`;
  `DELETE /pricing/prices`.
- Roles: `GET /roles` (`membership.manage`); `PATCH /roles/{roleId}` (`rbac.manage`).

These single-record reads are not implemented. Use the list routes instead:
`GET /promotions/{id}`, `GET /pricing/price-lists/{id}`, and
`GET /catalog/barcodes/{id}`.

## General rules

- Use versioned routes, initially `/api/v1/...`.
- Use JSON for request and response bodies unless a file upload requires multipart form data.
- Every merchant-owned request must resolve a merchant context from authenticated membership or an explicitly authorized platform-admin operation.
- Clients must not calculate authoritative totals, permissions, inventory balances, or lifecycle transitions independently.
- Use UUIDs for identifiers and ISO 8601 timestamps in UTC.

## Response shape

Successful single-resource response:

```json
{
  "data": {},
  "meta": {}
}
```

Successful collection response:

```json
{
  "data": [],
  "meta": {
    "page": 1,
    "page_size": 25,
    "total": 0
  }
}
```

Error response:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "The request is invalid.",
    "fields": {}
  },
  "request_id": "uuid"
}
```

## Required error codes

At minimum: `VALIDATION_ERROR`, `UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `IDEMPOTENCY_CONFLICT`, `MODULE_DISABLED`, `OFFLINE_OPERATION_REJECTED`, `FUTURE_IMPROVEMENT`, and `INTERNAL_ERROR`.

## Authentication

`GET /api/v1/merchants/me/status` returns the current merchant's
`merchant_id`, `name`, `is_active` and `status` in the usual data envelope.
An active identity and membership with a valid access token and merchant read
access (`tenant.read` or `tenant.write`) can use this endpoint for its own
merchant while the merchant is suspended. Other merchant routes
continue to require an active merchant. An invalid or expired token returns
401 and does not signal suspension.

Authentication uses short-lived bearer access tokens and rotating refresh tokens. Login, refresh, current-user, logout, lockout, and inactive-merchant checks are implemented by the backend. Credentials belong only to `user_identities`; merchant membership and permissions come from membership tables.

## Idempotency

Client retries for payment, order, inventory, repair, merchant, promotion,
service-catalog, and synchronization commands must use an idempotency key. The
backend must return the original result for a repeated key with the same
request and reject reuse with a different request. Deferred portal requests
carry the stable `Idempotency-Key` HTTP header; the backend records it in the
same tenant-scoped transaction as the business effect. POS refunds and repair
refunds additionally validate the captured payment's remaining refundable
amount and the authenticated membership's shop scope; repair refunds must
reference a payment allocated to the requested repair order.

## Client synchronization

The authenticated backend synchronization contract is available under
`/api/v1/sync`:

- `POST /sync/handshake` registers a merchant-scoped device and opens a client
  session while exchanging protocol/schema versions.
- `POST /sync/push` accepts ordered operations with `operation_id`, entity
  identity, optional `base_version`, and JSON payload. Results are explicitly
  `APPLIED`, `REJECTED`, or `CONFLICT`.
- `POST /sync/pull` returns ordered server changes after a durable sequence
  checkpoint.

Enabled operations are `SHOP_SETTINGS` `UPDATE`, `DELIVERY`
`CREATE`/`UPDATE`/`DELETE`, `CATALOG_PRODUCT` metadata `UPDATE` (including optional
`manufacture_date` and `expired_date` in `YYYY-MM-DD` form), `REPAIR_DRAFT`
`CREATE`/`UPDATE`/`DELETE`, repair aggregate `REPAIR_TICKET` `CREATE`, child
`REPAIR_DIAGNOSTIC`, `REPAIR_IMAGE`, `REPAIR_PART`, `REPAIR_APPROVAL`,
`REPAIR_WARRANTY`, and cash-only `REPAIR_PAYMENT` `CREATE`, and `POS_CHECKOUT`
`CREATE`. Repair child operations are dependency-ordered behind the parent,
validate tenant, shop, repair-order, and optional work-item scope, and return
authoritative IDs/totals. Checkout is shop-scoped and append-only: cash may be recorded
provisionally, the server replays the canonical aggregate with the operation ID
as its idempotency key, and a total, stock, payment, or authorization mismatch
is returned for review without silently altering the provisional transaction.
Other financial, inventory, payment/refund, approval, permission, module,
promotion-eligibility, and lifecycle operations return explicit rejection
until their domain-specific temporary-offline policies are implemented. See
`OFFLINE_SYNC_PROTOCOL.md` and the generated backend OpenAPI document for the
request/response schemas.

## Nanonux AI Assistant

The backend provides the conversational and business analysis intelligence engine for Nanonux AI under `/api/v1/ai`:

- **Admin feature gate:** Access requires `merchants.ai_assistant_enabled = true` (controlled by platform administrators in `business-central-admin`).
- **Merchant AI Usage Limit & Quota Enforcement:** Each merchant has an AI query limit (`ai_usage_limit`, default `50`) and a persistent counter of total queries executed (`ai_usage_count`). Platform administrators configure the limit and can reset the counter via `PATCH /api/v1/admin/merchants/{id}`. When `ai_usage_count >= ai_usage_limit`, subsequent `/api/v1/ai/chat` requests are blocked with HTTP 403 (`AI_USAGE_LIMIT_EXCEEDED`). Current usage and remaining query count are retrieved via `GET /api/v1/ai/usage`.
- **User authorization:** Requires `ai.chat` permission. Granted by default to `owner`/`merchant` roles; merchant owners control the toggle for staff members under Staff Accounts settings (default off).
- **Online-only:** AI chat and audio transcription operate strictly online and require backend connectivity.
- **Mandatory tenant, membership and shop scope:** All chats require the selected `shop_id`. The backend checks current active membership/identity/shop access and exact conversation-shop equality. A prompt cannot switch shops, even when explicitly requested. Shared catalog/reference records remain merchant-scoped; operational records remain shop-scoped. Legacy conversations without a shop are hidden rather than rebound. See [AI security policy and rollout](AI_CHAT_SECURITY.md).
- **Staff Confidentiality Boundary (Profit & Cost Protection):** Staff users are strictly forbidden from accessing, querying, estimating, or calculating business profit (gross profit, net profit, margins, markups, daily profit) or original purchase/cost prices (`original_price`, `cost_price`, supplier purchase prices, COGS). The conversational model's prompt for staff members explicitly omits cost fields and instructs it to politely refuse profit inquiries. The backend structured-read compiler excludes restricted datasets and columns from every query clause, independently of model instructions. In addition, raw query payloads are withheld from staff responses and history to preserve internal privacy. Merchant/owner roles and platform administrators retain financial access; other roles retain the existing restricted behavior.
- **SQL Security & Concealment:** Executed SQL queries are strictly withheld from client responses across all roles (owner, manager, and staff) and never rendered in client UIs or returned in API payloads to protect internal database schema from reconnaissance and mitigate injection risks.
- **Read-only tool calling:** The sole model tool is `read_shop_data`, a structured proposal over an explicit operational dataset catalog. The backend builds fixed projections and scope relationships, binds filter values, and executes READ ONLY transactions with timeouts, row/payload limits and current membership checks. Raw SQL, arbitrary functions, expressions, joins, user/credential tables and write tools are unavailable.
- **Bounded multi-step investigation:** Up to five sequential planning steps may request dependent reads or correct compiler-rejected proposals. Every read retains the original authenticated merchant/shop scope and existing permissions. Current-turn results are explicitly untrusted JSON; stored answers and previous-turn results are excluded. Unknown/multiple tools fail closed. Limits: 300 accepted rows and 128 KB cumulative observation payload, 45 seconds planning (15 seconds per step), 25 seconds formatting and 85 seconds for the whole chat service. Access/role changes abort the answer. Repeated queries, failures and limits stop the loop with a deterministic HTML completeness notice. One chat still consumes one quota unit; response/request DTOs are unchanged.
- **Usage reservation:** The backend reserves quota atomically before planner calls. Requests that reach the model consume quota even when the provider fails or the model proposes an invalid tool. At most eight investigations/transcriptions run concurrently per backend process (`429 AI_BUSY` when full). Chat and transcription share a per-membership limit of ten HTTP requests per minute per process (`429 AI_RATE_LIMITED`).
- **Response safety:** Formatting HTML is sanitized on the server before persistence and again on history retrieval; executable/embed/URL/style content is removed. Historical financial answers are withheld after role downgrade.
- **Semantic HTML output:** Responses are humanized and returned in semantic HTML formatting, embedding structured HTML `<table>` elements for tabular data queries.

### Endpoints

- `GET /api/v1/ai/usage`
  - Authorization: Requires authenticated merchant user with `ai.chat` permission.
  - Response: `{ "data": { "usage_count": number, "usage_limit": number, "remaining": number, "is_limit_reached": boolean, "ai_assistant_enabled": boolean }, "meta": {} }`
- `POST /api/v1/ai/chat`
  - Body: `{ "message": string, "conversation_id"?: string, "shop_id": string, "audio_base64"?: string, "audio_mime_type"?: string }`
  - Response: `{ "data": { "conversation_id": string, "shop_id": string, "shop_name"?: string, "user_message": Message, "ai_message": Message, "ai_usage_count": number, "ai_usage_limit": number }, "meta": {} }`
  - Errors: HTTP 400 `SHOP_REQUIRED`, HTTP 403 `FORBIDDEN`, HTTP 404 `NOT_FOUND` for mismatched conversation shops; HTTP 403 `AI_USAGE_LIMIT_EXCEEDED` if `ai_usage_count >= ai_usage_limit`.
- `GET /api/v1/ai/conversations`
  - Query: `?limit=50&shop_id=UUID` (`shop_id` required)
  - Response: `{ "data": AIConversation[], "meta": { "total": number } }` (includes `shop_id` and `shop_name`)
- `POST /api/v1/ai/conversations`
  - Body: `{ "title": string, "shop_id": string }`
  - Response: `{ "data": AIConversation, "meta": {} }`
- `GET /api/v1/ai/conversations/:id/messages?shop_id=UUID`
  - Response: `{ "data": { "conversation": AIConversation, "messages": Message[] }, "meta": { "total_messages": number } }`
- `DELETE /api/v1/ai/conversations/:id?shop_id=UUID`
  - Response: `204 No Content`
- `POST /api/v1/ai/transcribe?shop_id=UUID`
  - Body: `multipart/form-data` with `audio` file or JSON with `audio_base64` and `mime_type`
  - Response: `{ "data": { "text": string }, "meta": {} }`

### Platform Admin AI Maintenance Endpoints

- `GET /api/v1/admin/ai/stats`
  - Authorization: Requires platform administrator (`claims.PlatformAdmin == true`).
  - Response: `{ "data": { "total_messages": number, "total_conversations": number, "total_merchants_with_ai": number, "last_deletion": AIDeletionLog | null }, "meta": {} }`
- `POST /api/v1/admin/ai/purge`
  - Authorization: Requires platform administrator (`claims.PlatformAdmin == true`).
  - Action: Purges all stored AI chat messages and conversations across the server to reclaim storage. Records the deletion event in UTC format in `ai_chat_deletion_logs`.
  - Response: `{ "data": { "deleted_messages": number, "deleted_conversations": number, "log": AIDeletionLog }, "meta": {} }`
- `GET /api/v1/admin/ai/deletion-logs`
  - Authorization: Requires platform administrator (`claims.PlatformAdmin == true`).
  - Query: `?limit=50`
  - Response: `{ "data": AIDeletionLog[], "meta": { "total": number } }`

## API change process

Update this document, backend tests, client integration code, and affected feature records together. Breaking changes require a new API version or an explicit migration plan.

Telegram automatic confirmation is saved per group as
`telegram_group_connections.auto_confirm_orders` (BOOLEAN NOT NULL DEFAULT FALSE).
Tenant APIs for pairing-code creation/rotation, confirming/cancelling Telegram
orders, and changing automatic confirmation require both `tenant.write` and a
system `merchant` or `owner` role. Staff with `tenant.write` receive 403 for
these actions. Platform-admin routes keep platform-admin authorization.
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

`PATCH /api/v1/telegram/groups/{id}/auto-confirm` requires `tenant.write` and
merchant/shop scope. The platform-admin equivalent is
`PATCH /api/v1/admin/telegram/groups/{id}/auto-confirm`. Body:
`{"auto_confirm_orders": true}` (or false); omission, null, strings, and numbers
are rejected with 400. The response is the updated group envelope including
`auto_confirm_orders`. Every change records the actor, previous value, and new
value in audit events. Group GET/list reads expose the saved flag. Order responses
add boolean `auto_confirmed`; receipts and web order review identify automatic
confirmation. No SQLite schema change: Telegram configuration remains online-only.

## POS Nano merchant mode

`pos_complexity_level` accepts `NANO`, `MINI`, `SIMPLE`, and `COMPLEX`. Both merchant provisioning endpoints default omitted/empty mode to `NANO`. Updates retain the existing mode unless explicitly changed. Nano catalog requests use the existing managed standard variant and direct original/retail price fields, as Mini does. Opening stock uses a separate existing stock receipt operation, with its own event key and authorization; no new entity or stock API is introduced. See `business-central-portal/docs/POS_NANO.md`.

## Independent POS delivery payment

See [delivery payment workflow, financial rules, migration and offline behavior](DELIVERY_PAYMENT.md).

## Sellable-option creation defaults

`POST /api/v1/catalog/products/:id/variants` requires only a nonblank `name`.
Omitted/blank `sku` generates `OPT-<new variant UUID without hyphens>`.
Omitted/blank `base_unit_id` and `unit_of_measure` inherit the same product's
managed standard variant (`STD-<product ID>`); if absent, use the lowest variant
ID. If there are no variants, use an active merchant PCS unit, then EA. If no
unit can be resolved, return a validation error prompting selection of a base
unit. Explicit values override creation defaults; stored unit labels still follow
the existing database base-unit normalization. Barcode, images and
attributes remain optional. Inventory tracking defaults to true.

`PATCH /catalog/variants/:id` keeps its existing required stored-field contract;
the optional-input editor supplies existing values for blank edit fields.
Database SKU/base-unit constraints and merchant SKU uniqueness remain unchanged.
Creation through CATALOG_VARIANT synchronization applies the same defaults using
the operation entity ID, preserving generated SKUs across retries. Legacy clients
supplying full fields continue to work.

## Transaction correction

`PATCH /api/v1/pos/orders/:orderId` replaces a POS or confirmed Telegram sale;
`DELETE /api/v1/pos/orders/:orderId` permanently removes it. Both require a
merchant/owner role, `tenant.write`, selected `shop_id`, `expected_updated_at`
from transaction detail and `idempotency_key`. Detail now includes
`order.updated_at` and line `variant_id`/`asset_id` for editing. Edit accepts
customer name/phone, note, payment method, delivery name/contact/fee/status and
lines with variant, quantity, unit price, discount and tax. The backend computes
totals and recreates captured merchandise payment and selected delivery payment.
Existing refunds and payment records are replaced; no payment provider is called.

Delete restores original stock/FIFO capacity and removes order lines,
fulfillments, payment/refund records, sale stock history, related accounting,
audit/outbox and prior sync payloads. Minimal idempotency hashes and deletion
tombstones remain to prevent retry resurrection. Shared customer/catalog masters
remain. Service orders use their originating workflow. Returned stock consumed
by another transaction prevents correction until that dependency is resolved.
Web corrections require connectivity and are not queued; embedded mobile uses
local SQLite only. Its current line schema accepts whole quantities.

Transaction History (`GET /transaction-history`) returns the existing
`product_name` field as a comma-separated list of all order-line product names
for `TRANSACTION` entries, ordered by `line_number`. Names resolve through
merchant-scoped catalog joins with the line description as fallback. Embedded
mobile history uses saved local line names. The shared Products column shows
the full list, or an em dash for an empty list. No schema or sync change.

## Public receptionist API

See [the complete receptionist OpenAPI contract](../business-central-backend/docs/receptionist.openapi.json), referenced by the main Swagger document, and [behavior/setup](../business-central-backend/internal/receptionist/README.md). Public conversation access uses a 30-day random bearer capability distinct from JWTs; list/history/settings/integration administration requires a platform administrator. Booking requests require an offered slot, `confirmed=true`, a stable UUID `request_id`, name and email. Provider uncertainty returns `BOOKING_PENDING` (503); retries retain the exact request ID and payload. No existing merchant API contract changes.

## Serialized receiving and repair identities (2026-10-23)

`POST /api/v1/inventory/serialized-receipts` requires an authenticated merchant
owner and a destination in the selected/assigned shop. Request:
`{variant_id, destination_location_id, unit_cost, event_key, track_serials,
units:[{asset_tag, serial_number?, barcode?}]}`. `unit_cost` is nonnegative money
(up to 13 integer digits and two decimals); `event_key` is a stable retry key
(maximum 180 characters); accept 1-500 units. Missing tags default to serials;
missing barcodes default to tags. Serial-tracked units require serial numbers.
The stock-tracked active variant cannot use batch/expiry tracking or contain
untraced stock. Enabling serial tracking also requires every existing active
asset to have a serial identity. Receipt enables unique-unit policy and atomically
writes a canonical receipt and FIFO layer per unit, plus assets, optional serials,
movement links, barcodes, audit and stock synchronization changes. Success is HTTP 201 with the
standard envelope containing `{event_key, asset_ids, movement_ids}`. Exact retries
return the original IDs; changed payloads and duplicate identities fail without
partial stock writes. Current permissions are checked before returning a replay.

Repair ticket `parts[]` and `POST /repairs/orders/:id/parts` accept optional
`asset_id`. Serialized/asset-tracked variants require an active asset in the
repair location, quantity one, and USED status. The canonical order line retains
`asset_id`; stock movement derives both asset and serial traces. The response
part includes optional `asset_id`. Existing clients without serialized parts
retain their existing request/response behavior.

## Rule changes of 2026-12-29

- Creating a user or merchant requires a bare email address and a password of 8
  to 72 bytes (`400 VALIDATION_ERROR`). Merchant names cannot be blank.
- Shop create and update refuse unknown module codes. Products refuse an
  `expired_date` before `manufacture_date`, also through synchronization.
- Numeric values must be finite; invalid identifiers return `400`.
- Repair tickets and orders refuse a negative or invalid deposit. A ticket
  marked `UNPAID` cannot carry a deposit.
- `DELETE` on a missing service or repair record returns `404`. Deleting a
  service or repair order is owner-only and returns `409` when it has payments;
  a used repair part also returns `409`.
- Telegram group status (pause/resume), disconnect, and seller revocation now
  require the `merchant` or `owner` role (`403` otherwise).

## Rule changes of 2026-12-24

- Collections return 10 records unless `page_size` (1 to 500) is sent. Clients that
  need the whole list must read every page until `meta.total`; the portal does this.
- A sale may have a total of `0.00`. It moves stock and creates no payment.
- `PATCH` and `DELETE /pos/orders/{orderId}` return `409 REFUND_EXISTS` when the sale
  has a refund, because removing the refund would falsify the accounts.
- Refund routes need `orders.refund`. Report routes need `reports.read`.
- Checkout, repairs, and Telegram orders reuse the customer with the same phone
  number instead of creating a new one. Phone numbers are compared by their digits.
- An unavailable last item returns a stock message with a `409` status, not a `500`.
- Database messages are never returned. Unknown failures return a general message.
- A push of offline operations answers for each operation. One refused operation does
  not stop the others. An offline sale keeps the time at which it was made.
- Reports follow the definitions in [REPORTS.md](REPORTS.md).
- Repeating a sale or refund with the same key and content returns the saved result.
  A client must keep its key while a result is unclear (lost connection, `5xx`).
- An item without a selling price cannot be sold or quoted (`400`). The POS product
  list marks it with `has_price: false`.
- A sale made offline is accepted although its product was withdrawn or its promotion
  ended since. New sales are checked as before.
- Correcting a sale keeps the dates of its payments and stock movements, its payment
  method, and its promotion.
- A sale whose money was all given back has `payment_status: REFUNDED` and no
  outstanding amount. A refunded repair is closed: `409 REPAIR_REFUNDED`.
- `GET /promotions` returns `products`. When it is not empty, only those products get
  the discount, and a sale without any of them is refused.
- `PATCH /users/{id}` accepts `merchant` from platform administrators and saves the
  account and the business settings together.
