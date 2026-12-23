# Business Central Mobile

## Current embedded offline setup (2026-10-23)

See [FULLY_OFFLINE setup, build, coverage and acceptance](docs/FULLY_OFFLINE.md).
`./tool/build_offline.ps1` builds the shared portal assets and an offline debug
APK. The bundled portal uses authenticated SQLite requests for retail, serialized
inventory, repair/service workflows, customers, staff, settings, invoices and
reports. Fresh installation provisions a local merchant/shop/owner; repair is
enabled and can be controlled by the local owner in Device modules.
Device backup supports encrypted export. Online-merchant import, replacement-device
recovery UI and physical-device acceptance remain separate limitations documented
in the setup guide. Older standalone bridge descriptions below are historical;
FULLY_OFFLINE exposes authenticated `localRequest`, not raw SQL.

Flutter offline-first container for merchant owners and staff. It shares portal screens through a WebView shell backed by native Drift SQLite and hardware bridges. Embedded workflows reuse portal UI; workflow completeness is tracked separately in the parity matrix.

## Architecture overview

```text
ONLINE:        Flutter WebView -> packaged portal (Android) / hosted portal (iOS) -> backend
                    |                 |
                    |                 +-> portal temporary-offline storage/queue
                    +-> native hardware, preferences and license heartbeat

FULLY_OFFLINE: Flutter WebView -> packaged portal via loopback server
                    |                 |
                    |                 +-> authenticated localRequest bridge
                    |                         -> native Drift SQLite
                    +-> native hardware and preference bridges
```

The packaged portal uses the same operational screens and calls the native
SQLite runtime for supported local workflows. It does not contact the backend or
synchronize. ONLINE uses the packaged portal on Android (the hosted portal on
iOS) and its backend-authoritative workflows; its temporary-offline behavior is owned by the portal. Both modes use
native printer, scanner, file-selection and preference integrations where
supported. Physical-device acceptance is still pending.

## Android ONLINE startup without internet

Android opens the packaged portal in both modes, so the app starts with no
connection. In ONLINE the loopback server passes `APPLICATION_BACKEND_URL` and
`APPLICATION_FILE_SERVER_URL` to the portal through `/runtime-config.js`; the
portal's existing cache and queue handle temporary disconnection. The backend's
`CORS_ORIGIN` must allow `http://127.0.0.1:18765` (`*` does).

Closing the app (backing out or swiping it away) signs the person out of the
screen, and the next launch asks for a password. Home, switching apps and screen
off do not. If Android itself ends the app in the background, that counts as
closed. Cached data and unsynchronized changes are kept. Without internet, the
password works for each account that has signed in online on that device since
its last explicit sign-out. The saved session is encrypted with a key derived
from the password; see `business-central-portal/lib/device-access.ts`.

Portal changes reach Android users only through an app release: run
`npm run build:mobile` in the portal before `flutter build`. Versions that
opened the hosted portal used separate browser storage, so users must
synchronize pending changes before upgrading and then sign in again.

## Runtime operation and storage bridge

In FULLY_OFFLINE mode `BusinessCentralDatabaseChannel` accepts authenticated
`localRequest` operations and rejects raw and legacy database methods. The
ONLINE WebView retains legacy native database bridge methods, including raw
parameterized SQL, for compatibility; those methods do not constitute the hosted
portal's authoritative business store. Native storage persists appearance
preferences and, in ONLINE mode, passes portal session tokens to the license
heartbeat. The portal owns login, refresh and logout.

## Hardware & Peripheral Bridges

- **Thermal Printing (`BusinessCentralPrinterChannel`)**:
  Injected as `window.BusinessCentralNativePrinter`. Relies on `thermal_printer_flutter` for native Bluetooth discovery, connection, and raw ESC/POS byte printing.
- **Barcode Scanning (`BusinessCentralScannerChannel`)**:
  Injected as `window.BusinessCentralNativeScanner`. Launches native camera scanning via `mobile_scanner`, avoiding browser secure-context camera limitations on local HTTP origins.
- **Native File Selector**:
  The Android WebView file input uses the native file picker. Encrypted backup export uses the device share sheet.

## ONLINE services and recovery status

ONLINE opens the portal, packaged on Android and hosted on iOS. The portal owns session refresh and the supported
temporary-offline workflows. The native heartbeat checks the backend merchant
status when it has a token; expired or forbidden tokens are left to portal
sign-in rather than treated as proof of suspension. A previously locked device
with an expired token still needs a supported reauthentication path.

The native OTA and cloud-backup classes are not wired into ONLINE startup or
settings. The bundle manager currently checks a version and serves local assets;
it does not download, verify and atomically install updates with rollback. The
cloud prototype exports native SQLite data as plaintext, uses a multipart field
that does not match the backend, and restores by merging; the hosted portal's
operational state is not represented by that native snapshot. These prototypes
are not a working backup or update workflow.

FULLY_OFFLINE exports encrypted operational snapshots, but does not offer a
restore or replacement-device recovery workflow. See [backup and recovery](docs/BACKUP_RECOVERY.md)
for the required work and the current limitations.

## Testing & Quality

Run analyzer and unit tests:

```bash
flutter analyze
flutter test
```

The test suite includes coverage for:
- Native Database Bridge schema mutations & atomic transactions.
- Native Storage Bridge companion keys and persistence.
- Hardware bridges (printer, scanner, file picker).
- Silent license lockdown & unlock transitions.
- Embedded shelf HTTP static bundle serving and version detection.
- Encrypted backup export and low-level restore behavior (not replacement-device recovery).
- WebView navigation policies, internal origin confinement, and retry mechanisms.

## Independent POS delivery payment

See [delivery payment workflow, financial rules, migration and offline behavior](../docs/DELIVERY_PAYMENT.md).

Embedded transaction detail shares full Edit/permanent Delete with the portal.
`updateTransaction`/`deleteTransaction` validate active local owner membership,
permission and shop scope; stock restoration, record replacement/removal,
optimistic metadata version and hashed idempotency commit in one SQLite
transaction. Fully offline corrections make no network request. Current SQLite
order lines require whole quantities. Scoped deletion markers prevent removed
checkout retries from recreating the sale.
