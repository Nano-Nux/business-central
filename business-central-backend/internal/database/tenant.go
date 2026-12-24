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

func (t TenantPool) begin(ctx context.Context) (pgx.Tx, error) {
	tx, err := t.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	if _, err = tx.Exec(ctx, `SELECT set_config('app.auth_mode','',true),set_config('app.user_id',$1,true),set_config('app.merchant_id',$2,true)`, t.identityID, t.merchantID); err != nil {
		_ = tx.Rollback(ctx)
		return nil, err
	}
	return tx, nil
}

func (t TenantPool) Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
	tx, err := t.begin(ctx)
	if err != nil {
		return pgconn.CommandTag{}, err
	}
	defer tx.Rollback(ctx)
	tag, err := tx.Exec(ctx, sql, args...)
	if err != nil {
		return tag, err
	}
	return tag, tx.Commit(ctx)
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
	tx, err := r.t.begin(r.ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(r.ctx)
	if err = tx.QueryRow(r.ctx, r.sql, r.args...).Scan(dest...); err != nil {
		return err
	}
	return tx.Commit(r.ctx)
}

func (t TenantPool) Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error) {
	tx, err := t.begin(ctx)
	if err != nil {
		return nil, err
	}
	rows, err := tx.Query(ctx, sql, args...)
	if err != nil {
		_ = tx.Rollback(ctx)
		return nil, err
	}
	return &tenantRows{Rows: rows, ctx: ctx, tx: tx}, nil
}

// tenantRows finishes its transaction as soon as the result is consumed or
// closed, so the connection returns to the pool exactly like pool.Query rows.
type tenantRows struct {
	pgx.Rows
	ctx  context.Context
	tx   pgx.Tx
	err  error
	done bool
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
	if r.err = r.Rows.Err(); r.err != nil {
		_ = r.tx.Rollback(r.ctx)
		return
	}
	r.err = r.tx.Commit(r.ctx)
}

func (r *tenantRows) Err() error {
	if r.done {
		return r.err
	}
	return r.Rows.Err()
}
