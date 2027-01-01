# Changelog

This is the chronological record of meaningful repository and feature changes. Use project-level `IMPLEMENTATION_STATUS.md` for current state and this file for history.

## 2026-12-31

- **Online shops dated a repair's waiting period by the UTC day.** It now uses the shop's own day (`shops.timezone`, UTC when missing or unknown). Shops ahead of UTC (Myanmar, Thailand) no longer get yesterday as the start and one day too many in the morning; shops behind UTC can save a same-day ticket in the evening. No migration. Release the backend and portal; the app's built-in offline shop was already correct.
  - A ticket saved while offline now carries `received_at`, so one synced later is dated from when it was taken in, not when it arrived. Tickets synchronized through `/sync` use the device's `client_created_at`. A ticket queued by an older portal has neither and is dated from its end date and day count.
  - Existing rows are not rewritten. Tickets saved earlier can keep a start date one day early (shops ahead of UTC, before 06:30–07:00 local) or one day late (shops behind UTC, evening), and late-synced ones can start on the sync day.

## 2026-12-31

Found while testing the Android app on a phone.

- **The sold products came back into the cart** (app only): after a sale the app opened Transaction history before the empty cart was saved, so the next sale sold them again, with the previous customer's name. The empty cart is now saved at once.
- **Every offline sale showed an error on Android** and kept the cart, although the sale was queued: the app's native copy read the quantity text as a number. Fixed in the app and in the portal, so installed apps are also covered by a portal update.
- **Successful offline changes were recorded as `CONFLICT` on the server**, and a device that lost the first answer showed a conflict. **Migration `0064_sync_operation_status` is new**; release the backend first.
- **The Profit column showed 0.00 in the fully offline app** (Storage and POS rows): it now shows retail price minus original price, or 0 when there is no original price.
- **Download PDF did nothing in the Android app:** the web view ignores downloads made by the page. The app now saves invoice PDFs (and the unsent-changes backup) to Downloads, or opens the share sheet on iOS and Android 9 or older. An app without this needs updating; a portal update alone only shows that message.
- **A new fully offline shop was always on `UTC`:** it now takes the phone's time zone, and a shop left on the automatic `UTC` takes it once. A zone the owner saved is kept.
- **A fully offline repair ticket could be refused** ("Waiting days and end date must agree") when the shop's day differed from the UTC day. The waiting start is now the shop's day.
- **Print did nothing in the mobile app** (invoice, repair invoice, stock history, transaction history): the web view ignores `window.print()`. The app now opens the system print screen, which also offers "Save as PDF". Browsers print as before, and the thermal printer buttons are unchanged. An installed app without this needs updating and says so. 
- **Printed invoices lost their end or came out blank** (browsers and app): a long invoice lost its last items and total, and in the app one opened from a repair ticket was blank. An invoice in a pop-up now prints alone on as many pages as it needs.

## 2026-12-30

- One-call loading and changes from other devices. **Migration `0063_data_change_counters` is new**; release the backend first. Older apps keep working: no existing call or field changed.
  - **Products and stock:** `GET /catalog/shared-list` answers products, variants, sale items, stock rows and serialized items of a shop together, with a fingerprint that returns "not modified". The portal keeps one copy for all screens, pages and searches it on the device, and shows it at once.
  - **Change check:** `GET /changes` answers one version per data set. Database triggers count every write, so no write path is missed. The portal asks about every 20 seconds while visible, on return, after its own save and before payment, and reloads only what changed. Open sale and stock movement pages update too, without closing a form.
  - **Small lists and repair tickets:** `GET /batch` runs up to 40 list reads in one call, each with its own permission check. Categories, brands, units, payment types and similar lists, the customer list, and the eight lists of a repair ticket use it. Lists that only the new-ticket form shows load when the form opens.
  - **History:** `GET /transaction-history-details` and `GET /inventory/movement-details` read up to 50 records at once, with the same queries as the single reads. The offline download uses them, the invoice list and the customer list instead of one call per record. Searches on Storage and Transaction history wait 300 ms after typing stops.
  - **Fewer database queries:** variant images, user roles and sale quote lines are read with one query instead of one per row.
  - **Fixed:** on phones the top bar squeezed the sync status to nothing when "Review sync" and the offline button were both shown.

