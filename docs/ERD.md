# Business Central Core ERD

## Telegram extension

```mermaid
erDiagram
    merchants ||--o{ telegram_group_connections : owns
    shops ||--o{ telegram_group_connections : connects
    telegram_group_connections ||--o{ telegram_group_users : observes
    shops ||--o{ telegram_pairing_codes : pairs
    orders ||--|| telegram_order_sources : traces
    telegram_group_connections ||--o{ telegram_order_sources : creates
    orders ||--o{ telegram_callback_tokens : protects
```

`telegram_group_connections.telegram_chat_id` is globally unique. Tenant-owned extension rows carry `merchant_id` and tenant-safe foreign keys. Connections store `auto_confirm_orders` (default false); source records store
`auto_confirmed` (default false), preserving confirmation history after switches
change. Migration 0051 adds both flags without changing existing order states.
Source records preserve history after a soft disconnect; pairing and callback secrets are stored only as hashes.

```mermaid
erDiagram
    merchants ||--o{ user_memberships : owns
    user_identities ||--o{ user_memberships : authenticates
    user_memberships }o--o{ roles : receives
    roles }o--o{ permissions : grants
    merchants ||--o{ customers : owns
    user_identities ||--o{ customers : may_link
    customers ||--o{ customer_addresses : has
    merchants ||--o{ shops : owns
    business_types ||--o{ shops : classifies
    merchants ||--o{ locations : owns
    locations ||--o{ locations : contains
    shops ||--o{ locations : anchors
    merchants ||--o{ products : owns
    shops |o--o{ products : "keeps private (owner_shop_id)"
    products ||--o{ product_variants : contains
    products ||--o{ catalog_product_images : displays
    product_variants ||--o{ catalog_variant_images : displays
    merchants ||--o{ suppliers : owns
    suppliers ||--o{ purchase_orders : receives
    purchase_orders ||--o{ purchase_order_lines : contains
    product_variants ||--o{ purchase_order_lines : ordered
    purchase_orders ||--o{ goods_receipts : has
    goods_receipts ||--o{ goods_receipt_lines : contains
    purchase_order_lines ||--o{ goods_receipt_lines : received
    merchants ||--o{ orders : owns
    customers ||--o{ orders : places
    orders ||--o{ order_lines : contains
    product_variants ||--o{ order_lines : sells
    orders ||--o{ payments : paid_by
    merchants ||--o{ payment_types : configures
    payment_type_categories ||--o{ payment_types : classifies
    payment_types ||--o{ payments : selected_for
    payments ||--o{ refunds : refunded_by
    orders ||--o{ fulfillments : fulfilled_by
    fulfillments ||--o{ fulfillment_lines : contains
    order_lines ||--o{ fulfillment_lines : fulfilled
    merchants ||--o{ inventory_balances : maintains
    locations ||--o{ inventory_balances : stores
    product_variants ||--o{ inventory_balances : counts
    product_variants ||--o{ inventory_movements : moves
    inventory_movements ||--o{ inventory_cost_layers : creates
    inventory_movements ||--o{ inventory_cost_allocations : consumes
    inventory_cost_layers ||--o{ inventory_cost_allocations : funds
    goods_receipt_lines ||--o{ inventory_movements : originates
    order_lines ||--o{ inventory_movements : consumes
    merchants ||--o{ accounting_events : owns
    accounting_events ||--|| journal_entries : posts
    journal_entries ||--o{ journal_lines : contains
    accounting_accounts ||--o{ journal_lines : classifies
    orders ||--o| service_orders : fulfills
    service_orders ||--o{ service_order_work_items : contains
    service_order_work_items ||--o{ service_order_items : bills
    payments ||--o{ service_work_item_payment_allocations : allocates
    service_order_work_items ||--o{ service_work_item_payment_allocations : receives
    service_orders ||--o| repair_orders : specializes
    repair_devices ||--o{ repair_orders : receives
    service_order_work_items ||--o| repair_work_item_devices : subjects
    repair_devices ||--o| repair_work_item_devices : identified_by
    shops ||--o{ repair_presets : configures
    service_order_work_items ||--o{ repair_diagnostics : scopes
    service_order_work_items ||--o{ repair_order_parts : scopes
    service_order_work_items ||--o{ repair_order_images : scopes
    service_order_work_items ||--o{ service_order_attachments : scopes
    repair_orders ||--o{ repair_diagnostics : has
    repair_orders ||--o{ repair_order_parts : uses
    repair_orders ||--o{ repair_approvals : requires
    repair_orders ||--o{ repair_warranties : grants
```

