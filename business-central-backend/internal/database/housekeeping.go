package database

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// ForgetExpiredRequestKeys deletes a merchant's request keys that expired more
// than 30 days ago. It runs with the merchant's own next request, in small
// portions, so it needs no background job that could reach across tenants.
func ForgetExpiredRequestKeys(ctx context.Context, tx pgx.Tx, merchantID string) error {
	_, err := tx.Exec(ctx, `DELETE FROM idempotency_keys WHERE id IN (
		SELECT id FROM idempotency_keys WHERE merchant_id=$1::uuid AND expires_at<now()-interval '30 days' ORDER BY expires_at LIMIT 200 FOR UPDATE SKIP LOCKED)`, merchantID)
	return err
}

// IgnoresTenantRules reports whether the connected role skips row-level
// security, which removes the database's own separation between merchants.
func IgnoresTenantRules(ctx context.Context, pool *pgxpool.Pool) (bool, error) {
	var ignores bool
	err := pool.QueryRow(ctx, `SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname=current_user`).Scan(&ignores)
	return ignores, err
}