- Speed of the backend, portal, and mobile app. No database migration is needed.
  - **Backend:** statements that belong together travel to the database in one message, so a request waits for a remote database far less often. Product, customer, price, stock, and movement lists read only the requested page. `page_size` may be up to 500 (was 100).
  - **Portal loading:** renewing a session or a synchronization without changes no longer reloads every list. The workspace opens with the saved merchant and shop settings while the current ones are requested.
  - **Offline copy:** the download for offline use waits while a screen is loading and reads each list once. Details of a product, customer, sale, or repair are read again when its row in a list changed, and all of them every 4 hours (was every 15 minutes).
  - **Mobile app:** it checks its packaged files only once per version, keeps compiled screens between launches, and loads the first screen before the others. The local database uses write-ahead logging. The app must be built again with the current portal bundle.

## 2026-12-29

- **Staff can stock in, in all four modes.** Storage has a Stock in button for them, with no cost field; the latest cost applies. Removing stock, serialized receipts and naming costs stay with the owner.
- **Staff can see Reports and transaction details.** They see selling prices and totals only; original prices, cost of goods, profit and margin are removed by the server and by the offline app, not just hidden on screen. Editing or deleting a sale stays with the owner.
- **Mistakes show before saving, and server refusals show on screen.** Forms in the portal and admin check more rules before sending (see [SERVER_RULES.md](SERVER_RULES.md)), and a refused synced change now shows a red message with the reason.
- Speed, and one payment fix:
  - **Fixed:** after five deposits or final payments on one database connection, further ones were refused with "Payment exceeds the remaining repair balance".
  - **Lists:** the repair list, repair detail, and invoice list read their details for all rows together.
  - **Network:** the backend compresses responses and lets browsers cache CORS permission for two hours.
  - **Portal saves:** identical reads in progress share one request, a change saved during a running sync is sent right after it, and offline change notices are grouped.

- End-to-end check of the backend, portal, and admin, with fixes. Migrations `0061_finite_numbers` (numeric columns refuse NaN and Infinity) and `0062_audit_events_insert` (roles without write access can still record audit events) are new.
  - **Accounts:** new users need a bare email address and a password of 8 to 72 bytes; merchant names cannot be blank.
  - **Roles:** a user who is not the owner cannot edit a role above their own access, add permissions they do not have, or use the codes `merchant`, `owner`, and `admin`.
  - **Orders:** only the owner can delete service and repair orders, and never one with recorded payments. Invalid deposits are refused. Deleting a missing record returns 404.
  - **Input:** unknown shop modules are refused, an expiry date cannot be before the manufacture date, and a platform admin without a merchant gets a clear 400 instead of a server error.
  - **Portal:** receipts and history show delivery payment only for deliveries, staff opening `/stock-in` land on Storage, long SKUs wrap on POS tiles, and the guide no longer crashes for Nano shops.
  - **Telegram:** staff can open Automations to review groups and orders. Pausing, disconnecting, and revoking sellers are now owner-only, in the portal and the API.
  - **Admin:** the account type that creates a new business is labelled as such.

## 2026-12-24

- New switch "Share merchant products" for each shop, in the admin create and edit forms. On (the default) uses the merchant's shared products; off gives the shop its own product list. Migration `0060_shop_product_lists` is new, and rules are in `API_CONTRACT.md` ("Product list of a shop"). The mobile app must be built again with the current portal bundle.
- Second check of all projects; findings and results are in `PROJECT_AUDIT.md` ("Second check"). Migration `0059_sale_rules_and_indexes` and mobile schema version 29 are new.
  - **Sales:** a retried sale or refund returns the saved result instead of a rejection or a second sale. Unpriced items are refused. Refunded sales, returned repair deposits, and free repairs show the right payment status. Corrections keep dates and promotions.
  - **Speed:** history, invoices, reports, and product lists no longer run a query for each row, on the server and in the offline app.
  - **Permissions:** the backend enforces what the portal only hid from staff: products, prices, promotions, deliveries, and other shops.
  - **Promotions:** limiting a promotion to a whole product works, and server, portal, and offline app apply the limit in the same way.
  - **Offline app:** a backup file can be restored on a new installation. The app must be built again with the current portal bundle.
  - **Screens:** admin errors appear inside the open form; history filters are folded on phones; Storage values have labels on phones.

- Fixed the findings of `PROJECT_AUDIT.md` in the backend, portal, admin, and mobile app; the result of each finding is recorded in that file. Migration `0058_tenant_rls_backups_and_integrity` is new. Behaviour changes for clients are in `API_CONTRACT.md` ("Rule changes of 2026-12-24"), and report definitions are in the new `REPORTS.md`.
- Added `deploy/harden-database-role.sql`, which moves the backend to a database user without administrator rights.

