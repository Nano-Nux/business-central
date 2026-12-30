package database

import (
	"context"
	"fmt"
	"os"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func Open(ctx context.Context, databaseURL string) (*pgxpool.Pool, error) {
	poolConfig, err := pgxpool.ParseConfig(databaseURL)
	if err != nil {
		return nil, fmt.Errorf("parse DATABASE_URL: %w", err)
	}
	poolConfig.MaxConns = 10
	poolConfig.MinConns = 1
	// Opening a connection to a remote database takes many round trips, and a new
	// one has to prepare every statement again. Keep a few ready between requests.
	poolConfig.MinIdleConns = 2
	poolConfig.MaxConnIdleTime = 30 * time.Minute
	poolConfig.ShouldPing = func(_ context.Context, params pgxpool.ShouldPingParams) bool {
		return params.IdleDuration > 30*time.Second
	}
	// PostgreSQL stores timestamptz as an absolute instant, but renders it
	// using the connection timezone. Keep all backend reads and writes in UTC.
	poolConfig.ConnConfig.RuntimeParams["timezone"] = "UTC"

	pool, err := pgxpool.NewWithConfig(ctx, poolConfig)
	if err != nil {
		return nil, fmt.Errorf("open database pool: %w", err)
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("ping database: %w", err)
	}
	return pool, nil
}

func HasCoreSchema(ctx context.Context, pool *pgxpool.Pool) (bool, error) {
	var exists bool
	if err := pool.QueryRow(ctx, `SELECT to_regclass('public.user_identities') IS NOT NULL AND to_regclass('public.user_memberships') IS NOT NULL`).Scan(&exists); err != nil {
		return false, fmt.Errorf("check database schema: %w", err)
	}
	return exists, nil
}

func ApplySchema(ctx context.Context, pool *pgxpool.Pool, path string) error {
	schema, err := os.ReadFile(path)
	if err != nil {
		return fmt.Errorf("read schema file: %w", err)
	}
	if _, err := pool.Exec(ctx, string(schema)); err != nil {
		return fmt.Errorf("apply schema file: %w", err)
	}
	return nil
}
