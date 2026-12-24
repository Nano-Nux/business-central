package postgres

import (
	"context"
	"fmt"

	"business-central-backend/internal/app"
	authdto "business-central-backend/internal/auth/application/dto"
	"business-central-backend/internal/database"
	"github.com/jackc/pgx/v5"
)

// assignedShop is the shop a staff membership is limited to, or NULL.
const assignedShop = `(SELECT shop_id FROM user_memberships WHERE merchant_id=$1::uuid AND id=NULLIF($2,'')::uuid)`

// shopOwners resolves a record ($3) to the shops it belongs to.
var shopOwners = map[string]string{
	"shop":          `SELECT id AS shop_id FROM shops WHERE merchant_id=$1::uuid AND id=$3::uuid`,
	"service_order": `SELECT shop_id FROM service_orders WHERE merchant_id=$1::uuid AND id=$3::uuid`,
	"service_item":  serviceChild("service_order_items"),
	"appointment":   serviceChild("service_appointments"),
	"note":          serviceChild("service_order_notes"),
	"billing":       serviceChild("service_order_billings"),
	"work_item":     serviceChild("service_order_work_items"),
	"repair":        `SELECT so.shop_id FROM repair_orders x JOIN service_orders so ON so.merchant_id=x.merchant_id AND so.id=x.service_order_id WHERE x.merchant_id=$1::uuid AND x.id=$3::uuid`,
	"image":         repairChild("repair_order_images"),
	"diagnostic":    repairChild("repair_diagnostics"),
	"part":          repairChild("repair_order_parts"),
	"approval":      repairChild("repair_approvals"),
	"warranty":      repairChild("repair_warranties"),
	"preset":        `SELECT shop_id FROM repair_presets WHERE merchant_id=$1::uuid AND id=$3::uuid`,
	"device": `SELECT so.shop_id FROM repair_orders x JOIN service_orders so ON so.merchant_id=x.merchant_id AND so.id=x.service_order_id WHERE x.merchant_id=$1::uuid AND x.device_id=$3::uuid
		UNION ALL SELECT so.shop_id FROM repair_work_item_devices d JOIN service_order_work_items wi ON wi.merchant_id=d.merchant_id AND wi.id=d.work_item_id JOIN service_orders so ON so.merchant_id=wi.merchant_id AND so.id=wi.service_order_id WHERE d.merchant_id=$1::uuid AND d.repair_device_id=$3::uuid`,
	"field_value": `SELECT so.shop_id FROM custom_field_values v JOIN repair_orders x ON x.merchant_id=v.merchant_id AND x.id=v.entity_id JOIN service_orders so ON so.merchant_id=x.merchant_id AND so.id=x.service_order_id WHERE v.merchant_id=$1::uuid AND v.id=$3::uuid
		UNION ALL SELECT so.shop_id FROM custom_field_values v JOIN service_order_work_items x ON x.merchant_id=v.merchant_id AND x.id=v.entity_id JOIN service_orders so ON so.merchant_id=x.merchant_id AND so.id=x.service_order_id WHERE v.merchant_id=$1::uuid AND v.id=$3::uuid`,
}

func serviceChild(table string) string {
	return `SELECT so.shop_id FROM ` + table + ` x JOIN service_orders so ON so.merchant_id=x.merchant_id AND so.id=x.service_order_id WHERE x.merchant_id=$1::uuid AND x.id=$3::uuid`
}

func repairChild(table string) string {
	return `SELECT so.shop_id FROM ` + table + ` x JOIN repair_orders ro ON ro.merchant_id=x.merchant_id AND ro.id=x.repair_order_id JOIN service_orders so ON so.merchant_id=ro.merchant_id AND so.id=ro.service_order_id WHERE x.merchant_id=$1::uuid AND x.id=$3::uuid`
}

// AuthorizeShopRecord refuses a record of another shop to a membership that is
// assigned to one shop. The answer is "not found", so it reveals nothing about
// the other shop. Records without any shop stay visible to the whole merchant.
func (r *Repository) AuthorizeShopRecord(ctx context.Context, c *authdto.Claims, kind, id string) error {
	if c.PlatformAdmin || c.MembershipID == "" || id == "" {
		return nil
	}
	owners, known := shopOwners[kind]
	if !known {
		return fmt.Errorf("unknown shop record kind %q", kind)
	}
	var allowed bool
	err := database.Tenant(r.pool, c.IdentityID, c.MerchantID).QueryRow(ctx, `WITH mine AS (SELECT `+assignedShop+` AS shop_id), owners AS (`+owners+`)
		SELECT mine.shop_id IS NULL OR EXISTS(SELECT 1 FROM owners WHERE owners.shop_id=mine.shop_id) OR NOT EXISTS(SELECT 1 FROM owners WHERE owners.shop_id IS NOT NULL) FROM mine`, c.MerchantID, c.MembershipID, id).Scan(&allowed)
	if err != nil {
		return err
	}
	if !allowed {
		return pgx.ErrNoRows
	}
	return nil
}

// forceAssignedShop replaces a requested shop with the membership's own shop.
func forceAssignedShop(ctx context.Context, tx pgx.Tx, c *authdto.Claims, requested *string) (*string, error) {
	if c.PlatformAdmin || c.MembershipID == "" {
		return requested, nil
	}
	var shopID *string
	if err := tx.QueryRow(ctx, `SELECT `+assignedShop+`::text`, c.MerchantID, c.MembershipID).Scan(&shopID); err != nil {
		return nil, err
	}
	if shopID == nil {
		return requested, nil
	}
	if requested != nil && *requested != "" && *requested != *shopID {
		return nil, app.NewError("FORBIDDEN", "You are assigned to another shop.", 403)
	}
	return shopID, nil
}
