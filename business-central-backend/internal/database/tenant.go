package database

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// TenantPool runs single statements with the row-level-security context set
// beforehand. PostgreSQL may evaluate a policy before a set_config() call that
// sits in a CTE of the same statement, so the context must be established by an
// earlier statement of the same transaction.
type TenantPool struct {
	pool                   *pgxpool.Pool
	identityID, merchantID string
}

func Tenant(pool *pgxpool.Pool, identityID, merchantID string) TenantPool {
	return TenantPool{pool: pool, identityID: identityID, merchantID: merchantID}
}

// setTenant is the statement that establishes the row-level-security context.
const setTenant = `SELECT set_config('app.auth_mode','',true),set_config('app.user_id',$1,true),set_config('app.merchant_id',$2,true)`

// BeginTenant opens a transaction whose row-level-security context is already
// set. Both happen in one round trip, which matters when the database runs on
// another machine.
func BeginTenant(ctx context.Context, pool *pgxpool.Pool, identityID, merchantID string) (pgx.Tx, error) {
	// The begin statement cannot take parameters, so only identifiers that are
	// known to be harmless may be placed into its text.
	if !plainIdentifier(identityID) || !plainIdentifier(merchantID) {
		tx, err := pool.Begin(ctx)
		if err != nil {
			return nil, err
		}
		if _, err = tx.Exec(ctx, setTenant, identityID, merchantID); err != nil {
			_ = tx.Rollback(ctx)
			return nil, err
		}
		return tx, nil
	}
	return pool.BeginTx(ctx, pgx.TxOptions{BeginQuery: `begin; SELECT set_config('app.auth_mode','',true),set_config('app.user_id','` + identityID + `',true),set_config('app.merchant_id','` + merchantID + `',true)`})
}

func plainIdentifier(value string) bool {
	for _, r := range value {
		if (r < '0' || r > '9') && (r < 'a' || r > 'f') && (r < 'A' || r > 'F') && r != '-' {
			return false
		}
	}
	return true
}

// send runs one statement after the tenant context in a single round trip.
// PostgreSQL treats statements that are sent together as one transaction, so
// the context reaches the statement and is gone afterwards, and a failure
// undoes everything.
func (t TenantPool) send(ctx context.Context, sql string, args []any) (pgx.BatchResults, error) {
	batch := &pgx.Batch{}
	batch.Queue(setTenant, t.identityID, t.merchantID)
	batch.Queue(sql, args...)
	results := t.pool.SendBatch(ctx, batch)
	if _, err := results.Exec(); err != nil {
		_ = results.Close()
		return nil, err
	}
	return results, nil
}

func (t TenantPool) Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
	results, err := t.send(ctx, sql, args)
	if err != nil {
		return pgconn.CommandTag{}, err
	}
	tag, err := results.Exec()
	// Closing reports constraints that are only checked when the change is saved.
	if closeErr := results.Close(); err == nil {
		err = closeErr
	}
	return tag, err
}

func (t TenantPool) QueryRow(ctx context.Context, sql string, args ...any) pgx.Row {
	return tenantRow{t: t, ctx: ctx, sql: sql, args: args}
}

type tenantRow struct {
	t    TenantPool
	ctx  context.Context
	sql  string
	args []any
}

func (r tenantRow) Scan(dest ...any) error {
	results, err := r.t.send(r.ctx, r.sql, r.args)
	if err != nil {
		return err
	}
	err = results.QueryRow().Scan(dest...)
	if closeErr := results.Close(); err == nil {
		err = closeErr
	}
	return err
}

func (t TenantPool) Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error) {
	results, err := t.send(ctx, sql, args)
	if err != nil {
		return nil, err
	}
	rows, err := results.Query()
	if err != nil {
		_ = results.Close()
		return nil, err
	}
	return &tenantRows{Rows: rows, results: results}, nil
}

// tenantRows returns its connection to the pool as soon as the result is
// consumed or closed, exactly like pool.Query rows.
type tenantRows struct {
	pgx.Rows
	results pgx.BatchResults
	err     error
	done    bool
}

func (r *tenantRows) Next() bool {
	if r.done {
		return false
	}
	if r.Rows.Next() {
		return true
	}
	r.finish()
	return false
}

func (r *tenantRows) Close() { r.finish() }

func (r *tenantRows) finish() {
	if r.done {
		return
	}
	r.done = true
	r.Rows.Close()
	r.err = r.Rows.Err()
	if closeErr := r.results.Close(); r.err == nil {
		r.err = closeErr
	}
}

func (r *tenantRows) Err() error {
	if r.done {
		return r.err
	}
	return r.Rows.Err()
}