## 2026-12-22

- Documentation reconciled with backend code (documentation only; no code, schema, or API behavior changed):
  - `business-central-backend/docs/openapi.yaml`: added the routes that existed in code but were missing from the spec. These cover business-type configuration, AI platform maintenance, Telegram tenant and platform-admin group and order routes, barcodes and POS barcode lookup, inventory assets and stock conversions, merchant backups, the public portal bundle, promotions, price lists and prices, and roles. Also added the matching schemas and tags, and fixed YAML errors that `redocly lint` reported. The spec now lints without errors.
  - `API_CONTRACT.md`: added a route coverage index. It lists the new routes and states that single-record GET routes for promotions, price lists, and barcodes are not implemented.
  - `DATABASE_DEVELOPMENT.md` and `business-central-backend/README.md`: documented `internal/database/migrations.go` as the authoritative migration runner. Recorded that `migrations/` is a reference copy, the duplicate `0032` prefix, the orphan `0032_remove_merchant_timezone.sql`, and the runner versions with no reference file.
  - `ERD.md`: added sections for synchronization and idempotency tables, inventory serial, asset, and identifier tables, stock conversion, promotions, the Telegram table reference, custom themes and module enablement, AI assistant, receptionist, and merchant backups. Flagged that `merchant_backups` is used by code but has no DDL in the repository.
  - `business-central-backend/.env.example`: removed the unused `GROQ_CLOUD_API_KEY` entry.
  - `business-central-backend/README.md`: added a test environment variable section covering `RUN_DB_TESTS`, `RUN_API_DB_TESTS`, `RUN_LIVE_AI_TESTS`, `RECEPTIONIST_TEST_DATABASE_URL`, `RECEPTIONIST_LIVE_EVAL_KEY`, and `RECEPTIONIST_LIVE_EVAL_MODEL`.

## 2026-09-23

- `business_central_mobile` and `business-central-portal` Full Integration & Bridge Hardening (`business_central_mobile`, `business-central-portal`):
  - **Bridge Script Injection & Chaining**: Hardened bridge script injection across all 5 JavaScript channels (`BusinessCentralDatabaseChannel`, `BusinessCentralStorageChannel`, `BusinessCentralPrinterChannel`, `BusinessCentralScannerChannel`, `BusinessCentralRefreshChannel`, `NativeFileSelectorBridge`). Bridge scripts are injected on both `onPageStarted` and `onPageFinished` to eliminate early React 19 hydration race conditions. Added resolver chaining (`prevResolver`) and defensive `typeof` checks to ensure callback resolvers are never overwritten or dropped.
  - **Database Bridge Parity**:
    - Fixed SQLite unique constraint error during offline customer update in `NativeDatabaseBridge`: customer updates now check for existing `LocalCanonicalRecords` by `(merchant_id, 'customer', entity_id)` to preserve the existing record UUID and creation timestamp upon upsert.
    - Resolved POS inventory movement key collisions on multi-line checkouts with identical variants: switched eventKey from `pos_sale_${orderId}_${variantId}` to `pos_sale_${orderId}_${lineId}` so multiple lines for the same SKU/variant receive distinct inventory deductions.
    - Supported `provisional_id` fallback when `id` is not pre-assigned on POS order checkout.
    - Added variant barcode and SKU searching to `getProducts` so hardware scanners and SKU lookups locate items directly from the SQLite catalog.
    - Added `deleteProduct` and `getOrder` operations across both Dart `NativeDatabaseBridge` and TypeScript `nativeDb`.
    - Harmonized theme and layout persistence with bidirectional companion key synchronization (`bc.theme` $\leftrightarrow$ `theme`, `bc.layout` $\leftrightarrow$ `layout`).
  - **Auth & Silent License Validator Linkage**: Synchronized `bc.access_token` and `bc.merchant_id` to `nativeStorageBridge()` upon login/session hydration in `auth.tsx`, linking portal credentials directly to the mobile background `SilentLicenseValidator` without duplicate auth prompts.
  - **Asset Serving & Navigation**: Added MIME type mappings (`.webp`, `.woff`, `.woff2`, `.ttf`, `.wasm`) to the embedded static HTTP server in `PortalBundleManager`. Allowed `about:` URL schemes in `WebViewNavigationPolicy`. Added automatic fallback to `.env.example` when `.env` is absent.
  - **Verification & Testing**: Added 7 comprehensive test cases in `native_database_bridge_test.dart` and 2 in `native-database.test.ts`. Passed 100% of all 63 Dart tests, 100% of all 171 portal tests, `flutter analyze` (0 issues), `npx tsc --noEmit` (0 errors), `dart format` (clean), and `prettier --check` (clean).