Catalog product/variant images and repair images store a browser-viewable URL
plus `source_type` (`URL`, `GOOGLE_DRIVE`, or `UPLOAD`). Repair images retain a
nullable legacy byte payload only for compatibility with already queued mobile
and offline synchronization records. Shop logos use the same URL/source fields
inside the existing `shops.address` JSON snapshot.

`merchants.pos_complexity_level` is `SIMPLE`, `COMPLEX`, or `MINI`. It changes the
merchant workflow only: SIMPLE and MINI products still use `product_variants` as the
canonical sellable, priced, and stock-tracked record, with exactly one standard
variant initially created by the backend. More variants may be added for pack
sizes and remain intact across POS mode changes. MINI mode automates default unit creation, bundles cost
and retail price configuration into product creation, hides standalone pricing/units,
and organizes repair sub-pages under a unified repair hub.

`merchants.business_central_pricing_model` records the commercial pricing tier for the
merchant: `starter`, `growth`, `professional`, or `enterprise` (defaulting to `starter`).
It is assigned during merchant creation/onboarding and can be updated by platform administrators.

The ERD intentionally shows the core system of record. Channel-specific UI, shipping-provider, CRM, and vertical-service extensions can reference these aggregates without creating competing masters.

`repair_work_item_devices` stores `waiting_start_date` and `waiting_end_date`.
Waiting days and the whole-ticket waiting range are derived projections, so no
duplicate ticket-level waiting columns are stored.

POS Nano: migration `0053_pos_nano_mode` expands `merchants.pos_complexity_level` to include `NANO` and makes it the default for future inserts. Existing merchant modes and canonical product/variant/inventory records remain unchanged.

## Independent POS delivery payment

See [delivery payment workflow, financial rules, migration and offline behavior](DELIVERY_PAYMENT.md).

Migration 0055 adds guarded permanent transaction correction functions and an
order-delete trigger; no canonical table or column is added. Transaction detail
exposes existing order `updated_at` and line variant/asset identities. Permanent
corrections remove owned order/line/payment/refund/fulfillment, accounting and
stock-history dependencies after restoring stock/FIFO values. Shared catalog and
customer records remain. SQLite uses scoped metadata for correction versions and
idempotency, with no schema-version change.

## Platform public receptionist (migration 0056)

`receptionist_conversations` owns many `receptionist_messages` and `receptionist_bookings`. Conversation tokens are hashed and expire after 30 days. Bookings retain contact snapshots, UTC interval, timezone, calendar/event identity, status and diagnostics; one active booking is allowed per conversation. `receptionist_settings` is a singleton containing approved content, schedule, quota and encrypted Google refresh credential. `receptionist_oauth_states` stores hashed single-use state and encrypted PKCE verifier; `receptionist_daily_usage` enforces the UTC turn budget. These platform-owned RLS tables have no merchant/customer/order foreign keys and are excluded from mobile synchronization. See [invariants](../business-central-backend/internal/receptionist/README.md).

## 2026-10-23 serialized movement integrity

Migration `0057_inventory_identity_trigger_scope.sql` changes existing trigger
functions only: table-specific serial/asset field validation and serial trace
creation from `inventory_assets.serial_id` before the linked unit moves. No new
canonical models or columns. Serialized receipts use existing assets, serials,
barcodes, inventory movements, cost layers and links; repair part identity is the
existing `order_lines.asset_id`. Mobile schema stays 28 and preserves equivalent
extension fields in merchant-scoped canonical records referencing those IDs.

## Mobile synchronization and idempotency

Mobile synchronization is a canonical-backend protocol. Every synchronization table is merchant-scoped by `merchant_id`, and child rows use composite tenant-safe foreign keys.

```mermaid
erDiagram
    merchants ||--o{ sync_devices : registers
    user_memberships o|--o{ sync_devices : "may be bound to"
    sync_devices ||--o{ sync_sessions : opens
    sync_sessions o|--o{ sync_operations : groups
    sync_devices ||--o{ sync_operations : submits
    sync_operations ||--o| sync_conflicts : "may raise"
    sync_operations o|--o{ sync_changes : produces
    sync_devices ||--o{ sync_checkpoints : "has per scope"
    merchants ||--o{ sync_entity_versions : versions
    sync_operations o|--o{ sync_logs : logs
    merchants ||--o{ idempotency_keys : scopes
```

