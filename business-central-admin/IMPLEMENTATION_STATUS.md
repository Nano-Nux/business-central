# Admin Implementation Status

Last reviewed: 2026-08-04

## Current state

- Next.js 16, React, TypeScript, Tailwind/PostCSS, and ESLint are configured.
- Platform administrators authenticate through the backend and see live backend health and merchant-scope counts on the overview.
- The current navigation contains Overview, Users, Roles, Currencies, Business types, and Shops. Merchant creation is embedded in Add User: the default Merchant role provisions a merchant and its owner user atomically.
- Users are listed and managed within a backend-provided merchant scope. Create and update forms use canonical identity/membership fields: email, password, display name, phone, active state, and role IDs. When editing a user with the Merchant role, the edit form also provides fields to edit the merchant's currency, POS complexity level, and Business Central pricing model.
- Add User defaults to the Merchant account role. Merchant mode collects merchant details, POS complexity level (NANO by default, MINI, SIMPLE, or COMPLEX), and Business Central pricing model (Starter by default, Growth, Professional, or Enterprise) and calls `POST /api/v1/admin/merchant-users`; other roles require an existing merchant and show `Please create a merchant first.` when none exists.
- User roles are selected from a multi-select dropdown populated by the selected merchant's backend role records.
- Custom merchant roles support create, list, update, and delete operations with permission assignments from the backend permission catalogue. System roles remain editable but cannot have their stable code changed or be deleted.
- Platform currencies support create, list, update, and delete operations. Referenced currencies are protected from deletion by the backend.
- Business types support platform-admin create, list, update, and delete operations. Shops select one active business type; detailed catalog, unit, conversion, price-list, and variant configuration remains planned.
- Shops support create, list, update, and delete operations under the selected merchant using `X-Merchant-ID`. Shop forms use the canonical name, code, address JSON, timezone, and active fields.
- Parallel authenticated requests share one in-flight refresh operation so rotating refresh tokens are not reused concurrently.

## API integration

- Users: `GET/POST /api/v1/users` and `GET/PATCH/DELETE /api/v1/users/{id}`.
- Merchant owner onboarding: `POST /api/v1/admin/merchant-users`.
- Roles: `GET/POST /api/v1/admin/merchants/{id}/roles`, `GET/PATCH/DELETE /api/v1/admin/merchants/{id}/roles/{roleId}`, and `GET /api/v1/admin/permissions`.
- Currencies: `GET/POST /api/v1/admin/currencies` and `GET/PATCH/DELETE /api/v1/admin/currencies/{code}`.
- Business types: `GET/POST /api/v1/admin/business-types` and `GET/PATCH/DELETE /api/v1/admin/business-types/{id}`.
- Shops: `GET/POST /api/v1/shops` and `GET/PATCH/DELETE /api/v1/shops/{id}` with merchant scope.

## Remaining work

- PWA installability and service-worker behavior.
- Merchant module enablement and module-specific settings.
- Audit-event visibility and browser-level integration tests.

## Validation

- Run `npm run lint` and `npm run build` for admin changes.
- Run backend `go test ./...` when admin work changes or depends on backend contracts.
# Telegram automation increment

`/telegram-groups` provides backend-authorized global visibility and controls for merchant/shop ownership, chat identity, creator snapshots, bot health, member counts, known users, authorized sellers, order activity, errors, and timestamps. Backend audit events remain authoritative.

The Telegram webhook panel reads Telegram's current registration and explicitly registers a public HTTPS backend URL. Backend-only credentials, configuration readiness, pending updates, last delivery errors, and manual status refresh are supported. Registration is restricted to platform administrators and preserves pending updates. Status reads never register automatically.

- The Merchant account POS selector now defaults to NANO and supports all four modes. Existing merchant edits retain their mode.

## Public receptionist increment

`/receptionist` implements paginated full public conversation history, all booking records and detail/linked-transcript views, status filters and approved knowledge/scheduling/quota settings with Google connect/disconnect. Provider configuration is backend-only. No merchant operational workflow is added.

Verification (2026-10-20): ESLint and production build (including TypeScript) passed. The shared six-test Playwright suite verified Admin transcripts/pagination, booking details and links, settings, Google connection launch and signed-out access.
