package postgres

import (
	"context"
	"strings"

	"business-central-backend/internal/app"
	authdto "business-central-backend/internal/auth/application/dto"
	"business-central-backend/internal/database"
	operationsdto "business-central-backend/internal/operations/application/dto"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Opening one record and saving many of them for offline use run the same
// queries, so they cannot drift apart. Each query runs once for all records.

// MaxRecordDetails limits one bulk read. The ids travel in the address, and the
// server reads at most 4 KB of address and headers together.
const MaxRecordDetails = 50

func recordIDs(ids []string) ([]string, error) {
	if len(ids) > MaxRecordDetails {
		return nil, app.Validation("Ask for at most 50 records at a time.", nil)
	}
	wanted := make([]string, 0, len(ids))
	seen := map[string]bool{}
	for _, id := range ids {
		parsed, err := uuid.Parse(strings.TrimSpace(id))
		if err != nil {
			return nil, app.Validation("Choose valid records.", nil)
		}
		if !seen[parsed.String()] {
			seen[parsed.String()] = true
			wanted = append(wanted, parsed.String())
		}
	}
	return wanted, nil
}

// eachRow runs a query and hands every row to scan.
func eachRow(ctx context.Context, tx pgx.Tx, scan func(pgx.Rows) error, query string, args ...any) error {
	rows, err := tx.Query(ctx, query, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		if err := scan(rows); err != nil {
			return err
		}
	}
	return rows.Err()
}

func (s *Service) GetMovementDetail(ctx context.Context, c *authdto.Claims, id string) (operationsdto.StockMovementDetail, error) {
	details, err := s.GetMovementDetails(ctx, c, []string{id})
	if err != nil {
		return operationsdto.StockMovementDetail{}, err
	}
	if len(details) == 0 {
		return operationsdto.StockMovementDetail{}, pgx.ErrNoRows
	}
	return details[0], nil
}

// GetMovementDetails returns the movements that exist and that this person may
// see, in the order asked for.
func (s *Service) GetMovementDetails(ctx context.Context, c *authdto.Claims, ids []string) ([]operationsdto.StockMovementDetail, error) {
	wanted, err := recordIDs(ids)
	if err != nil || len(wanted) == 0 {
		return []operationsdto.StockMovementDetail{}, err
	}
	tx, err := database.BeginTenant(ctx, s.pool, c.IdentityID, c.MerchantID)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	found := map[string]*operationsdto.StockMovementDetail{}
	receiptLines, orderLines := []string{}, []string{}
	err = eachRow(ctx, tx, func(rows pgx.Rows) error {
		var detail operationsdto.StockMovementDetail
		m := &detail.Movement
		if err := rows.Scan(
			&m.ID, &m.MerchantID, &m.VariantID, &m.MovementType, &m.SourceLocationID, &m.DestinationLocationID,
			&m.UnitID, &m.ReceiptLineID, &m.OrderLineID, &m.ReversesMovementID, &m.Quantity,
			&m.EnteredQuantity, &m.UnitCost, &m.EventKey, &m.OccurredAt, &m.CreatedAt,
			&detail.ProductName, &detail.ProductDescription, &detail.VariantName, &detail.SKU, &detail.Barcode,
			&detail.UnitName, &detail.UnitSymbol,
			&detail.SourceLocationName, &detail.SourceLocationCode, &detail.DestinationLocationName, &detail.DestinationLocationCode,
			&detail.TotalCost, &detail.SourceQuantityOnHand, &detail.SourceQuantityReserved,
			&detail.DestinationQuantityOnHand, &detail.DestinationQuantityReserved,
		); err != nil {
			return err
		}
		if found[m.ID] != nil {
			return nil
		}
		detail.CostAllocations = []operationsdto.StockMovementCostAllocation{}
		if m.ReceiptLineID != nil {
			receiptLines = append(receiptLines, *m.ReceiptLineID)
		}
		if m.OrderLineID != nil {
			orderLines = append(orderLines, *m.OrderLineID)
		}
		found[m.ID] = &detail
		return nil
	}, `
		SELECT m.id,m.merchant_id,m.variant_id,m.movement_type,m.source_location_id,m.destination_location_id,
		       m.unit_id,m.receipt_line_id,m.order_line_id,m.reverses_movement_id,m.quantity::text,
		       m.entered_quantity::text,m.unit_cost::text,m.event_key,m.occurred_at,m.created_at,
		       p.name,COALESCE(p.description,''),v.name,v.sku,COALESCE(v.barcode,''),
		       COALESCE(u.name,''),COALESCE(u.symbol,''),
		       COALESCE(src.name,''),COALESCE(src.code,''),COALESCE(dst.name,''),COALESCE(dst.code,''),
		       COALESCE((SELECT SUM(a.total_cost) FROM inventory_cost_allocations a WHERE a.merchant_id=m.merchant_id AND a.consumption_movement_id=m.id),m.unit_cost*m.quantity,0)::text,
		       src_balance.quantity_on_hand::text,src_balance.quantity_reserved::text,
		       dst_balance.quantity_on_hand::text,dst_balance.quantity_reserved::text
		  FROM inventory_movements m
		  JOIN product_variants v ON v.merchant_id=m.merchant_id AND v.id=m.variant_id
		  JOIN products p ON p.merchant_id=v.merchant_id AND p.id=v.product_id
		  LEFT JOIN unit_definitions u ON u.merchant_id=m.merchant_id AND u.id=COALESCE(m.unit_id,v.base_unit_id)
		  LEFT JOIN locations src ON src.merchant_id=m.merchant_id AND src.id=m.source_location_id
		  LEFT JOIN locations dst ON dst.merchant_id=m.merchant_id AND dst.id=m.destination_location_id
		  LEFT JOIN inventory_balances src_balance ON src_balance.merchant_id=m.merchant_id AND src_balance.location_id=m.source_location_id AND src_balance.variant_id=m.variant_id
		  LEFT JOIN inventory_balances dst_balance ON dst_balance.merchant_id=m.merchant_id AND dst_balance.location_id=m.destination_location_id AND dst_balance.variant_id=m.variant_id
		 WHERE m.merchant_id=$1::uuid AND m.id=ANY($2::uuid[])
		   AND ($3='' OR EXISTS(
		       SELECT 1 FROM user_memberships um
		       JOIN locations scope_location ON scope_location.merchant_id=m.merchant_id AND scope_location.id IN (m.source_location_id,m.destination_location_id)
		       WHERE um.merchant_id=m.merchant_id AND um.id=NULLIF($3,'')::uuid
		         AND (um.shop_id IS NULL OR scope_location.shop_id=um.shop_id)
		   ))`, c.MerchantID, wanted, c.MembershipID)
	if err != nil {
		return nil, err
	}

	receipts := map[string]operationsdto.StockMovementReceipt{}
	if len(receiptLines) > 0 {
		err = eachRow(ctx, tx, func(rows pgx.Rows) error {
			var line string
			var receipt operationsdto.StockMovementReceipt
			err := rows.Scan(&line, &receipt.ReceiptID, &receipt.ReceiptNumber, &receipt.ReceivedAt, &receipt.PurchaseOrderID,
				&receipt.PurchaseOrderNumber, &receipt.PurchaseOrderStatus, &receipt.SupplierName,
				&receipt.CurrencyCode, &receipt.BatchNumber, &receipt.ExpiresAt,
				&receipt.QuantityReceived, &receipt.UnitCost)
			receipts[line] = receipt
			return err
		}, `
			SELECT grl.id::text,gr.id::text,gr.receipt_number,gr.received_at,po.id::text,po.order_number,po.status,
			       s.name,po.currency_code::text,COALESCE(grl.batch_number,''),grl.expires_at,
			       grl.quantity_received::text,grl.unit_cost::text
			  FROM goods_receipt_lines grl
			  JOIN goods_receipts gr ON gr.merchant_id=grl.merchant_id AND gr.id=grl.receipt_id
			  JOIN purchase_orders po ON po.merchant_id=gr.merchant_id AND po.id=gr.purchase_order_id
			  JOIN suppliers s ON s.merchant_id=po.merchant_id AND s.id=po.supplier_id
			 WHERE grl.merchant_id=$1::uuid AND grl.id=ANY($2::uuid[])`, c.MerchantID, receiptLines)
		if err != nil {
			return nil, err
		}
	}
	orders := map[string]operationsdto.StockMovementOrder{}
	if len(orderLines) > 0 {
		err = eachRow(ctx, tx, func(rows pgx.Rows) error {
			var order operationsdto.StockMovementOrder
			err := rows.Scan(&order.OrderID, &order.OrderNumber, &order.Channel, &order.Status, &order.CurrencyCode,
				&order.CustomerName, &order.CustomerPhone, &order.LineID, &order.Description,
				&order.OrderedQuantity, &order.UnitPrice, &order.DiscountAmount, &order.TaxAmount, &order.LineTotal)
			orders[order.LineID] = order
			return err
		}, `
			SELECT o.id::text,o.order_number,o.channel,o.status,o.currency_code::text,
			       COALESCE(o.billing_address->>'name',cu.display_name,''),COALESCE(o.billing_address->>'phone',cu.phone,''),ol.id::text,ol.description,
			       ol.quantity::text,ol.unit_price::text,ol.discount_amount::text,ol.tax_amount::text,ol.line_total::text
			  FROM order_lines ol
			  JOIN orders o ON o.merchant_id=ol.merchant_id AND o.id=ol.order_id
			  LEFT JOIN customers cu ON cu.merchant_id=o.merchant_id AND cu.id=o.customer_id
			 WHERE ol.merchant_id=$1::uuid AND ol.id=ANY($2::uuid[])`, c.MerchantID, orderLines)
		if err != nil {
			return nil, err
		}
	}
	err = eachRow(ctx, tx, func(rows pgx.Rows) error {
		var movementID string
		var allocation operationsdto.StockMovementCostAllocation
		if err := rows.Scan(&movementID, &allocation.ID, &allocation.CostLayerID, &allocation.Quantity, &allocation.UnitCost,
			&allocation.TotalCost, &allocation.LayerQuantityReceived, &allocation.LayerQuantityRemaining,
			&allocation.SourceReceiptNumber); err != nil {
			return err
		}
		if detail := found[movementID]; detail != nil {
			detail.CostAllocations = append(detail.CostAllocations, allocation)
		}
		return nil
	}, `
		SELECT a.consumption_movement_id::text,a.id::text,a.cost_layer_id::text,a.quantity::text,a.unit_cost::text,a.total_cost::text,
		       l.quantity_received::text,l.quantity_remaining::text,COALESCE(gr.receipt_number,'')
		  FROM inventory_cost_allocations a
		  JOIN inventory_cost_layers l ON l.merchant_id=a.merchant_id AND l.id=a.cost_layer_id
		  LEFT JOIN goods_receipt_lines grl ON grl.merchant_id=l.merchant_id AND grl.id=l.receipt_line_id
		  LEFT JOIN goods_receipts gr ON gr.merchant_id=grl.merchant_id AND gr.id=grl.receipt_id
		 WHERE a.merchant_id=$1::uuid AND a.consumption_movement_id=ANY($2::uuid[])
		 ORDER BY a.created_at,a.id`, c.MerchantID, wanted)
	if err != nil {
		return nil, err
	}
	if err = tx.Commit(ctx); err != nil {
		return nil, err
	}

	details := []operationsdto.StockMovementDetail{}
	for _, id := range wanted {
		detail := found[id]
		if detail == nil {
			continue
		}
		if line := detail.Movement.ReceiptLineID; line != nil {
			if receipt, ok := receipts[*line]; ok {
				detail.Receipt = &receipt
			}
		}
		if line := detail.Movement.OrderLineID; line != nil {
			if order, ok := orders[*line]; ok {
				detail.Order = &order
			}
		}
		details = append(details, *detail)
	}
	return details, nil
}

func (s *Service) GetTransactionHistoryDetail(ctx context.Context, c *authdto.Claims, id string) (operationsdto.TransactionHistoryDetail, error) {
	details, err := s.GetTransactionHistoryDetails(ctx, c, []string{id})
	if err != nil {
		return operationsdto.TransactionHistoryDetail{}, err
	}
	if len(details) == 0 {
		return operationsdto.TransactionHistoryDetail{}, pgx.ErrNoRows
	}
	return details[0], nil
}

// GetTransactionHistoryDetails returns the entries that exist and that this
// person may see, in the order asked for.
func (s *Service) GetTransactionHistoryDetails(ctx context.Context, c *authdto.Claims, ids []string) ([]operationsdto.TransactionHistoryDetail, error) {
	wanted, err := recordIDs(ids)
	if err != nil || len(wanted) == 0 {
		return []operationsdto.TransactionHistoryDetail{}, err
	}
	entries, _, err := s.listHistory(ctx, c, app.ListQuery{PageSize: len(wanted) * 2}, wanted)
	if err != nil || len(entries) == 0 {
		return []operationsdto.TransactionHistoryDetail{}, err
	}
	tx, err := database.BeginTenant(ctx, s.pool, c.IdentityID, c.MerchantID)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	// A sale is its own order; refunds and repair payments belong to one.
	orderOf := map[string]string{}
	refunds, payments := []string{}, []string{}
	for _, entry := range entries {
		switch entry.EventType {
		case "REFUND":
			refunds = append(refunds, entry.ID)
		case "REPAIR_CHECKOUT":
			payments = append(payments, entry.ID)
		default:
			orderOf[entry.ID] = entry.ID
		}
	}
	link := func(rows pgx.Rows) error {
		var id string
		var order *string
		if err := rows.Scan(&id, &order); err != nil {
			return err
		}
		if order != nil {
			orderOf[id] = *order
		}
		return nil
	}
	if len(refunds) > 0 {
		if err = eachRow(ctx, tx, link, `SELECT id::text,order_id::text FROM refunds WHERE merchant_id=$1::uuid AND id=ANY($2::uuid[])`, c.MerchantID, refunds); err != nil {
			return nil, err
		}
	}
	if len(payments) > 0 {
		if err = eachRow(ctx, tx, link, `SELECT id::text,order_id::text FROM payments WHERE merchant_id=$1::uuid AND id=ANY($2::uuid[])`, c.MerchantID, payments); err != nil {
			return nil, err
		}
	}
	orderIDs := []string{}
	for _, order := range orderOf {
		orderIDs = append(orderIDs, order)
	}
	records, err := loadOrderRecords(ctx, tx, c.MerchantID, orderIDs)
	if err != nil {
		return nil, err
	}
	if err = tx.Commit(ctx); err != nil {
		return nil, err
	}

	byID := map[string]operationsdto.TransactionHistoryEntry{}
	for _, entry := range entries {
		byID[entry.ID] = entry
	}
	details := []operationsdto.TransactionHistoryDetail{}
	for _, id := range wanted {
		entry, ok := byID[id]
		if !ok {
			continue
		}
		detail := operationsdto.TransactionHistoryDetail{
			Entry: entry, Lines: []operationsdto.TransactionOrderLine{},
			Payments: []operationsdto.TransactionPayment{}, Refunds: []operationsdto.TransactionRefund{},
			TotalCost: "0", GrossProfit: "0", GrossMargin: "0",
		}
		if record := records[orderOf[id]]; record != nil {
			order := record.order
			order.DeliveryPaymentStatus = entry.DeliveryPaymentStatus
			order.DeliveryFee = entry.DeliveryFee
			order.PaymentStatus = entry.PaymentStatus
			order.PaidTotal = entry.PaidTotal
			order.OutstandingTotal = entry.OutstandingTotal
			detail.Order = &order
			detail.Lines = append(detail.Lines, record.lines...)
			detail.Payments = append(detail.Payments, record.payments...)
			detail.Refunds = append(detail.Refunds, record.refunds...)
			detail.TotalCost, detail.GrossProfit, detail.GrossMargin = record.totalCost, record.grossProfit, record.grossMargin
		}
		details = append(details, detail)
	}
	return details, nil
}

type orderRecord struct {
	order                               operationsdto.TransactionOrderDetail
	lines                               []operationsdto.TransactionOrderLine
	payments                            []operationsdto.TransactionPayment
	refunds                             []operationsdto.TransactionRefund
	totalCost, grossProfit, grossMargin string
}

func loadOrderRecords(ctx context.Context, tx pgx.Tx, merchantID string, orderIDs []string) (map[string]*orderRecord, error) {
	records := map[string]*orderRecord{}
	if len(orderIDs) == 0 {
		return records, nil
	}
	err := eachRow(ctx, tx, func(rows pgx.Rows) error {
		record := &orderRecord{}
		order := &record.order
		if err := rows.Scan(
			&order.ID, &order.OrderNumber, &order.Channel, &order.Status, &order.CurrencyCode,
			&order.Subtotal, &order.DiscountTotal, &order.TaxTotal, &order.ShippingTotal, &order.GrandTotal,
			&order.CustomerName, &order.CustomerPhone, &order.ShopID, &order.ShopName,
			&order.DeliveryName, &order.DeliveryContact, &order.Note, &order.PaymentType,
			&order.CreatedAt, &order.PlacedAt, &order.UpdatedAt,
		); err != nil {
			return err
		}
		if records[order.ID] == nil {
			records[order.ID] = record
		}
		return nil
	}, `
		SELECT o.id::text,o.order_number,o.channel,o.status,o.currency_code::text,
		       o.subtotal::text,o.discount_total::text,o.tax_total::text,o.shipping_total::text,o.grand_total::text,
		       COALESCE(o.billing_address->>'name',cu.display_name,''),COALESCE(o.billing_address->>'phone',cu.phone,''),
		       COALESCE(COALESCE(so.shop_id,l.shop_id)::text,''),COALESCE(sh.name,''),
		       COALESCE(o.delivery_name,''),COALESCE(o.delivery_contact,''),COALESCE(o.note,''),COALESCE(o.payment_type,''),
		       o.created_at,o.placed_at,o.updated_at
		  FROM orders o
		  LEFT JOIN customers cu ON cu.merchant_id=o.merchant_id AND cu.id=o.customer_id
		  LEFT JOIN locations l ON l.merchant_id=o.merchant_id AND l.id=o.fulfillment_location_id
		  LEFT JOIN service_orders so ON so.merchant_id=o.merchant_id AND so.order_id=o.id
		  LEFT JOIN shops sh ON sh.merchant_id=o.merchant_id AND sh.id=COALESCE(so.shop_id,l.shop_id)
		 WHERE o.merchant_id=$1::uuid AND o.id=ANY($2::uuid[])`, merchantID, orderIDs)
	if err != nil {
		return nil, err
	}
	err = eachRow(ctx, tx, func(rows pgx.Rows) error {
		var orderID string
		var line operationsdto.TransactionOrderLine
		if err := rows.Scan(&orderID, &line.ID, &line.VariantID, &line.AssetID, &line.Description, &line.ProductName, &line.VariantName, &line.SKU,
			&line.Quantity, &line.UnitPrice, &line.OriginalUnitCost, &line.OriginalCost,
			&line.CostPosted,
			&line.DiscountAmount, &line.TaxAmount, &line.LineTotal, &line.GrossProfit, &line.GrossMargin); err != nil {
			return err
		}
		if record := records[orderID]; record != nil {
			record.lines = append(record.lines, line)
		}
		return nil
	}, `
		WITH line_costs AS (
			SELECT m.order_line_id,COALESCE(SUM(a.total_cost),0) AS total_cost
			  FROM inventory_movements m
			  JOIN inventory_cost_allocations a ON a.merchant_id=m.merchant_id AND a.consumption_movement_id=m.id
			 WHERE m.merchant_id=$1::uuid AND m.order_line_id IN (SELECT id FROM order_lines WHERE merchant_id=$1::uuid AND order_id=ANY($2::uuid[]))
			 GROUP BY m.order_line_id
		)
		SELECT ol.order_id::text,ol.id::text,COALESCE(ol.variant_id::text,''),COALESCE(ol.asset_id::text,''),ol.description,COALESCE(p.name,''),COALESCE(v.name,''),COALESCE(v.sku,''),
		       ol.quantity::text,ol.unit_price::text,
		       ROUND(COALESCE(lc.total_cost,0)/ol.quantity,2)::text,COALESCE(lc.total_cost,0)::text,
		       CASE WHEN ol.variant_id IS NULL OR NOT COALESCE(v.is_stock_tracked,FALSE) OR lc.order_line_id IS NOT NULL THEN TRUE ELSE FALSE END,
		       ol.discount_amount::text,ol.tax_amount::text,ol.line_total::text,
		       (ol.line_total-COALESCE(lc.total_cost,0))::text,
		       CASE WHEN ol.line_total=0 THEN '0' ELSE ROUND(((ol.line_total-COALESCE(lc.total_cost,0))/ol.line_total)*100,2)::text END
		  FROM order_lines ol
		  LEFT JOIN product_variants v ON v.merchant_id=ol.merchant_id AND v.id=ol.variant_id
		  LEFT JOIN products p ON p.merchant_id=v.merchant_id AND p.id=v.product_id
		  LEFT JOIN line_costs lc ON lc.order_line_id=ol.id
		 WHERE ol.merchant_id=$1::uuid AND ol.order_id=ANY($2::uuid[])
		 ORDER BY ol.order_id,ol.line_number`, merchantID, orderIDs)
	if err != nil {
		return nil, err
	}
	err = eachRow(ctx, tx, func(rows pgx.Rows) error {
		var orderID string
		var payment operationsdto.TransactionPayment
		if err := rows.Scan(&orderID, &payment.ID, &payment.Method, &payment.Status, &payment.Amount, &payment.CapturedAt, &payment.CreatedAt, &payment.Purpose); err != nil {
			return err
		}
		if record := records[orderID]; record != nil {
			record.payments = append(record.payments, payment)
		}
		return nil
	}, `SELECT order_id::text,id::text,method,status,amount::text,captured_at,created_at,purpose FROM payments WHERE merchant_id=$1::uuid AND order_id=ANY($2::uuid[]) ORDER BY created_at,id`, merchantID, orderIDs)
	if err != nil {
		return nil, err
	}
	err = eachRow(ctx, tx, func(rows pgx.Rows) error {
		var orderID string
		var refund operationsdto.TransactionRefund
		if err := rows.Scan(&orderID, &refund.ID, &refund.PaymentID, &refund.Status, &refund.Amount, &refund.Reason, &refund.CreatedAt); err != nil {
			return err
		}
		if record := records[orderID]; record != nil {
			record.refunds = append(record.refunds, refund)
		}
		return nil
	}, `SELECT order_id::text,id::text,payment_id::text,status,amount::text,COALESCE(reason,''),created_at FROM refunds WHERE merchant_id=$1::uuid AND order_id=ANY($2::uuid[]) ORDER BY created_at,id`, merchantID, orderIDs)
	if err != nil {
		return nil, err
	}
	err = eachRow(ctx, tx, func(rows pgx.Rows) error {
		var orderID, total, profit, margin string
		if err := rows.Scan(&orderID, &total, &profit, &margin); err != nil {
			return err
		}
		if record := records[orderID]; record != nil {
			record.totalCost, record.grossProfit, record.grossMargin = total, profit, margin
		}
		return nil
	}, `
		WITH costs AS (
			SELECT ol.order_id,SUM(a.total_cost) AS total
			  FROM inventory_cost_allocations a
			  JOIN inventory_movements m ON m.merchant_id=a.merchant_id AND m.id=a.consumption_movement_id
			  JOIN order_lines ol ON ol.merchant_id=m.merchant_id AND ol.id=m.order_line_id
			 WHERE ol.merchant_id=$1::uuid AND ol.order_id=ANY($2::uuid[])
			 GROUP BY ol.order_id
		)
		SELECT o.id::text,COALESCE(costs.total,0)::text,(o.grand_total-COALESCE(costs.total,0))::text,
		       CASE WHEN o.grand_total=0 THEN '0' ELSE ROUND(((o.grand_total-COALESCE(costs.total,0))/o.grand_total)*100,2)::text END
		  FROM orders o LEFT JOIN costs ON costs.order_id=o.id WHERE o.merchant_id=$1::uuid AND o.id=ANY($2::uuid[])`, merchantID, orderIDs)
	return records, err
}
