package database

import (
	"context"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// TestSchemaSnapshotMatchesRecordedMigrations guards schema.sql, which records
// migrations as applied, against drifting from what those migrations create.
func TestSchemaSnapshotMatchesRecordedMigrations(t *testing.T) {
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

	var columns int
	if err = pool.QueryRow(ctx, `SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'platform_admin_identities' AND column_name IN ('identity_id','created_at','is_super_admin')`).Scan(&columns); err != nil {
		t.Fatal(err)
	}
	if columns != 3 {
		t.Fatalf("platform_admin_identities has %d of 3 expected columns", columns)
	}

	source, err := os.ReadFile("migrations.go")
	if err != nil {
		t.Fatal(err)
	}
	for _, match := range regexp.MustCompile(`(?i)CREATE TABLE (?:IF NOT EXISTS )?(\w+)`).FindAllStringSubmatch(string(source), -1) {
		var exists bool
		if err = pool.QueryRow(ctx, `SELECT to_regclass('public.' || $1) IS NOT NULL`, match[1]).Scan(&exists); err != nil {
			t.Fatal(err)
		}
		if !exists {
			t.Errorf("schema.sql lacks table %s created by a recorded migration", match[1])
		}
	}
	for _, match := range regexp.MustCompile(`(?i)CREATE (?:OR REPLACE )?FUNCTION (\w+)\(`).FindAllStringSubmatch(string(source), -1) {
		var exists bool
		if err = pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = $1)`, match[1]).Scan(&exists); err != nil {
			t.Fatal(err)
		}
		if !exists {
			t.Errorf("schema.sql lacks function %s created by a recorded migration", match[1])
		}
	}
}

// newScratchDatabase creates an empty database next to DATABASE_URL's database
// so schema.sql is applied exactly as a fresh deployment would (public schema).
func newScratchDatabase(ctx context.Context, t *testing.T) *pgxpool.Pool {
	t.Helper()
	admin, err := pgxpool.New(ctx, os.Getenv("DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	name := "schema_test_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if _, err = admin.Exec(ctx, "CREATE DATABASE "+pgx.Identifier{name}.Sanitize()); err != nil {
		admin.Close()
		t.Fatal(err)
	}
	config, err := pgxpool.ParseConfig(os.Getenv("DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	config.ConnConfig.Database = name
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		pool.Close()
		if _, e := admin.Exec(context.Background(), "DROP DATABASE "+pgx.Identifier{name}.Sanitize()+" WITH (FORCE)"); e != nil {
			t.Errorf("drop scratch database: %v", e)
		}
		admin.Close()
	})
	return pool
}
