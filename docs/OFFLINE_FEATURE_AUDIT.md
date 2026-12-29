# Offline feature audit: client portal and backend

Date: 2026-12-29. Code: branch `dec-update`, including uncommitted changes. Updated after the offline fixes.

## How this was checked

- Production build of the portal and a local backend, both from a copy of the code, on a throwaway PostgreSQL database. No remote database or service credentials were used.
- Chrome driven by script: sign in as an owner, wait for "Ready for offline", cut the network, act, reconnect, then read the status of each queued change.
- Backend `go test ./...` with database tests. Three packages failed in the parallel run (a test environment setting and concurrent schema changes) and passed when run one at a time.
- Portal unit tests: 395 of 395 passed. Playwright end-to-end tests were not run.
- The Android app's fully offline mode was not checked.

## 1. The seven broken items

All were fixed and retested offline.

| # | Problem | Now |
|---|---|---|
| 1 | Nothing downloaded in advance | Shop data is saved after sign-in; the top bar shows "Ready for offline" |
| 2 | Detail and edit screens landed on Reports | Sale, stock movement, customer and repair screens open for records never viewed on the device |
| 3 | Screens never opened online landed on Reports | All screens tried open |
| 4 | Product-limited promotion applied to everything | Refused for other products |
| 5 | Sale with a promotion created offline was rejected | Syncs |
| 6 | Barcode scan failed | Works |
| 7 | Adding a brand was refused | Saved and synced |

## 2. Added offline

| Feature | Tried offline and synced |
|---|---|
| Brands: add | Yes (edit and delete not tried) |
| Payment types: add | Yes (edit and delete not tried) |
| Repair presets: add | Yes (edit and delete not tried) |
| Customers: edit | Yes |
| Repair approvals and warranties | Yes |
| Serialized receiving | Sent on reconnect; the server refused the test receipt because that product already had untracked stock |
| Barcode assignment | Assign yes; remove not tried |
| Stock conversion | Yes. Stock is checked by the server on reconnect |
| Custom themes: add | Yes (delete not tried) |
| Repair form fields: add | Yes (deactivate not tried) |
| Correct or delete a past sale | Yes. If the sale changed on the server first, the change is refused and shown under Data sync |
| Hold an order and resume it | Yes (on the device only) |
| Reports | Yes: all dates, saved after sign-in. A date range not opened online will not load |
| Set a pack size, then convert with it | Yes |
| Own profile: name and phone | Yes (password changes stay online) |
| Unsent sales count and total | Yes, on Data sync and Reports |
| Save unsent changes to a file | Download tried; restore covered by a unit test only |

Removing a sale that has not synced already existed: "Remove data" on the Data sync screen.

## 3. Still not available offline

- Signing in again after signing out: the website needs the server for this. A device that stays signed in keeps working offline. No PIN unlock is planned.
- Adding a customer: the server has no such action. Customers come from sales.
- Password changes.
- Reports for a date range that was not opened online.
- Online only by design: sign-up, password reset, staff and roles, card and QR payment confirmation, refunds, Telegram, AI assistant.

## 4. Limits to know

- The download covers the current shop. Record details are limited to 100 per type (1000 for products and customers), and the storage table to 200 rows.
- The download is skipped while changes are waiting to be sent.
- Stock conversions rely on a save-once key that the server keeps for 24 hours. If a conversion reached the server but the reply was lost, and the device then stayed offline longer than that, it could be applied twice.
- The new messages and buttons are in English only.
- A queued sale correction or deletion does not change what the screen shows until it is sent.

## 5. To release

Deploy the backend and the portal together. The portal sends record IDs that only the updated backend honours; an older backend could save a replayed request twice.

`business-central-portal/OFFLINE_AUDIT.md` (2026-08-10) is out of date.
