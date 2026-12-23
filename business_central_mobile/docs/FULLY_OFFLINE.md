# Embedded offline setup

The Flutter `FULLY_OFFLINE` entry point installs the portal assets bundled with
the app and opens `http://127.0.0.1:18765`. It ignores the hosted portal/backend
URLs. The loopback listener serves application assets only. All business requests
cross `BusinessCentralDatabaseChannel` as authenticated `localRequest` messages
and execute in Drift SQLite. It is not another HTTP backend.

## Build and run

From the mobile directory on Windows:

```powershell
./tool/build_offline.ps1
```

This builds the shared portal screens with the embedded Vite target, generates
the Flutter asset directory list, selects `FULLY_OFFLINE` in the local `.env`,
and builds a debug APK. Use `-Release` for your configured release signing or
`-Target appbundle`; iOS builds require a Mac. Generated portal assets are not
committed. Rebuild them whenever the portal changes.

SQLite uses the package's bundled native engine on every target, including
Android. It does not depend on Android's private system `libsqlite.so` (see
[Android native-library restrictions](https://developer.android.com/about/versions/nougat/android-7.0-changes#ndk)).
The build hook downloads and verifies platform binaries during development;
the installed app does not download a database engine at runtime.

For manual development, run `npm run build:mobile` in the portal, set
`APPLICATION_NETWORK_ENVIRONMENT=FULLY_OFFLINE` and
`APPLICATION_ENVIRONMENT=production` in mobile `.env`, then run `flutter pub get`
and `flutter run`. A hosted portal, Next server and backend are unnecessary.

The first launch uses the shared portal login page to create the local merchant,
shop and owner email/password. Initial currency choices are USD, MMK and THB;
the initial POS mode is Nano. Subsequent launches use the same login form for
owners and shop-assigned staff. Passwords use salted Argon2id with the original
local credential parameters (19 MiB, two iterations, one lane, 32-byte hash).
Sessions are checked against active SQLite identities/memberships on every
request. The owner can create staff and reset their passwords in Staff accounts.

## Local workflow coverage

- Merchant/shop settings, POS modes, local owner/staff login and profile changes.
- Products, standard and extra variants, categories, brands, units, attributes,
  retail pricing, customers, delivery options, and uploaded product images.
- Stock receipts/reductions, movement history, pack setup/conversion, stock and
  FIFO costs in the same SQLite database used by checkout.
- Atomic cash checkout, product barcode lookup, invoices, transaction history,
  delivery collection, owner corrections/deletion, and fresh financial reports.
- Serialized/unit stock receiving, unique tags and serials, barcode assignment,
  per-unit POS selection, identity-preserving corrections/deletion, and FIFO costs.
- Repair catalog/categories, issue/condition presets, repeatable device/work-item
  intake, versioned custom fields, waiting periods, local images, diagnostics,
  approvals, warranties, service/part promotions, billing/details/status edits,
  deposits, final payments, refunds and canonical repair invoices/reports.
- Serialized replacement parts require the actual available asset and quantity
  one; using a part consumes its stock, identity and FIFO cost atomically.
- Native scanner and thermal-printer bridges remain the shared hardware path.

Typed/deferred portal mutations commit locally and return a local acknowledgement;
they never enter a synchronization outbox. IndexedDB holds disposable web-view
projections, not an independent business database. Cart metadata and business
records persist in SQLite. A stable local origin preserves browser sessions and
appearance preferences across restarts. App upgrades install assets separately
from the business database.

The embedded target reuses portal pages/components/CSS. Small adapters replace
Next navigation and image transport, so dynamic entity URLs work without a Next
server or build-time entity IDs. The hosted Next build remains separate.

## Boundaries and verification

The embedded runtime covers the current operational portal modules: retail,
inventory, customers/deliveries, staff/settings, reports and repair services.
Fresh setup enables repair. The local owner can change the selected shop's repair
availability under **Settings > Device modules**; disabled shops reject repair
mutations, including replay attempts. In ONLINE deployments module enablement
continues to belong to the platform administrator.

The installation provisions a new independent local merchant. Importing an
existing online merchant is not provided by this setup. Batch/expiry purchasing
and other backend-only capabilities without operational portal screens are not
newly exposed here. Unsupported operations fail explicitly.

Serialized stock is received through **Products & storage > Serialized stock >
Receive serialized stock**. Enter one unit per line as `tag, serial, barcode`;
barcode is optional and defaults to the asset tag. Existing untraced stock must
be reconciled before per-unit tracking can be enabled. Receipt retry keys are
stable; any duplicate unit rolls back the entire receipt. Serial identity follows
the unit through checkout or a repair part, with the same canonical movement and
order IDs. Web temporary-offline queues reject serialized sales/parts; the
FULLY_OFFLINE native path commits them directly.

The bundle server uses a content security policy restricted to local resources,
and the native database bridge rejects raw/legacy SQL methods in this mode.
Heartbeat, OTA download and cloud backup services are not started by this entry
point. Existing ONLINE behavior remains available by selecting ONLINE in `.env`.

ONLINE opens the same packaged portal on Android (hosted on iOS); OTA bundle installation and cloud backup are
not wired. The bundle prototype lacks verified atomic installation and rollback.
The cloud prototype does not represent hosted portal state and is not a safe
recovery path. See [backup and recovery](BACKUP_RECOVERY.md).

Local encrypted backup exports retain the existing schema version. An optional,
merchant-scoped `runtime_metadata` collection now preserves replay receipts,
transaction versions and deleted-checkout markers. Older backups without this
collection remain readable. Credentials, sessions and foreign-merchant markers
are excluded. Owners can export a password-protected snapshot through Settings →
Device backup and save/share the encrypted file using the device sheet. Passwords
must contain at least 12 characters and are never stored. Device file-sheet
acceptance is still pending. Restore UI and recovery onto a newly provisioned
device remain open: the existing low-level merge restore must not be used as a
point-in-time rollback because newer stock/FIFO records could remain.

```powershell
flutter analyze
flutter test
$env:RUN_MOBILE_BROWSER_TESTS='1'
flutter test test/local_portal_browser_test.dart
```

Build the portal assets first and install portal dependencies/Playwright Chromium
before the browser acceptance test. That test runs the actual bundle and SQLite
adapter through a test-only bridge transport. It covers first setup, product and opening stock creation, checkout, serialized
receiving/sales, repair catalog/intake/payment, dynamic edit routes, fresh reports
and reload with zero external requests. Native runtime tests reopen an on-disk database and cover authorization,
idempotency, rollback, FIFO, pack-conversion rounding, correction and deletion.
Android/iOS WebView startup, physical scanning/printing, release upgrades and
device recovery still require device acceptance; browser tests do not substitute
for those checks.

## Persistence and backend compatibility

SQLite remains schema version 28. Canonical extension records retain service,
repair, per-unit identity and order-line fields that legacy typed tables do not
contain. They reference the existing merchant, customer, order, payment and
inventory IDs. All native mutations enforce current identity/membership scope;
credential/session records and raw SQL are not exposed through the operational bridge.
Encrypted exports include these records and merchant-scoped idempotency markers.

The matching hosted workflow adds `POST /inventory/serialized-receipts` and
optional repair-part `asset_id`. Existing PostgreSQL deployments must apply
`business-central-backend/migrations/0057_inventory_identity_trigger_scope.sql`:
it fixes table-specific identity trigger validation and derives serial movement
links when an asset moves. Fresh `schema.sql` includes the same definitions.
The migration does not add tables/columns or change existing IDs. Transaction
history now establishes its tenant context before reading under PostgreSQL RLS.

## Build validation record (2026-10-23)

- Flutter: analyzer reports zero issues; all 87 tests pass with browser acceptance
  enabled at 390px phone width (desktop 1280px acceptance also passed).
- Portal: 339 unit tests across 48 files; hosted Next production build and
  TypeScript check passed. Changed embedded/module files pass ESLint. Full
  repository ESLint still reports 13 existing errors in unchanged i18n, native
  bridge/test and translation files.
- PostgreSQL: fresh schema load plus owner/RLS serialized receipt, retry/conflict,
  duplicate rollback, POS/FIFO/history and serialized repair integration passed.
  Existing database stock conversion/reduction, transaction correction, storage
  and delivery-payment integration checks passed in an isolated local cluster.
- Shared bundle browser: retail, serialized receiving/sale, repair catalog,
  intake/payment, dynamic edit page, backup settings and refreshed reports
  passed with no external requests.
- Device acceptance still requires an actual Android/iOS device; no scanner,
  thermal printer, file sheet or release-upgrade result is inferred from desktop
  browser or native unit tests.

The final Android debug artifact is
`build/app/outputs/flutter-apk/app-debug.apk` (230,763,444 bytes), with
`FULLY_OFFLINE` verified inside the APK. The bundled portal manifest matches
`a5081bf495a80657a19190dfc711f242111fde2a5481d5071a0ae30a192aaa26`.
SQLite native libraries are packaged for arm64-v8a, armeabi-v7a and x86_64.
APK SHA-256:
`a9a143e5470b6a474941e301c2e1737d56867ff63e0bdbd2707ccd62f180af85`.
