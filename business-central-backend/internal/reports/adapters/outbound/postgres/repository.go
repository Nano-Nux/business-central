package postgres

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"business-central-backend/internal/app"
	authdto "business-central-backend/internal/auth/application/dto"
	"business-central-backend/internal/reports/application/dto"
	"business-central-backend/internal/reports/ports/outbound"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Repository struct{ pool *pgxpool.Pool }

func NewRepository(pool *pgxpool.Pool) *Repository { return &Repository{pool: pool} }

var _ outbound.Repository = (*Repository)(nil)

func begin(ctx context.Context, pool *pgxpool.Pool, claims *authdto.Claims) (pgx.Tx, error) {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, "SELECT set_config('app.auth_mode','',true),set_config('app.user_id',$1,true),set_config('app.merchant_id',$2,true)", claims.IdentityID, claims.MerchantID); err != nil {
		tx.Rollback(ctx)
		return nil, err
	}
	return tx, nil
}

// Report definitions (see docs/REPORTS.md):
//
//	net sales    = goods and services after discounts, without tax or delivery
//	refunds      = the same part of each refund, on the day it was given
//	cost         = FIFO cost of goods sold, less goods returned to stock
//	gross profit = net sales - refunds - cost
const (
	lineNetSales = `(ol.line_total-ol.tax_amount)`
	// A refund of the merchandise payment contains tax in the order's own ratio.
	// Delivery refunds never were sales.
	refundNet = `CASE WHEN py.purpose='DELIVERY' OR o.grand_total-o.shipping_total<=0 THEN 0
		ELSE rf.amount*(o.subtotal-o.discount_total)/(o.grand_total-o.shipping_total) END`
	refundSource = `refunds rf JOIN payments py ON py.merchant_id=rf.merchant_id AND py.id=rf.payment_id
		JOIN orders o ON o.merchant_id=rf.merchant_id AND o.id=rf.order_id`
	costSource = `inventory_cost_allocations a
		JOIN inventory_movements m ON m.merchant_id=a.merchant_id AND m.id=a.consumption_movement_id AND m.movement_type='SALE'
		JOIN order_lines ol ON ol.merchant_id=m.merchant_id AND ol.id=m.order_line_id
		JOIN orders o ON o.merchant_id=ol.merchant_id AND o.id=ol.order_id`
	// The returned stock is found first and once: joined directly, the database
	// may pair every return with every order of the merchant.
	returnedCosts = `returned AS MATERIALIZED (SELECT ol.order_id, ol.variant_id, moved.occurred_at, a.total_cost
		FROM inventory_movements moved
		JOIN inventory_movements m ON m.merchant_id=moved.merchant_id AND m.id=moved.reverses_movement_id AND m.movement_type='SALE'
		JOIN inventory_cost_allocations a ON a.merchant_id=m.merchant_id AND a.consumption_movement_id=m.id
		JOIN order_lines ol ON ol.merchant_id=m.merchant_id AND ol.id=m.order_line_id
		WHERE moved.merchant_id=$1 AND moved.movement_type IN ('RETURN','REVERSAL')), `
	returnedSource = `returned back JOIN orders o ON o.merchant_id=$1 AND o.id=back.order_id`
)

// scope is what a report may read: one shop or all, and the time zone of each
// location. It is resolved once instead of being looked up again for every sale.
type scope struct {
	shopID    string
	locations []string
	zones     []string
}

