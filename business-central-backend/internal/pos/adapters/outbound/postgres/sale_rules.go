package postgres

import (
	"context"
	"slices"
	"strconv"
	"strings"

	"business-central-backend/internal/app"
	authdto "business-central-backend/internal/auth/application/dto"
	posdto "business-central-backend/internal/pos/application/dto"
	"github.com/jackc/pgx/v5"
)

const unpricedItem = "This item has no selling price. Add it to the default price list before selling it."

func sameText(a, b string) bool { return strings.TrimSpace(a) == strings.TrimSpace(b) }

// sameNumber compares amounts by value, so "0", "" and "0.00" are equal.
func sameNumber(a, b string) bool {
	number := func(value string) (float64, bool) {
		if value = strings.TrimSpace(value); value == "" {
			return 0, true
		}
		parsed, err := strconv.ParseFloat(value, 64)
		return parsed, err == nil
	}
	x, okX := number(a)
	y, okY := number(b)
	if !okX || !okY {
		return sameText(a, b)
	}
	return x == y
}

// sameSale reports whether two requests with one idempotency key describe the
// same checkout. A checkout whose answer was lost is sent again through
// synchronization, which formats amounts differently and names an unconfirmed
// payment differently, so the meaning is compared and not the text.
func sameSale(a, b CreateSaleRequest) bool {
	if a.CustomerID == "" || b.CustomerID == "" {
		// Older records hold the customer that was found by name and phone.
		a.CustomerID, b.CustomerID = "", ""
	}
	if !sameText(a.ShopID, b.ShopID) || !sameText(a.LocationID, b.LocationID) ||
		!sameText(a.CustomerID, b.CustomerID) || !sameText(a.CustomerName, b.CustomerName) || !sameText(a.CustomerPhone, b.CustomerPhone) ||
		!sameText(a.DeliveryID, b.DeliveryID) || !sameText(a.PromotionID, b.PromotionID) || !sameText(a.PaymentTypeID, b.PaymentTypeID) ||
		!sameText(a.Note, b.Note) || !sameNumber(a.DeliveryFee, b.DeliveryFee) || !sameNumber(a.ManualPromotion, b.ManualPromotion) {
		return false
	}
	if strings.TrimSpace(a.PaymentTypeID) == "" && !strings.EqualFold(strings.TrimSpace(a.PaymentMethod), strings.TrimSpace(b.PaymentMethod)) {
		return false
	}
	return slices.EqualFunc(a.Lines, b.Lines, func(x, y posdto.SaleLineRequest) bool {
		return sameText(x.VariantID, y.VariantID) && sameText(x.AssetID, y.AssetID) && sameNumber(x.Quantity, y.Quantity)
	})
}

func sameRefund(a, b CreateRefundRequest) bool {
	return sameText(a.PaymentID, b.PaymentID) && sameNumber(a.Amount, b.Amount) && sameText(a.Reason, b.Reason) &&
		sameText(a.RefundID, b.RefundID) && a.ReturnToStock == b.ReturnToStock && slices.Equal(a.ReturnLineIDs, b.ReturnLineIDs)
}

func otherShop() error {
	return app.NewError("SHOP_FORBIDDEN", "Your account is assigned to another shop.", 403)
}

// assignedShop is the only shop a member may work in, or empty when the member
// may work in every shop of the merchant.
func assignedShop(ctx context.Context, tx pgx.Tx, c *authdto.Claims) (string, error) {
	if c.MembershipID == "" {
		return "", nil
	}
	var shop string
	err := tx.QueryRow(ctx, `SELECT COALESCE(shop_id::text,'') FROM user_memberships WHERE merchant_id=$1::uuid AND id=$2::uuid`, c.MerchantID, c.MembershipID).Scan(&shop)
	return shop, err
}

// requireShop refuses work in a shop other than the one the member is assigned to.
func requireShop(ctx context.Context, tx pgx.Tx, c *authdto.Claims, shopID string) error {
	assigned, err := assignedShop(ctx, tx, c)
	if err != nil {
		return err
	}
	if assigned != "" && !strings.EqualFold(assigned, strings.TrimSpace(shopID)) {
		return otherShop()
	}
	return nil
}

// requireOwnShop refuses a sale that names another shop or its stock location,
// instead of quietly recording it in the member's own shop.
func requireOwnShop(ctx context.Context, tx pgx.Tx, merchantID, assigned, shopID, locationID string) error {
	if shopID = strings.TrimSpace(shopID); shopID != "" && !strings.EqualFold(shopID, assigned) {
		return otherShop()
	}
	if locationID = strings.TrimSpace(locationID); locationID == "" {
		return nil
	}
	var own bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM locations WHERE merchant_id=$1::uuid AND id::text=lower($2) AND shop_id=$3::uuid)`, merchantID, locationID, assigned).Scan(&own); err != nil {
		return err
	}
	if !own {
		return otherShop()
	}
	return nil
}

// memberShop limits a query to the shop of the member in the given parameter.
func memberShop(column, parameter string) string {
	return ` AND EXISTS(SELECT 1 FROM user_memberships scope WHERE scope.merchant_id=$1::uuid AND scope.id=NULLIF(` + parameter + `,'')::uuid AND scope.shop_id IS NOT NULL AND scope.shop_id<>` + column + `) IS FALSE`
}

// redeemPromotion counts a promotion once for an order. Past sales keep the
// promotion they were made with, even when it has ended since.
func redeemPromotion(ctx context.Context, tx pgx.Tx, merchantID, orderID, promotionID string, codeID *string, past bool) error {
	if past {
		if _, err := tx.Exec(ctx, `SELECT set_config('app.past_promotion','on',true)`); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(ctx, `INSERT INTO promotion_redemptions(merchant_id,promotion_id,order_id,code_id) VALUES($1,$2,$3,$4)`, merchantID, promotionID, orderID, codeID); err != nil {
		return err
	}
	if past {
		_, err := tx.Exec(ctx, `SELECT set_config('app.past_promotion','',true)`)
		return err
	}
	return nil
}

type orderPromotion struct {
	promotionID string
	codeID      *string
	discount    float64
}

// restorePromotions records the promotions of a corrected sale again. Their
// amounts never exceed the discount that is left after the correction.
func restorePromotions(ctx context.Context, tx pgx.Tx, merchantID, orderID string, promotions []orderPromotion, discountTotal string) error {
	left, _ := strconv.ParseFloat(discountTotal, 64)
	for _, promotion := range promotions {
		amount := money(min(promotion.discount, left))
		if amount <= 0 {
			continue
		}
		var applies bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM order_lines WHERE merchant_id=$1::uuid AND order_id=$2::uuid AND variant_id IS NOT NULL AND promotion_applies_to_variant($1::uuid,$3::uuid,variant_id))`, merchantID, orderID, promotion.promotionID).Scan(&applies); err != nil {
			return err
		}
		if !applies {
			continue
		}
		if _, err := tx.Exec(ctx, `INSERT INTO order_promotions(merchant_id,order_id,promotion_id,code_id,discount_amount) VALUES($1,$2,$3,$4,$5)`, merchantID, orderID, promotion.promotionID, promotion.codeID, amount); err != nil {
			return err
		}
		if err := redeemPromotion(ctx, tx, merchantID, orderID, promotion.promotionID, promotion.codeID, true); err != nil {
			return err
		}
		left = money(left - amount)
	}
	return nil
}