- Stock History Staff Detail Guard & Transaction History Stock Removal in `business-central-backend` and `business-central-portal` (`repository.go`, `components/operations-pages.tsx`, `components/history-detail-page.tsx`, `components/transaction-history-page.tsx`, `themes/default-theme/components.css`):
  - Hid "Detail button" in Stock History (`/stock-movements`) for staff accounts: table now shows only immutable reference codes to staff, while merchant administrators see the modern `.history-detail-btn` pill button with eye icon. Added access restriction guard in `MovementDetailPage` preventing staff from viewing wholesale FIFO cost allocations and ledger breakdowns.
  - Completely removed all stock movement rows (both stock-in receipts and stock-out sale movements) from Transaction History (`/transaction-history` and backend `transactionHistoryBase` query): all inventory movements are now exclusively segregated into Stock History (`/stock-movements`). Transaction History is focused purely on canonical customer transactions (`TRANSACTION` sales orders, `REFUND` customer returns, and `REPAIR_CHECKOUT` service payments).
  - Replaced the previous "Stock events" stat card with a dedicated "Refunds" stat card tracking customer returns, and removed `STOCK_IN`/`STOCK_OUT` from the event filter dropdown.
  - Fixed customer column fallback bug in `transaction-history-page.tsx`: walk-in orders with unrecorded phone numbers now fall back to `"No phone recorded"` instead of mistakenly printing the order description string into both the customer and product columns.
  - Redesigned "View detail" action from a generic text link into a distinct, modern pill button (`.history-detail-btn`) with an eye icon (`<Icon name="eye" size={13} />`), subtle border, soft surface tint, and smooth hover elevation with brand border/color transition.

- Reports & Financial Children Pages in `business-central-portal` (`components/reports-page.tsx`, `components/transaction-history-page.tsx`, `components/history-detail-page.tsx`, `themes/default-theme/components.css`, `themes/default-theme/refinements.css`, `themes/default-theme/responsive.css`):
  - Made the main `/reports` page and all its sub-views/tabs (*Overview*, *Per day / Daily Summary*, *Per week / Weekly Summary*, *Per month / Monthly Summary*), plus linked children (*Transaction history* `/transaction-history`, *Transaction detail* `/transaction-history/[id]`, and *Stock movement detail* `/stock-movements/[id]`) fully mobile responsive across all viewport sizes (iPhone 375px/390px, narrow 320px, tablet 768px).
  - Fixed 1027px viewport blowout bug in Sales Analysis chart when viewing multi-day ranges (30/90 days): wrapped `.report-chart` in a fluid horizontally scrollable container with `min-width: 0`, `max-width: 100%`, and set `min-width: 32px` per `.report-bar` with touch panning and subtle scrollbar.
  - Implemented smooth, touch-friendly horizontal scrolling on `.report-tabs` with hidden scrollbar and `flex-shrink: 0` pill buttons, eliminating tab truncation on mobile.
  - Redesigned `.report-summary-metrics` on mobile into a clean, adaptive 3-column chip grid (collapsing to single column on narrow <=360px screens) with distinct white cards, subtle borders, and truncation safeguards.
  - Enhanced `.report-table` with sticky first columns (pinned period label with background and subtle elevation shadow), allowing effortless left-to-right swiping across all financial metrics (Transactions, Revenue, COGS, Gross profit, Average order) without losing date context.
  - Added responsive grid and full-width stacking for `history-toolbar` search and filter selects, eliminating orphaned or misaligned dropdowns.
  - Formatted `.transaction-financial-grid` into a compact 2x2 grid on mobile viewports down to 340px, saving vertical space while preserving readability.
  - Added sticky first column support for `.history-table` and `.transaction-detail-table`.
  - Audited with automated multi-viewport Playwright script across 375px, 320px, and 768px viewports with zero horizontal overflow blowout detected (`scrollWidth === window.innerWidth`).
  - Passed all 169 Vitest unit tests, `tsc --noEmit`, and ESLint.
