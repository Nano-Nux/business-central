# System Map

```text
Platform administrator ── business-central-admin ──┐
                                                   │
Merchant / manager / staff ── business-central-portal ── business-central-backend
                              business_central_mobile ────┘

Public visitors ── business-central-public-facing
```

## Ownership

| Project | Owns | Must not own |
|---|---|---|
| Backend | APIs, authentication, authorization, domain rules, module rules, persistence, sync protocol | UI-only behavior or a second source of truth |
| Admin | Platform administration UI and merchant/module management UI | Merchant operational workflows or duplicated business rules |
| Portal | Web dashboard/POS experience for merchant users | Backend business decisions |
| Mobile | Native dashboard/POS, local SQLite, `ONLINE`-mode queue/sync client, `FULLY_OFFLINE` local runtime | A different business workflow or backend connection in `FULLY_OFFLINE` mode |
| Public-facing | Marketing and public landing content | Authenticated merchant operations |

## Communication

- Admin, portal, and mobile communicate with the backend through its APIs.
- The backend is authoritative for permissions, module enablement, validation, state transitions, and persistent data.
- In `ONLINE` mode, the Flutter WebView loads the hosted portal. Its temporary offline workflows use the portal's IndexedDB queue and reconcile eligible changes when the backend is reachable. The native heartbeat checks `GET /api/v1/merchants/me/status` for merchant suspension.
- The backend exposes bundle version and merchant backup endpoints. The mobile app uses its packaged bundle in `FULLY_OFFLINE`; Android ONLINE can also install newer bundles in the app. Device cloud recovery requires additional client workflows.
- In `FULLY_OFFLINE` mode, selected by mobile `.env`, the Flutter WebView loads bundled portal assets over loopback. The shared UI sends authenticated local requests through `BusinessCentralDatabaseChannel` to native Drift SQLite (`app.db`). This mode has no backend connection or synchronization path.
- The embedded standalone runtime supports catalog, customer, serialized inventory, checkout, repair/service, invoice, history and report operations. Hardware uses native bridges. The standalone guide records device acceptance, import and backup recovery limits in `business_central_mobile/docs/FULLY_OFFLINE.md`.
- Nanonux AI Assistant (`/api/v1/ai`): Online-only conversational and business analytics service utilizing Gemini tool calling against merchant database scopes via read-only transactions, returning humanized HTML responses. Gated by Admin merchant enablement (`ai_assistant_enabled`), merchant query usage limits (`ai_usage_limit`, default 50, with admin controls and portal quota monitoring), and user-level role permission (`ai.chat`).
- Portal and mobile should be designed from the same workflow specification and acceptance criteria.

## Nanonux public support

Public-facing chat and demo CTAs call `/api/v1/public/receptionist` on the existing Go backend. Its isolated `internal/receptionist` module calls Gemini and Google Calendar; it has no merchant data tools. Platform administrators use `/receptionist` in Admin to review all transcripts, linked booking details, approved support knowledge and scheduling/Calendar configuration. This platform-only feature has no portal/mobile workflow or synchronization path.