- `sync_devices`: `merchant_id`, `membership_id` (optional), `device_identifier` (unique per merchant), `device_name`, `last_seen_at`, `is_active`.
- `sync_sessions`: `merchant_id`, `device_id`, `client_session_key` (unique per device), `status` (`OPEN`, `COMPLETED`, `FAILED`, `CANCELLED`), `last_server_sequence`, `started_at`, `completed_at`.
- `sync_operations`: `merchant_id`, `device_id`, `session_id`, `client_operation_id` (unique per device), `entity_type`, `entity_id`, `operation_type` (`CREATE`, `UPDATE`, `DELETE`), `base_version`, `payload_hash` (SHA-256 hex), `dependency_client_operation_id`, `server_sequence` (unique per merchant), `status` (`PENDING`, `APPLIED`, `REJECTED`, `CONFLICT`), `payload`, `result_payload`, `result_entity_version`, `applied_at`.
- `sync_conflicts`: `merchant_id`, `operation_id`, `status` (`OPEN`, `RESOLVED`, `IGNORED`), `server_payload`, `client_payload`, `resolution`, `resolved_by_membership_id`, `resolved_at`.
- `sync_changes`: server-to-client change feed. `merchant_id`, `shop_id` (optional, added by migration 0021), `server_sequence` (unique per merchant), `entity_type`, `entity_id`, `entity_version` (unique per entity), `operation_id`, `operation_type`, `payload`.
- `sync_checkpoints`: primary key `(merchant_id, device_id, scope)` with `server_sequence`.
- `sync_entity_versions`: one row per `(merchant_id, entity_type, entity_id)` with `version`.
- `sync_logs`: `merchant_id`, optional `device_id` and `operation_id`, `level` (`INFO`, `WARN`, `ERROR`), `message`, `details`.
- `idempotency_keys`: `merchant_id`, `scope`, `idempotency_key` (unique per merchant and scope), `status` (`PROCESSING`, `COMPLETED`, `FAILED`), `response_status`, `response_body`, `expires_at`. Repositories in the services, operations, POS, and auth contexts use this table to replay writes that carry an `Idempotency-Key`.

## Inventory serial, asset, and identifier tables

Serialized stock is tracked per unit. `inventory_serials` identify a unit, `inventory_assets` are the stock assets that can be moved, and identifier rows attach typed identifiers to an asset. All of these are merchant-scoped. Movement link tables record which unit or batch moved in each `inventory_movements` row.

```mermaid
erDiagram
    merchants ||--o{ inventory_serials : owns
    product_variants ||--o{ inventory_serials : identifies
    inventory_batches o|--o{ inventory_serials : "lot of"
    inventory_serials o|--o{ inventory_assets : "unit of"
    product_variants ||--o{ inventory_assets : tracks
    inventory_assets ||--o{ inventory_asset_identifiers : has
    inventory_identifier_types ||--o{ inventory_asset_identifiers : "typed by"
    product_variants ||--o{ variant_identifier_rules : requires
    inventory_identifier_types ||--o{ variant_identifier_rules : constrains
    inventory_movements ||--o{ inventory_movement_serials : records
    inventory_serials ||--o{ inventory_movement_serials : moves
    inventory_movements ||--o{ inventory_movement_assets : records
    inventory_assets ||--o{ inventory_movement_assets : moves
    inventory_movements ||--o{ inventory_movement_batches : records
    inventory_batches ||--o{ inventory_movement_batches : moves
```

- `inventory_serials`: `merchant_id`, `variant_id`, `location_id` (optional), `batch_id` (optional), `serial_number`, `status`, `created_at`.
- `inventory_assets`: `merchant_id`, `variant_id`, `location_id` (optional), `serial_id` (optional), `asset_tag`, `status`, `metadata`.
- `inventory_asset_identifiers`: `merchant_id`, `asset_id`, `identifier_type_id`, `value`, `normalized_value`, `is_primary`.
- `inventory_identifier_types`: merchant-defined identifier kinds with `code`, `name`, `description`, `validation_regex`, `is_active`.
- `variant_identifier_rules`: per variant and identifier type, `is_required`, `min_count`, `max_count`.
- `inventory_movement_serials`, `inventory_movement_assets`, `inventory_movement_batches`: `merchant_id`, `movement_id`, and the linked `serial_id`, `asset_id`, or `batch_id` (batch links also carry `quantity`).
- `inventory_batches`: `merchant_id`, `variant_id`, `location_id`, `batch_number`, `received_at`, `expires_at`, `quantity_received`, `quantity_remaining`.
- Serialized repair parts reuse `order_lines.asset_id` (see the 2026-10-23 section above). They do not add a second asset table.

