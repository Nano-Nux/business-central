package database

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestConfiguredSnapshotAndInventoryMigration(t *testing.T) {
	if os.Getenv("RUN_DB_TESTS") != "1" {
		t.Skip("set RUN_DB_TESTS=1 with an isolated test database")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	pool := newScratchDatabase(ctx, t)
	var err error
	if err = ApplySchema(ctx, pool, filepath.Join("..", "..", "schema.sql")); err != nil {
		t.Fatal(err)
	}
	if err = Migrate(ctx, pool); err != nil {
		t.Fatalf("migrate fresh snapshot: %v", err)
	}
	// Simulate an older recorded installation needing migration 0057.
	if _, err = pool.Exec(ctx, `DELETE FROM schema_migrations WHERE version='0057_inventory_identity_trigger_scope'; CREATE OR REPLACE FUNCTION validate_inventory_identity_scope() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$`); err != nil {
		t.Fatal(err)
	}
	if err = Migrate(ctx, pool); err != nil {
		t.Fatalf("upgrade inventory trigger: %v", err)
	}
	var definition string
	if err = pool.QueryRow(ctx, `SELECT pg_get_functiondef('validate_inventory_identity_scope()'::regprocedure)`).Scan(&definition); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(definition, "Inventory serial batch and variant must match") {
		t.Fatal("0057 trigger definition not installed")
	}
	if err = Migrate(ctx, pool); err != nil {
		t.Fatalf("repeat migration: %v", err)
	}
}
