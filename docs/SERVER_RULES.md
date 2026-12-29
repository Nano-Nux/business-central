# Where server rules are checked

The server checks every rule. The portal and admin also check the rules below
before sending, so people see mistakes sooner. A browser check only knows what
the device has loaded, so it never replaces the server's.

## Also checked in the browser

| Area | Rules |
| --- | --- |
| Every form | Required text is not only spaces; new passwords are at most 72 bytes and at least 8 characters |
| Unique values | Unit, attribute, shop, service, promotion, role, business type, currency and custom field codes; payment type and delivery names; repair presets |
| SKU and barcode | Unique among the first 200 sellable items of the shop that the device has loaded |
| Formats | Attribute, custom field and role codes; currency code and decimal places; Telegram webhook address; booking email |
| Dates | Expiry after manufacture; promotion and warranty end after start; booking date within 60 days |
| Money | Deposit and refund within the total; manual discount within the subtotal; percentages at most 100; tax rate 0 to 100 |
| Stock | Removal at most the quantity on hand; whole quantities for whole units; repair part at most the quantity on hand |
| Serial receipts | 1 to 500 units, 255 characters per value, serial required when tracked, no repeats in the list |
| Repairs | At most 100 devices per ticket, 20 issues and 20 conditions per device, 500 characters each |
| Catalog | Unit conversion joins two different units of one kind; a category cannot sit under itself |
| Booking chat | Message of at most 4,000 bytes; closing hour after opening hour |

Images are resized in the portal before upload, so the size limits are met
without a separate check.

## Checked only by the server

These depend on data or secrets the device does not have, or can change between
loading a page and saving it.

- **Sign-in and access:** passwords, sessions, roles and permissions, shop
  assignment, inactive memberships, who may change whose password, rate limits.
- **Live stock:** available and reserved stock at the moment of sale, cost
  layers, whether a serial or asset is still free, batch and expiry tracking,
  the first stock-in cost for a variant.
- **History:** whether a record was already used and so cannot be deleted or
  changed (products, units, attributes, currencies, payment types, paid or
  refunded orders and repairs).
- **Changes from other devices:** version conflicts, duplicate requests, order
  and payment status changes, custom form versions, repair balances.
- **Uniqueness beyond what is loaded:** other shops' or unloaded records, and
  category or brand web addresses, which the server generates.
- **Money the server calculates:** promotion eligibility, minimums and usage
  limits, sale totals, journal and allocation balances.
- **Sync protocol:** operation identifiers, payload hashes, dependencies,
  batch sizes and checkpoints. Users cannot type these.
- **Database integrity rules** in `schema.sql`: append-only ledgers, records
  that must belong to the same merchant, and inventory movement consistency.
- **Outside services:** Telegram, Google Calendar, AI providers, storage, backup
  checksums and configuration.

## Could be checked in the browser but is not yet

- A scanned stock item (with its own barcode) can be sold only once per line.
- A custom field's minimum, maximum and pattern rules. The portal cannot set
  them today.
- AI chat message, title and audio size limits.