func (r *Repository) scope(ctx context.Context, tx pgx.Tx, claims *authdto.Claims, query app.ListQuery, withZones bool) (scope, error) {
	result := scope{shopID: strings.TrimSpace(query.Filter("shop_id"))}
	if claims.MembershipID != "" {
		var assigned string
		if err := tx.QueryRow(ctx, `SELECT COALESCE(shop_id::text,'') FROM user_memberships WHERE merchant_id=$1::uuid AND id=$2::uuid`, claims.MerchantID, claims.MembershipID).Scan(&assigned); err != nil {
			if !errors.Is(err, pgx.ErrNoRows) {
				return result, err
			}
			assigned = uuid.Nil.String() // Without a membership nothing is visible.
		}
		if assigned != "" && result.shopID != "" && !strings.EqualFold(assigned, result.shopID) {
			assigned = uuid.Nil.String()
		}
		if assigned != "" {
			result.shopID = assigned
		}
	}
	if !withZones {
		return result, nil
	}
	rows, err := tx.Query(ctx, `WITH zones AS MATERIALIZED (SELECT name FROM pg_timezone_names)
		SELECT l.id::text,COALESCE(z.name,'UTC') FROM locations l JOIN shops s ON s.merchant_id=l.merchant_id AND s.id=l.shop_id LEFT JOIN zones z ON z.name=s.timezone
		 WHERE l.merchant_id=$1::uuid`, claims.MerchantID)
	if err != nil {
		return result, err
	}
	defer rows.Close()
	for rows.Next() {
		var location, zone string
		if err := rows.Scan(&location, &zone); err != nil {
			return result, err
		}
		result.locations, result.zones = append(result.locations, location), append(result.zones, zone)
	}
	return result, rows.Err()
}

// localDay is the calendar day of a timestamp in the time zone of the order's
// shop. The parameters hold the locations and their time zones.
func localDay(column string, first int) string {
	return fmt.Sprintf(`(%s AT TIME ZONE COALESCE(($%d::text[])[array_position($%d::uuid[],o.fulfillment_location_id)],'UTC'))::date`, column, first+1, first)
}

// orderScope filters orders for a report; occurred is the timestamp column that
// the from/to range applies to. Every call yields the same argument list.
func orderScope(claims *authdto.Claims, query app.ListQuery, visible scope, alias, occurred string) (string, []any) {
	where := []string{alias + ".merchant_id = $1", alias + ".status NOT IN ('DRAFT','CANCELLED')"}
	args := []any{claims.MerchantID}
	add := func(expression string, value any) {
		args = append(args, value)
		where = append(where, fmt.Sprintf(expression, len(args)))
	}
	if raw := query.Filter("from"); raw != "" {
		if value, err := time.Parse(time.RFC3339, raw); err == nil {
			add(occurred+" >= $%d", value)
		}
	}
	if raw := query.Filter("to"); raw != "" {
		if value, err := time.Parse(time.RFC3339, raw); err == nil {
			add(occurred+" < $%d", value)
		}
	}
	if value := query.Filter("channel"); value != "" {
		add(alias+".channel = $%d", value)
	}
	if value := query.Filter("status"); value != "" {
		where[1] = alias + ".status = $" + fmt.Sprint(len(args)+1)
		args = append(args, value)
	}
	if visible.shopID != "" {
		add(`(`+alias+`.id IN (SELECT so.order_id FROM service_orders so WHERE so.merchant_id=$1 AND so.shop_id=$%[1]d::uuid AND so.order_id IS NOT NULL)
             OR (`+alias+`.fulfillment_location_id IN (SELECT l.id FROM locations l WHERE l.merchant_id=$1 AND l.shop_id=$%[1]d::uuid)
                 AND `+alias+`.id NOT IN (SELECT so.order_id FROM service_orders so WHERE so.merchant_id=$1 AND so.shop_id IS NOT NULL AND so.order_id IS NOT NULL)))`, visible.shopID)
	}
	// A repair whose deposit was returned before it was paid in full never was a sale.
	where = append(where, alias+`.id NOT IN (SELECT so.order_id FROM repair_orders ro JOIN service_orders so ON so.merchant_id=ro.merchant_id AND so.id=ro.service_order_id
             WHERE ro.merchant_id=$1 AND ro.status='REFUNDED' AND so.order_id IS NOT NULL
               AND ro.total_cost>(SELECT COALESCE(sum(p.amount),0) FROM payments p WHERE p.merchant_id=so.merchant_id AND p.order_id=so.order_id AND p.status IN ('CAPTURED','PARTIALLY_REFUNDED','REFUNDED')))`)
	return strings.Join(where, " AND "), args
}

