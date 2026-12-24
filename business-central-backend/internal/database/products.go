package database

import (
	"context"
	"errors"
	"fmt"

	"business-central-backend/internal/app"
	"github.com/jackc/pgx/v5"
)

type rowQuerier interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// memberShop is the shop a membership ($2) is assigned to, or NULL.
const memberShop = `(SELECT shop_id FROM user_memberships WHERE merchant_id=$1::uuid AND id=NULLIF($2,'')::uuid)`

// productLists finds the product list a catalog record ($3) belongs to.
var productLists = map[string]string{
	"product": `SELECT owner_shop_id FROM products WHERE merchant_id=$1::uuid AND id=$3::uuid`,
	"variant": `SELECT owner_shop_id FROM product_variants WHERE merchant_id=$1::uuid AND id=$3::uuid`,
	"barcode": `SELECT owner_shop_id FROM barcode_registry WHERE merchant_id=$1::uuid AND id=$3::uuid`,
	"image": `SELECT p.owner_shop_id FROM catalog_product_images i JOIN products p ON p.merchant_id=i.merchant_id AND p.id=i.product_id WHERE i.merchant_id=$1::uuid AND i.id=$3::uuid
		UNION ALL SELECT v.owner_shop_id FROM catalog_variant_images i JOIN product_variants v ON v.merchant_id=i.merchant_id AND v.id=i.variant_id WHERE i.merchant_id=$1::uuid AND i.id=$3::uuid`,
}

// RequireListedProduct hides products of other product lists from a membership
// that is assigned to one shop: the answer is "not found". Memberships without
// an assigned shop manage every list of the merchant.
func RequireListedProduct(ctx context.Context, q rowQuerier, merchantID, membershipID, kind, id string) error {
	if membershipID == "" || id == "" {
		return nil
	}
	list, known := productLists[kind]
	if !known {
		return fmt.Errorf("unknown product record kind %q", kind)
	}
	var hidden bool
	err := q.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM (`+list+`) record WHERE NOT shop_lists_product($1::uuid,`+memberShop+`,record.owner_shop_id))`, merchantID, membershipID, id).Scan(&hidden)
	if err != nil {
		return err
	}
	if hidden {
		return pgx.ErrNoRows
	}
	return nil
}

// ProductOwnerShop decides which list a new product joins: nil is the shared
// list of the merchant, otherwise it is the shop that keeps its own products.
func ProductOwnerShop(ctx context.Context, q rowQuerier, merchantID, membershipID, requestedShopID string) (*string, error) {
	var shopID *string
	if err := q.QueryRow(ctx, `SELECT COALESCE(`+memberShop+`,NULLIF($3,'')::uuid)::text`, merchantID, membershipID, requestedShopID).Scan(&shopID); err != nil {
		return nil, err
	}
	if shopID == nil {
		return nil, nil
	}
	var shared bool
	err := q.QueryRow(ctx, `SELECT share_merchant_products FROM shops WHERE merchant_id=$1::uuid AND id=$2::uuid`, merchantID, *shopID).Scan(&shared)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, app.Validation("Choose a valid shop.", nil)
	}
	if err != nil || shared {
		return nil, err
	}
	return shopID, nil
}
