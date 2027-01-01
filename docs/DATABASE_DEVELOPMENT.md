# Database Development

## Sources of truth

- PostgreSQL structure: `business-central-backend/schema.sql`
- Relationships: `ERD.md`
- Ownership and invariants: `ARCHITECTURE.md`
- Mobile local representation: `business_central_mobile` implementation and its versioned SQLite migrations

## Development rules

- Every merchant-owned table must preserve `merchant_id` tenant scope.
- Prefer composite tenant-safe foreign keys where the schema uses them.
- Do not create duplicate customer, product, order, payment, or inventory masters.
- Use constraints and triggers for invariants that must hold regardless of API caller.
- Use migrations for changes after the initial database bootstrap. Do not edit an already-applied migration.
- Record destructive or incompatible changes with a data migration and rollback/recovery plan.

## Local database lifecycle

The backend needs documented commands for create, reset, seed, migrate, and test database setup before runtime implementation begins. Until those commands exist, do not assume `schema.sql` alone provides a complete local development workflow.

## Migration sources and authority

- Authoritative runner: `business-central-backend/internal/database/migrations.go`, function `Migrate`. It applies each entry of its ordered `migrations` list (version name and SQL) that is not yet recorded in `schema_migrations`. Each pending migration runs in one transaction, and the server runs `Migrate` at startup when `AUTO_MIGRATE` is true (the default).
- SQL for each runner entry is either an inline Go string constant in `migrations.go` (or `internal/database/stock_conversion_migration.go`), or one of fourteen files in `business-central-backend/internal/database/` embedded with `//go:embed` (`0049`, `0050`, `0051`, `0054`, `0055`, `0056`, `0057`, `0058`, `0059`, `0060`, `0061`, `0062`, `0063`, `0064`).
- `business-central-backend/migrations/` is a reference copy of the SQL. The runner does not read that directory. Adding a file there does not apply it. Register every new migration in `migrations.go`.
- Known drift between the reference copy and the runner (verified 2026-12-22):
  - The reference folder has two files prefixed `0032`: `0032_catalog_variant_images.sql` (registered in the runner) and `0032_remove_merchant_timezone.sql` (not registered). The second file runs `ALTER TABLE merchants DROP COLUMN IF EXISTS timezone`. No migration adds that column and `schema.sql` does not define it, so the statement is a no-op. Do not rely on it, and do not reuse the `0032` prefix for new migrations.
  - Runner versions with no reference file: `0004_currency_seeds`, `0011_repair_tax_and_fees`, `0018_mobile_synchronization`, `0028_business_types`, `0029_barcode_checkout`, `0037_user_identity_bootstrap_rls`, `0038_super_admin_support`, and `0052_stock_conversion`.
  - The `0004` prefix is used twice in the runner (`0004_currency_seeds` and `0004_seed_reference_currencies`). Both are registered, and versions are keyed by the full name, so both apply once.
  - The reference files were not compared line by line with the Go SQL. Treat them as documentation until that comparison is done.
- `business-central-backend/schema.sql` is the bootstrap snapshot. When `AUTO_INIT_SCHEMA` is true and the `user_identities` or `user_memberships` table is missing, the server applies it before `Migrate`. Its `schema_migrations` ledger records the same 59 entries as the runner, so a fresh database initialized from it has nothing left to apply. Because the snapshot body predates several of those migrations, `schema.sql` ends with a reconciliation block that replays the idempotent migration SQL (all except the non-idempotent `0049_telegram_automation`, whose objects the snapshot already contains). Platform-admin identities, AI assistant tables, sync policies and later foreign keys therefore exist after a bootstrap. `TestSchemaSnapshotMatchesRecordedMigrations` (run with `RUN_DB_TESTS=1`; its test account needs `CREATEDB`) fails when a table or function created by a migration is missing from a `schema.sql` bootstrap.
- For a new migration: add it to the runner list, keep its SQL in `migrations.go` or an embedded file, and update `schema.sql` and its ledger so fresh databases match. Then update `ERD.md`, the API contract, and the tests.

## Database user and tenant context

- Run and test the backend as a role with `NOSUPERUSER NOBYPASSRLS` that owns the database objects. A superuser hides row-level security mistakes.
- Tenant queries must go through `database.Tenant(pool, identityID, merchantID)` or a transaction that sets the tenant context in its own statement first. Setting `app.merchant_id` inside the query that reads the data is too late.
- `deploy/harden-database-role.sql` moves an existing database to such a role.
- Integration tests seed rows with direct SQL and therefore still need an administrator role on a private test database.

## PostgreSQL to SQLite

Mobile SQLite is a supported local projection, not an independent domain model. For each supported table, document:

- PostgreSQL source table and SQLite table
- Type adaptations
- Required local indexes
- Schema version
- Offline-readable fields
- Offline-writable fields
- Sync identity and timestamps
- Migration behavior

PostgreSQL-specific features such as RLS, triggers, extensions, generated values, exclusion constraints, and JSONB require explicit SQLite adaptations or backend reconciliation.

## Change checklist

- Update `schema.sql`, `ERD.md`, and architecture documentation.
- Add or update backend database tests.
- Add a migration if the database is already deployed.
- Update mobile SQLite migrations and sync behavior.
- Update API and feature records.

The service-ticket migration `0024_service_work_items_and_forms` adds
tenant-scoped repeatable work items and device specializations, backfills every
existing repair ticket with one item, links existing repair children to that
item, and extends custom fields with ticket/work-item scope and form-version
metadata. New work-item tables are RLS-protected and mobile stores additional
offline intake children in its local repair projection until full reconciliation
is implemented.