- Catalog Main Hub in `business-central-portal` (`app/(workspace)/catalog/page.tsx`, `themes/default-theme/products.css`):
  - Elevated the primary "Products" card to span the full row (`grid-column: 1 / -1`) at the top of `.catalog-grid` for clear visual prominence over secondary taxonomy and pricing modules (*Categories*, *Brands*, *Units*, *Unit conversions*, *Pricing*).
  - Styled "Products" with a distinct, rich Royal Blue to Electric Azure gradient (`#1e40af` to `#2563eb` to `#0284c7`), frosted glass icon container, high-contrast typography, `PRIMARY CATALOG` badge, and interactive `Open products →` action button.
  - Added responsive adaptations for mobile viewports (`@media (max-width: 640px)`) with circular chevron control.
  - Added multi-language translations (`products_title`, `primary_catalog`, `open_products`, and context-aware descriptions) in English, Thai, and Burmese (`en.ts`, `th.ts`, `my.ts`).
- Repair Main Hub in `business-central-portal` (`components/repair-hub-page.tsx`, `themes/default-theme/repairs.css`):
  - Made the primary "Repair desk" card span the full row (`grid-column: 1 / -1`) across `.settings-grid` for clear visual prominence over secondary modules.
  - Styled "Repair desk" with a distinct, rich emerald-teal gradient (`#059669` to `#0d9488` to `#047857`), frosted glass icon container, crisp high-contrast typography, `PRIMARY DESK` badge, and interactive `Open desk →` action button.
  - Added responsive adaptations for mobile viewports (`@media (max-width: 640px)`) with comfortable text breathing room and circular icon action button.
  - Added multi-language translations (`primary_desk`, `open_desk`) in English, Thai, and Burmese (`en.ts`, `th.ts`, `my.ts`).

## 2026-09-22

- Added per-merchant AI usage limits and query tracking (`ai_usage_limit`, default `50`, and `ai_usage_count`) across canonical schema and versioned migration `0047_ai_merchant_usage_limit.sql`.
- Backend enforcement:
  - Added atomic quota check in `internal/ai/application/service.go` returning HTTP 403 `AI_USAGE_LIMIT_EXCEEDED` when `ai_usage_count >= ai_usage_limit`.
  - Added `GET /api/v1/ai/usage` endpoint for merchant clients to inspect quota status.
  - Added usage count increment on successful AI responses.
  - Sanitized `updateCurrentMerchant` in `internal/auth/adapters/inbound/http/handler.go` to prevent tenant users from altering their own limit or count.
- Admin app (`business-central-admin`):
  - Added AI Usage badge (`AI Usage: <count>/<limit>`) and "Edit Limit" action to merchants directory (`/merchants`).
  - Added modal dialog for platform administrators to adjust merchant limit and optionally reset usage count.
- Portal app (`business-central-portal`):
  - Added AI usage indicators to AI Assistant workspace (`/ai-assistant`), displaying query meter in header and sidebar.
  - Disabled chat input, voice recording, and send buttons with clear guidance when merchant quota is reached.
- In POS-mini mode, removed the `code` input field from the repair service creation modal in `business-central-portal` (`components/repair-catalog-page.tsx`) and updated offline repair catalog types.
- Made `code` optional in `business-central-backend`:
  - Dropped `NOT NULL` constraint on `service_catalog.code` via migration `0048_optional_service_catalog_code.sql` and updated `schema.sql`.
  - Updated `ServiceDefinitionRequest.Code` to optional `*string` and removed `code` requirement in `CreateServiceCatalog` and `UpdateServiceCatalog`.
  - Updated queries in `repository.go` (`ListServiceCatalog`, `CreateServiceCatalog`, `UpdateServiceCatalog`, `resolveRepairServiceItems`) with `COALESCE(code, '')` to handle null codes safely.
- Refactored repair ticket creation modal form UI in `business-central-portal` (`components/repairs-page.tsx`, `themes/default-theme/products.css`):
  - POS-Mini (`Fast Intake`): Single-screen streamlined intake for primary contact, device, and pricing with expandable advanced options drawer, plus multi-device intake support (`+ Add another device to this ticket`) with dynamic price aggregation.
  - POS-Simple (`Standard Intake`): Structured 3-card layout separating Customer & Device, Services & Parts, and Payment & Pricing.
  - POS-Complex (`Enterprise Depot`): Multi-device ticket builder with section navigation pills (`1. Customer & Devices`, `2. Services & Parts`, `3. Payment & Total`), searchable inventory parts picker, and itemized billing breakdown.