## Stock conversion tables

A conversion rule says how many destination units one source unit produces. Applied conversions are stored as inventory transformations. There is no separate `stock_conversions` table.

```mermaid
erDiagram
    merchants ||--o{ stock_conversion_rules : owns
    product_variants ||--o{ stock_conversion_rules : "source or destination"
    merchants ||--o{ inventory_transformations : owns
    inventory_transformations ||--o{ inventory_transformation_lines : contains
    product_variants ||--o{ inventory_transformation_lines : "moves"
```

- `stock_conversion_rules`: `merchant_id`, `source_variant_id`, `destination_variant_id`, `destination_quantity`, `is_active`, `created_at`, `updated_at`. Migration 0052 adds this table.
- `inventory_transformations`: `merchant_id`, `location_id`, `operation_id`, `transformation_type`, `status`, `reference_id`, `created_by_membership_id`, `applied_at`. Each applied conversion is one transformation.
- `inventory_transformation_lines`: `merchant_id`, `transformation_id`, `variant_id`, `unit_id`, `direction`, `quantity`, `base_quantity`, `unit_cost`. Source and destination quantities are separate lines.

## Promotions

```mermaid
erDiagram
    merchants ||--o{ promotions : owns
    promotions ||--o{ promotion_codes : "redeemed by"
    promotions ||--o{ promotion_products : "applies to"
    promotions ||--o{ promotion_redemptions : records
    promotion_codes o|--o{ promotion_redemptions : "via code"
    promotions ||--o{ order_promotions : "applied as"
    orders ||--o{ order_promotions : receives
```

- `promotions`: `merchant_id`, `name`, `promotion_type`, `value`, `minimum_subtotal`, `usage_limit`, `redemption_count`, `starts_at`, `ends_at`, `is_active`.
- `promotion_codes`: `merchant_id`, `promotion_id`, `code`, `is_active`, `usage_limit`, `redemption_count`.
- `promotion_products`: `merchant_id`, `promotion_id`, `product_id`, optional `variant_id`.
- `promotion_redemptions`: `merchant_id`, `promotion_id`, optional `code_id`, `order_id`, optional `customer_id`, `redeemed_at`.
- `order_promotions`: `merchant_id`, `order_id`, `promotion_id`, optional `code_id`, `discount_amount`, `applied_at`.

## Telegram table reference

The Telegram diagram above shows the relationships. These are the remaining columns:

- `telegram_group_users`: `merchant_id`, `connection_id`, `telegram_user_id`, `display_name_snapshot`, `username_snapshot`, `telegram_role`, `is_known`, `can_create_orders`, `permission_revoked_at`, `first_seen_at`, `last_seen_at`.
- `telegram_webhook_updates`: `update_id` (deduplication key), `update_kind`, `received_at`, `processed_at`, `last_error`. It has no `merchant_id`, because it is ingress bookkeeping for the shared bot.
- `telegram_group_connections`: `merchant_id`, `shop_id`, `telegram_chat_id` (globally unique), `group_title`, `group_type`, `connection_status`, `bot_membership_status`, `bot_admin_status`, `bot_permission_snapshot`, `member_count`, `auto_confirm_orders`, and timestamps.
- `telegram_pairing_codes`: `merchant_id`, `shop_id`, `code_hash`, `status`, `expires_at`, `consumed_at`, `consumed_by_connection_id`. Codes are stored only as hashes.
- `telegram_order_sources`: `merchant_id`, `shop_id`, `order_id`, `telegram_group_connection_id`, Telegram chat, message, user, and update IDs, `original_command`, `auto_confirmed`, and confirmation, cancellation, and expiry timestamps.
- `telegram_callback_tokens`: `merchant_id`, `connection_id`, `order_id`, `action`, `token_hash`, `expires_at`, `consumed_at`, `consumed_by_telegram_user_id`.

## Custom themes and module enablement

`modules` is the platform catalog of module codes. `merchant_modules` says which modules a merchant has enabled, and `shop_modules` says which of those modules a shop uses. Both carry the tenant key.

```mermaid
erDiagram
    merchants ||--o{ merchant_modules : enables
    modules ||--o{ merchant_modules : "catalog code"
    merchants ||--o{ shop_modules : "configures shop"
    shops ||--o{ shop_modules : uses
    modules ||--o{ shop_modules : "catalog code"
    merchants ||--o{ merchant_custom_themes : owns
```

