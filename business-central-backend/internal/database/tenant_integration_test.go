package database

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

// A tenant statement shares its message with the row-level-security context.
// These are the guarantees the callers rely on.
func TestTenantStatementsKeepTransactionGuarantees(t *testing.T) {
	if os.Getenv("RUN_DB_TESTS") != "1" {
		t.Skip("set RUN_DB_TESTS=1 to run against DATABASE_URL")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	config, err := pgxpool.ParseConfig(os.Getenv("DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	config.MaxConns = 1 // every statement below reuses the same connection
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	identity, merchant := uuid.NewString(), uuid.NewString()
	tenant := Tenant(pool, identity, merchant)

	const read = `SELECT COALESCE(current_setting('app.user_id',true),''),COALESCE(current_setting('app.merchant_id',true),'')`
	var gotIdentity, gotMerchant string
	noContext := func(after string) {
		t.Helper()
		if err := pool.QueryRow(ctx, read).Scan(&gotIdentity, &gotMerchant); err != nil {
			t.Fatal(err)
		}
		if gotIdentity != "" || gotMerchant != "" {
			t.Fatalf("tenant context leaked to the next user of the connection after %s", after)
		}
	}

	if err := tenant.QueryRow(ctx, read).Scan(&gotIdentity, &gotMerchant); err != nil {
		t.Fatal(err)
	}
	if gotIdentity != identity || gotMerchant != merchant {
		t.Fatalf("context = %s/%s, want %s/%s", gotIdentity, gotMerchant, identity, merchant)
	}
	noContext("QueryRow")

	rows, err := tenant.Query(ctx, `SELECT generate_series(1,5)`)
	if err != nil {
		t.Fatal(err)
	}
	rows.Next()
	rows.Close() // abandoned early: the connection must still be returned clean
	noContext("an unfinished Query")

	tx, err := BeginTenant(ctx, pool, identity, merchant)
	if err != nil {
		t.Fatal(err)
	}
	if err := tx.QueryRow(ctx, read).Scan(&gotIdentity, &gotMerchant); err != nil {
		t.Fatal(err)
	}
	if gotIdentity != identity || gotMerchant != merchant {
		t.Fatalf("transaction context = %s/%s", gotIdentity, gotMerchant)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	noContext("BeginTenant")

	// Anything that is not a plain identifier must never become part of the SQL text.
	hostile := `x',true); SELECT set_config('app.user_id','stolen`
	tx, err = BeginTenant(ctx, pool, hostile, merchant)
	if err != nil {
		t.Fatal(err)
	}
	if err := tx.QueryRow(ctx, read).Scan(&gotIdentity, &gotMerchant); err != nil {
		t.Fatal(err)
	}
	if gotIdentity != hostile {
		t.Fatalf("identifier was interpreted as SQL: %q", gotIdentity)
	}
	_ = tx.Rollback(ctx)

	if _, err := pool.Exec(ctx, `CREATE TEMP TABLE tenant_check(id int PRIMARY KEY, other int UNIQUE DEFERRABLE INITIALLY DEFERRED)`); err != nil {
		t.Fatal(err)
	}
	if _, err := tenant.Exec(ctx, `INSERT INTO tenant_check VALUES (1,1)`); err != nil {
		t.Fatal(err)
	}
	// The duplicate is only discovered when the change is saved.
	if _, err := tenant.Exec(ctx, `INSERT INTO tenant_check VALUES (2,1)`); err == nil {
		t.Fatal("Exec hid a constraint failure reported on commit")
	}
	var id int
	if err := tenant.QueryRow(ctx, `INSERT INTO tenant_check VALUES (3,1) RETURNING id`).Scan(&id); err == nil {
		t.Fatal("QueryRow hid a constraint failure reported on commit")
	}
	var count int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM tenant_check`).Scan(&count); err != nil || count != 1 {
		t.Fatalf("rows = %d (%v), want only the valid one", count, err)
	}
	noContext("a failed statement")
}
