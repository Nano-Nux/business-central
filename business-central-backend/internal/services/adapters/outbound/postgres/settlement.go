package postgres

import (
	"context"

	"github.com/jackc/pgx/v5"
)

// RepairSettlement is a repair's payment position after its total or its
// captured payments changed.
type RepairSettlement struct {
	Status, PaymentStatus, Paid, Total string
}

// SettleRepairPayment derives a repair's payment status from its current total
// and captured payments. Payment and work are separate: paying in advance never
// completes a repair. A repair that was free of charge is settled once it is
// completed. A paid repair that is ready for pickup is handed over and
// closed, and only a repair that is both paid and completed fulfills its order.
func SettleRepairPayment(ctx context.Context, tx pgx.Tx, merchantID, repairOrderID string) (RepairSettlement, error) {
	var result RepairSettlement
	var serviceOrderID, orderID string
	err := tx.QueryRow(ctx, `
		WITH paid AS (
			SELECT COALESCE(SUM(p.amount-COALESCE((SELECT SUM(rf.amount) FROM refunds rf WHERE rf.merchant_id=p.merchant_id AND rf.payment_id=p.id AND rf.status='SUCCEEDED'),0)),0) AS amount
			FROM repair_payment_allocations a JOIN payments p ON p.merchant_id=a.merchant_id AND p.id=a.payment_id
			WHERE a.merchant_id=$1::uuid AND a.repair_order_id=$2::uuid AND p.status IN ('CAPTURED','PARTIALLY_REFUNDED','REFUNDED')
		)
		UPDATE repair_orders ro SET deposit_paid=paid.amount,
			payment_status=CASE WHEN paid.amount>=ro.total_cost AND (ro.total_cost>0 OR ro.status='COMPLETED') THEN 'PAID' WHEN paid.amount>0 THEN 'DEPOSIT_PAID' ELSE 'UNPAID' END,
			status=CASE WHEN paid.amount>=ro.total_cost AND ro.total_cost>0 AND ro.status='READY_FOR_PICKUP' THEN 'COMPLETED' ELSE ro.status END,
			completed_at=CASE WHEN paid.amount>=ro.total_cost AND ro.total_cost>0 AND ro.status='READY_FOR_PICKUP' THEN COALESCE(ro.completed_at,now()) ELSE ro.completed_at END
		FROM paid, service_orders so
		WHERE ro.merchant_id=$1::uuid AND ro.id=$2::uuid AND so.merchant_id=ro.merchant_id AND so.id=ro.service_order_id
		RETURNING ro.status,ro.payment_status,ro.deposit_paid::text,ro.total_cost::text,so.id::text,COALESCE(so.order_id::text,'')`, merchantID, repairOrderID).
		Scan(&result.Status, &result.PaymentStatus, &result.Paid, &result.Total, &serviceOrderID, &orderID)
	if err != nil || orderID == "" {
		return result, err
	}
	if result.PaymentStatus != "PAID" || result.Status != "COMPLETED" {
		if result.PaymentStatus == "UNPAID" {
			return result, nil
		}
		return result, advanceCanonicalOrderStatus(ctx, tx, merchantID, orderID, "PENDING_PAYMENT")
	}
	if _, err = tx.Exec(ctx, `UPDATE service_order_work_items SET status='COMPLETED',updated_at=now() WHERE merchant_id=$1::uuid AND service_order_id=$2::uuid AND status NOT IN ('COMPLETED','CANCELLED')`, merchantID, serviceOrderID); err != nil {
		return result, err
	}
	if _, err = tx.Exec(ctx, `UPDATE service_orders SET status='COMPLETED',completed_at=COALESCE(completed_at,now()) WHERE merchant_id=$1::uuid AND id=$2::uuid`, merchantID, serviceOrderID); err != nil {
		return result, err
	}
	if err = advanceCanonicalOrderStatus(ctx, tx, merchantID, orderID, "FULFILLED"); err != nil {
		return result, err
	}
	_, err = tx.Exec(ctx, `INSERT INTO inventory_movements(merchant_id,variant_id,movement_type,source_location_id,quantity,unit_id,entered_quantity,order_line_id,event_key)
		SELECT ol.merchant_id,ol.variant_id,'SALE',o.fulfillment_location_id,
		       convert_unit_quantity(ol.merchant_id,ol.quantity,ol.unit_id,pv.base_unit_id),
		       ol.unit_id,ol.quantity,ol.id,'repair-order-line:'||ol.id
		  FROM order_lines ol
		  JOIN orders o ON o.merchant_id=ol.merchant_id AND o.id=ol.order_id
		  JOIN product_variants pv ON pv.merchant_id=ol.merchant_id AND pv.id=ol.variant_id
		 WHERE ol.merchant_id=$1::uuid AND ol.order_id=$2::uuid AND pv.is_stock_tracked
		   AND NOT EXISTS (SELECT 1 FROM inventory_movements im WHERE im.merchant_id=ol.merchant_id AND im.order_line_id=ol.id AND im.movement_type='SALE')`, merchantID, orderID)
	return result, err
}