- Implemented full mobile responsiveness across all repair ticket CRUD UI touchpoints:
  - Create modal: Full-width sheet on mobile (`100vw`, 0 horizontal overflow blowout), sticky footer action buttons, safe-area inset padding, and horizontally scrollable step tabs.
  - Read (Desk / Hub): Adaptive summary metric cards, fluid search & filter toolbar, touch-friendly `.repair-row-actions` buttons, and horizontal table container.
  - Read (Ticket Details Drawer): Stacked customer & financials header, 2-column mobile status grid, and responsive subforms (diagnostics, parts, warranties, payments).
  - Update (`/repairs/[id]/edit`): Single-column mobile stacking, responsive financial metrics grid, and sticky bottom save bar.
  - Sub-modals: Full-width responsive dialogs for "Record final payment", "Use stock part", and thermal invoice print preview.
- Validation: Ran Playwright multi-device repair E2E test (passed), mobile responsive E2E test across all CRUD actions on iPhone 13 viewport (`375x812`, 0 blowout, passed), TypeScript type check (`npx tsc --noEmit`, passed), ESLint (passed), and portal unit tests (39 test files, 169 unit tests passed).
- Validation: Ran `go test ./...` in `business-central-backend` (all passed), `npx tsc --noEmit` and `npm test` in `business-central-portal` (all passed).

## 2026-09-19

- Added `business_central_pricing_model` to `merchants` table across schema and versioned migration `0043_business_central_pricing_model.sql`.
- Supported 4 pricing models: `Starter` (default), `Growth`, `Professional`, and `Enterprise`.
- Integrated pricing model assignment into platform-admin merchant provisioning (`POST /api/v1/admin/merchants` and `POST /api/v1/admin/merchant-users`), merchant updates (`PATCH /api/v1/admin/merchants/{id}`), and merchant reads (`GET /api/v1/admin/merchants` and `GET /api/v1/merchant`).
- Added pricing model selection UI to platform-admin merchant user creation and edit modal in `business-central-admin`, and displayed pricing model in the merchants directory.
- Added "Nanonux Ai Assistant" (AI name: "Nanonux AI") for natural language and voice-driven business intelligence and merchant database querying.
  - Implemented Gemini tool calling (`gemini-3.5-flash-lite`, fallback `gemini-3.1-flash-lite`) and response humanizer (`gemma-4-31b`, fallback `gemma-4-27b`) with read-only SQL validation and semantic HTML output.
  - Added user-scoped conversation tracking (`ai_conversations`, `ai_messages`) preventing cross-user history sharing.
  - Added platform admin toggle (`ai_assistant_enabled` on `merchants`, migration `0044_ai_assistant.sql`) and merchant-level staff permission toggle (`ai.chat`, default off).
  - Built full-featured interactive chat workspace in `business-central-portal` (`/ai-assistant`) with voice speech recognition, MediaRecorder transcription, conversation history, and rich HTML tables.

## 2026-08-08

- Backend/portal temporary offline: added typed provisional POS checkout with
  durable complete snapshots, device-local stock reservation, canonical cash
  reconciliation, explicit external-payment authorization limits, audit, and
  ordered change publication.
- Synchronization: added shop-scoped ordered changes, explicit change type,
  persisted pull checkpoints, authorization-change quarantine, and migrations
  `0020`/`0021` to the runtime migration registry.
- Direct writes: shop settings, deliveries, product metadata, repair
  diagnostics, and POS orders publish ordered changes in their transaction.
- PWA validation: expanded shell precaching and added production Playwright
  install/upgrade/offline-launch/mutation/restart/stock-reservation tests.
- Status: the all-workflow objective remains partial; missing policies are
  itemized in `TEMPORARY_OFFLINE_CAPABILITY_MATRIX.md`.

## 2026-08-04

- Added repository-wide business, architecture, workflow, environment, security, module, testing, API, authorization, database, offline-sync, and UI/UX documentation.
- Added project feature inventories and implementation status records.
- Connected repairs to specialized service orders and canonical `SERVICE` orders in the database design.
- Documented the canonical payment relationship: repair → service order → order → payments/refunds.

## Entry format

```text
## YYYY-MM-DD
- Project/feature: change
- Validation: commands or tests
- Follow-up: known limitation or next step
```