func filterTime(query app.ListQuery, name string) *time.Time {
	value, err := time.Parse(time.RFC3339, query.Filter(name))
	if err != nil {
		return nil
	}
	utc := value.UTC()
	return &utc
}

func (r *Repository) SalesSummary(ctx context.Context, claims *authdto.Claims, query app.ListQuery) (dto.SalesSummary, error) {
	tx, err := begin(ctx, r.pool, claims)
	if err != nil {
		return dto.SalesSummary{}, err
	}
	defer tx.Rollback(ctx)
	visible, err := r.scope(ctx, tx, claims, query, false)
	if err != nil {
		return dto.SalesSummary{}, err
	}
	where, args := orderScope(claims, query, visible, "o", "o.created_at")
	refundWhere, _ := orderScope(claims, query, visible, "o", "rf.created_at")
	returnWhere, _ := orderScope(claims, query, visible, "o", "back.occurred_at")
	statement := `WITH ` + returnedCosts + `sales AS (
        SELECT COUNT(DISTINCT o.id) AS order_count,
               COUNT(DISTINCT o.id) FILTER (WHERE o.channel='POS') AS pos_order_count,
               COUNT(DISTINCT o.id) FILTER (WHERE o.channel='SERVICE' AND o.status='FULFILLED') AS repair_count,
               COALESCE(SUM(ol.quantity),0) AS item_quantity,
               COALESCE(SUM(ROUND(ol.quantity * ol.unit_price,2)),0) AS gross_sales,
               COALESCE(SUM(ol.discount_amount),0) AS discounts,
               COALESCE(SUM(ol.tax_amount),0) AS tax,
               COALESCE(SUM(` + lineNetSales + `),0) AS net_sales
          FROM orders o JOIN order_lines ol ON ol.merchant_id=o.merchant_id AND ol.order_id=o.id
         WHERE ` + where + `),
    refunds AS MATERIALIZED (
        SELECT ROUND(COALESCE(SUM(` + refundNet + `),0),2) AS refunds FROM ` + refundSource + `
         WHERE ` + refundWhere + ` AND rf.status='SUCCEEDED'
    ), costs AS MATERIALIZED (
        SELECT (SELECT COALESCE(SUM(a.total_cost),0) FROM ` + costSource + ` WHERE ` + where + `)
             - (SELECT COALESCE(SUM(back.total_cost),0) FROM ` + returnedSource + ` WHERE ` + returnWhere + `) AS cogs)
    SELECT sales.order_count, sales.pos_order_count, sales.repair_count, sales.item_quantity, sales.gross_sales, sales.discounts,
           sales.tax, sales.net_sales, refunds.refunds, costs.cogs,
           sales.net_sales-refunds.refunds-costs.cogs AS gross_profit,
           CASE WHEN sales.net_sales-refunds.refunds = 0 THEN 0
                ELSE ROUND(((sales.net_sales-refunds.refunds-costs.cogs) /
                            (sales.net_sales-refunds.refunds))*100, 2) END AS gross_margin
      FROM sales CROSS JOIN refunds CROSS JOIN costs`
	var result dto.SalesSummary
	err = tx.QueryRow(ctx, statement, args...).Scan(&result.OrderCount, &result.POSOrderCount, &result.RepairCount, &result.ItemQuantity, &result.GrossSales, &result.Discounts, &result.Tax, &result.NetSales, &result.Refunds, &result.CostOfGoodsSold, &result.GrossProfit, &result.GrossMargin)
	result.From = filterTime(query, "from")
	result.To = filterTime(query, "to")
	if err == nil {
		err = tx.Commit(ctx)
	}
	return result, err
}

