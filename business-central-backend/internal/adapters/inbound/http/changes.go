package http

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"time"

	"business-central-backend/internal/app"
	authdto "business-central-backend/internal/auth/application/dto"
	authinbound "business-central-backend/internal/auth/ports/inbound"
	"business-central-backend/internal/database"
	"github.com/gofiber/fiber/v3"
	"github.com/jackc/pgx/v5/pgxpool"
)

// dataSets are the groups a device reloads separately. Database triggers count
// every write to their tables, see migration 0063.
var dataSets = []string{"catalog", "stock", "history", "lists", "customers", "sales", "repairs"}

// changes tells a device which data sets differ from what it last saw.
type changes struct {
	authentication authinbound.Authentication
	pool           *pgxpool.Pool
}

// Prices and promotions also start and end with time, without any write. The last
// such moment that has passed is part of the version of their data sets.
const changesQuery = `WITH member AS (
	SELECT (SELECT shop_id FROM user_memberships WHERE merchant_id=$1::uuid AND id=NULLIF($2,'')::uuid) AS shop_id
), counted AS (
	SELECT c.data_set, sum(c.changes)::text AS total, count(*) AS rows FROM data_change_counters c CROSS JOIN member
	WHERE c.merchant_id=$1::uuid AND (member.shop_id IS NULL OR c.scope_id IN ('00000000-0000-0000-0000-000000000000'::uuid, member.shop_id))
	GROUP BY c.data_set
), moments AS (
	SELECT
		(SELECT max(GREATEST(CASE WHEN valid_from<=now() THEN valid_from END, CASE WHEN valid_until<=now() THEN valid_until END)) FROM product_prices WHERE merchant_id=$1::uuid)::text AS prices,
		(SELECT max(GREATEST(CASE WHEN starts_at<=now() THEN starts_at END, CASE WHEN ends_at<=now() THEN ends_at END)) FROM promotions WHERE merchant_id=$1::uuid)::text AS promotions
)
SELECT counted.data_set, counted.total, counted.rows, COALESCE(moments.prices,''), COALESCE(moments.promotions,'') FROM moments LEFT JOIN counted ON true`

// compactCounters folds the rows of closed database connections into one, so
// that the sums stay quick to read. The sums do not change.
const compactCounters = `WITH gone AS (
	DELETE FROM data_change_counters WHERE merchant_id=$1::uuid AND writer<>0 AND writer NOT IN (SELECT pid FROM pg_stat_activity WHERE pid IS NOT NULL)
	RETURNING data_set, scope_id, changes
)
INSERT INTO data_change_counters AS counters (merchant_id, data_set, scope_id, writer, changes)
SELECT $1::uuid, data_set, scope_id, 0, sum(changes) FROM gone GROUP BY data_set, scope_id
ON CONFLICT (merchant_id, data_set, scope_id, writer) DO UPDATE SET changes = counters.changes + EXCLUDED.changes`

const compactAfterRows = 400

func (h changes) read(c fiber.Ctx) error {
	claims, _ := c.Locals("claims").(*authdto.Claims)
	allowed, err := h.authentication.HasPermission(c.Context(), claims, "tenant.read")
	if err != nil {
		return app.Internal(err)
	}
	if !allowed {
		return app.NewError("FORBIDDEN", "You do not have permission to perform this action.", 403)
	}
	ctx, cancel := context.WithTimeout(c.Context(), 10*time.Second)
	defer cancel()
	tenant := database.Tenant(h.pool, claims.IdentityID, claims.MerchantID)
	rows, err := tenant.Query(ctx, changesQuery, claims.MerchantID, claims.MembershipID)
	if err != nil {
		return database.APIError(err)
	}
	defer rows.Close()
	totals := map[string]string{}
	prices, promotions, counterRows := "", "", 0
	for rows.Next() {
		var set, total *string
		var count *int
		if err := rows.Scan(&set, &total, &count, &prices, &promotions); err != nil {
			return app.Internal(err)
		}
		if set != nil {
			totals[*set] = *total
			counterRows += *count
		}
	}
	if err := rows.Err(); err != nil {
		return database.APIError(err)
	}
	rows.Close()
	if counterRows > compactAfterRows {
		if _, err := tenant.Exec(ctx, compactCounters, claims.MerchantID); err != nil {
			return database.APIError(err)
		}
	}
	versions := map[string]string{}
	for _, set := range dataSets {
		moment := ""
		switch set {
		case "catalog":
			moment = prices
		case "lists":
			moment = prices + promotions
		}
		// A hash, so that the answer does not tell how much was written.
		sum := sha256.Sum256([]byte(fmt.Sprintf("%s|%s|%s|%s", claims.MerchantID, set, totals[set], moment)))
		versions[set] = hex.EncodeToString(sum[:8])
	}
	return c.JSON(map[string]any{"data": map[string]any{"versions": versions}, "meta": map[string]any{}})
}