- `modules`: platform-wide catalog with `code`, `name`, `description`, `is_active`. It has no `merchant_id`.
- `merchant_modules`: `merchant_id`, `module_code`, `status`, `enabled_at`, `disabled_at`.
- `shop_modules`: `merchant_id`, `shop_id`, `module_code`.
- `merchant_custom_themes`: `merchant_id`, `name`, `description`, `badge`, `primary_color`, `secondary_color`, `accent_color`, `border_color`, `canvas_color`, `mode`, `is_active`, and timestamps. Color columns are `VARCHAR(9)`.

## AI assistant tables

AI chat data is merchant-scoped. The purge log is platform-level, so it is not tied to any merchant.

```mermaid
erDiagram
    merchants ||--o{ ai_conversations : owns
    user_memberships ||--o{ ai_conversations : opens
    shops o|--o{ ai_conversations : "scoped to"
    ai_conversations ||--o{ ai_messages : contains
    merchants ||--o{ ai_messages : owns
```

- `ai_conversations`: `merchant_id`, `membership_id`, `shop_id` (optional, added by migration 0045), `title`, `created_at`, `updated_at`.
- `ai_messages`: `merchant_id`, `conversation_id`, `membership_id`, `sender_type`, `content`, optional `raw_query_data`, `created_at`.
- `ai_chat_deletion_logs`: platform-level log written by the purge. It records `deleted_by_identity_id`, `deleted_by_email`, `deleted_by_name`, `deleted_at`, `messages_count`, and `conversations_count`. It has no `merchant_id`.
- `merchants.ai_usage_limit` (default 50) and `merchants.ai_usage_count` (default 0) hold each merchant's assistant quota (migration 0047). They are columns on `merchants`, not a separate table.
- `schema.sql` also defines `ai_providers`, `ai_requests`, and `ai_sessions`. No Go code reads or writes them, so do not treat them as implemented.

## Receptionist tables

The public receptionist is platform-level. Its tables do not carry `merchant_id`, because they serve visitors and the Nanonux team, not a merchant tenant. See `internal/receptionist/README.md` for the access model.

```mermaid
erDiagram
    receptionist_conversations ||--o{ receptionist_messages : contains
    receptionist_conversations ||--o{ receptionist_bookings : requests
```

- `receptionist_settings`: one row (`singleton`), with `settings` JSON and the encrypted `refresh_ciphertext`.
- `receptionist_conversations`: `token_hash` (the visitor token is never stored), `name`, `email`, `company`, `created_at`, `updated_at`, `expires_at`.
- `receptionist_messages`: `conversation_id`, `role`, `content`, optional `slots`, `created_at`.
- `receptionist_bookings`: `conversation_id`, `calendar_id`, `starts_at`, `ends_at`, `status`, `payload`, `created_at`.
- `receptionist_daily_usage`: `day` (primary key) and `requests`, for the daily budget.
- `receptionist_oauth_states`: `state_hash`, `verifier_ciphertext`, `expires_at`, for the Google OAuth handshake.

## Merchant backups (migration 0058)

`merchant_backups` holds one row for each uploaded device backup: `id`, `merchant_id`, `device_id`, `file_path`, `file_size_bytes`, `sha256_checksum`, `created_at`. The files are in `BACKUPS_DIR`, not in the database, and the newest seven are kept for each merchant.

## Integrity and tenant rules (migration 0058)

- Row-level security works for a database user without administrator rights. The backend must not connect as a superuser or a `BYPASSRLS` role, because PostgreSQL then ignores every tenant rule. The backend writes a warning at startup when it does.
- Every table with merchant data has forced row-level security.
- A merchant has exactly one default price list.
- Barcodes are compared without regard to upper and lower case or outer spaces.
- Change numbers for synchronization are assigned at commit, one merchant transaction at a time, so a device never passes a change that is not yet visible.
- Customers of one merchant with the same phone number and name were merged into the oldest record. Records that could not be merged safely were left unchanged.
- Exact duplicate indexes and foreign keys were removed, and missing indexes were added.

## Change counters (migration 0063)

`data_change_counters(merchant_id, data_set, scope_id, writer, changes)` counts writes per data set for `GET /changes`. `scope_id` is the shop, or zero for merchant-wide data. `writer` is the database connection that wrote, so that two sales never wait for the same row; rows of closed connections are folded into `writer = 0`. Statement-level triggers (`count_insert`, `count_update`, `count_delete`) on the tables behind the lists call `count_data_change()`. The table holds no business data and has no foreign key, so deleting a merchant does not depend on it. Row-level security limits it to the merchant.