func (r *Repository) SalesByDay(ctx context.Context, claims *authdto.Claims, query app.ListQuery) ([]dto.SalesByDay, int, error) {
	tx, err := begin(ctx, r.pool, claims)
	if err != nil {
		return nil, 0, err
	}
	defer tx.Rollback(ctx)
	visible, err := r.scope(ctx, tx, claims, query, true)
	if err != nil {
		return nil, 0, err
	}
	where, args := orderScope(claims, query, visible, "o", "o.created_at")
	refundWhere, _ := orderScope(claims, query, visible, "o", "rf.created_at")
	returnWhere, _ := orderScope(claims, query, visible, "o", "back.occurred_at")
	zones := len(args) + 1
	args = append(args, visible.locations, visible.zones)
	// Refunds and returns can fall on days without a sale, so every kind of
	// event contributes its own days.
	days := `WITH ` + returnedCosts + `events AS (
        SELECT ` + localDay("o.created_at", zones) + ` AS day, COUNT(DISTINCT o.id) AS order_count, COALESCE(SUM(ol.quantity),0) AS item_quantity,
               COALESCE(SUM(` + lineNetSales + `),0) AS net_sales, 0::numeric AS refunds, 0::numeric AS cogs
          FROM orders o JOIN order_lines ol ON ol.merchant_id=o.merchant_id AND ol.order_id=o.id WHERE ` + where + ` GROUP BY 1
        UNION ALL
        SELECT ` + localDay("rf.created_at", zones) + `, 0, 0, 0, ROUND(COALESCE(SUM(` + refundNet + `),0),2), 0 FROM ` + refundSource + ` WHERE ` + refundWhere + ` AND rf.status='SUCCEEDED' GROUP BY 1
        UNION ALL
        SELECT ` + localDay("o.created_at", zones) + `, 0, 0, 0, 0, COALESCE(SUM(a.total_cost),0) FROM ` + costSource + ` WHERE ` + where + ` GROUP BY 1
        UNION ALL
        SELECT ` + localDay("back.occurred_at", zones) + `, 0, 0, 0, 0, -COALESCE(SUM(back.total_cost),0) FROM ` + returnedSource + ` WHERE ` + returnWhere + ` GROUP BY 1
    ), days AS (
        SELECT day, SUM(order_count)::bigint AS order_count, SUM(item_quantity) AS item_quantity, SUM(net_sales) AS net_sales, SUM(refunds) AS refunds, SUM(cogs) AS cogs
          FROM events GROUP BY day)`
	total := 0
	base := days + ` SELECT count(*) OVER(), day::timestamptz, order_count, item_quantity, net_sales, refunds, cogs, net_sales-refunds-cogs
      FROM days ORDER BY day DESC LIMIT $` + fmt.Sprint(len(args)+1) + ` OFFSET $` + fmt.Sprint(len(args)+2)
	filterArgs := args
	args = append(append([]any(nil), args...), query.PageSize, query.PageIndex*query.PageSize)
	rows, err := tx.Query(ctx, base, args...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	result := []dto.SalesByDay{}
	for rows.Next() {
		var item dto.SalesByDay
		if err := rows.Scan(&total, &item.Day, &item.OrderCount, &item.ItemQuantity, &item.NetSales, &item.Refunds, &item.CostOfGoodsSold, &item.GrossProfit); err != nil {
			return nil, 0, err
		}
		result = append(result, item)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, err
	}
	if len(result) == 0 && query.PageIndex > 0 {
		// A page past the end still reports how many days there are.
		if err := tx.QueryRow(ctx, days+` SELECT count(*) FROM days`, filterArgs...).Scan(&total); err != nil {
			return nil, 0, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, 0, err
	}
	return result, total, nil
}

func (r *Repository) TopProducts(ctx context.Context, claims *authdto.Claims, query app.ListQuery) ([]dto.TopProduct, int, error) {
	tx, err := begin(ctx, r.pool, claims)
	if err != nil {
		return nil, 0, err
	}
	defer tx.Rollback(ctx)
	visible, err := r.scope(ctx, tx, claims, query, false)
	if err != nil {
		return nil, 0, err
	}
	where, args := orderScope(claims, query, visible, "o", "o.created_at")
	refundWhere, _ := orderScope(claims, query, visible, "o", "rf.created_at")
	returnWhere, _ := orderScope(claims, query, visible, "o", "back.occurred_at")
	search := ""
	if query.Search != "" {
		args = append(args, "%"+query.Search+"%")
		search = " AND (p.name ILIKE $" + fmt.Sprint(len(args)) + " OR v.name ILIKE $" + fmt.Sprint(len(args)) + " OR v.sku ILIKE $" + fmt.Sprint(len(args)) + ")"
	}
	// The same figures as the summary, split by product. A refund belongs to the
	// whole sale, so each line carries its share of it.
	products := `WITH ` + returnedCosts + `events AS (
        SELECT ol.variant_id, SUM(ol.quantity) AS item_quantity, SUM(` + lineNetSales + `) AS net_sales, 0::numeric AS refunds, 0::numeric AS cogs
          FROM orders o JOIN order_lines ol ON ol.merchant_id=o.merchant_id AND ol.order_id=o.id
         WHERE ` + where + ` AND ol.variant_id IS NOT NULL GROUP BY 1
        UNION ALL
        SELECT ol.variant_id, 0, 0, SUM(CASE WHEN py.purpose='DELIVERY' OR o.grand_total-o.shipping_total<=0 THEN 0 ELSE rf.amount*` + lineNetSales + `/(o.grand_total-o.shipping_total) END), 0
          FROM ` + refundSource + ` JOIN order_lines ol ON ol.merchant_id=o.merchant_id AND ol.order_id=o.id
         WHERE ` + refundWhere + ` AND rf.status='SUCCEEDED' AND ol.variant_id IS NOT NULL GROUP BY 1
        UNION ALL
        SELECT ol.variant_id, 0, 0, 0, SUM(a.total_cost) FROM ` + costSource + ` WHERE ` + where + ` AND ol.variant_id IS NOT NULL GROUP BY 1
        UNION ALL
        SELECT back.variant_id, 0, 0, 0, -SUM(back.total_cost) FROM ` + returnedSource + ` WHERE ` + returnWhere + ` AND back.variant_id IS NOT NULL GROUP BY 1
    ), products AS (
        SELECT p.id AS product_id, v.id AS variant_id, p.name AS product_name, v.name AS variant_name, v.sku, SUM(e.item_quantity) AS item_quantity,
               SUM(e.net_sales) AS net_sales, ROUND(SUM(e.refunds),2) AS refunds, SUM(e.cogs) AS cogs
          FROM events e JOIN product_variants v ON v.merchant_id=$1 AND v.id=e.variant_id JOIN products p ON p.merchant_id=v.merchant_id AND p.id=v.product_id
         WHERE TRUE` + search + ` GROUP BY p.id,v.id,p.name,v.name,v.sku)`
	total := 0
	base := products + ` SELECT count(*) OVER(),product_id,variant_id,product_name,variant_name,sku,item_quantity,net_sales,refunds,cogs,net_sales-refunds-cogs
      FROM products ORDER BY net_sales-refunds DESC,product_name,variant_id LIMIT $` + fmt.Sprint(len(args)+1) + ` OFFSET $` + fmt.Sprint(len(args)+2)
	filterArgs := args
	args = append(append([]any(nil), args...), query.PageSize, query.PageIndex*query.PageSize)
	rows, err := tx.Query(ctx, base, args...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	result := []dto.TopProduct{}
	for rows.Next() {
		var item dto.TopProduct
		if err := rows.Scan(&total, &item.ProductID, &item.VariantID, &item.ProductName, &item.VariantName, &item.SKU, &item.ItemQuantity, &item.NetSales, &item.Refunds, &item.CostOfGoodsSold, &item.GrossProfit); err != nil {
			return nil, 0, err
		}
		result = append(result, item)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, err
	}
	if len(result) == 0 && query.PageIndex > 0 {
		if err := tx.QueryRow(ctx, products+` SELECT count(*) FROM products`, filterArgs...).Scan(&total); err != nil {
			return nil, 0, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, 0, err
	}
	return result, total, nil
}
