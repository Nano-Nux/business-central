package postgres

import (
	"context"
	"errors"
	"strconv"
	"strings"

	"business-central-backend/internal/app"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

func validateRepairStockAsset(ctx context.Context, tx pgx.Tx, merchant, variant, location, quantity string, stockTracked bool, asset *string) error {
	var required, requireSerial bool
	if err := tx.QueryRow(ctx, `SELECT COALESCE((SELECT track_serials OR track_unique_assets FROM variant_inventory_policies WHERE merchant_id=$1::uuid AND variant_id=$2::uuid),false),COALESCE((SELECT track_serials FROM variant_inventory_policies WHERE merchant_id=$1::uuid AND variant_id=$2::uuid),false)`, merchant, variant).Scan(&required, &requireSerial); err != nil {
		return err
	}
	if asset == nil || strings.TrimSpace(*asset) == "" {
		if required {
			return app.Validation("Select the specific stock asset for this repair part.", nil)
		}
		return nil
	}
	value, err := strconv.ParseFloat(quantity, 64)
	if err != nil || value != 1 || !stockTracked {
		return app.Validation("A serialized replacement part requires quantity one and inventory tracking.", nil)
	}
	if _, err = uuid.Parse(*asset); err != nil {
		return app.Validation("Select a valid stock asset.", nil)
	}
	var available bool
	err = tx.QueryRow(ctx, `SELECT a.variant_id=$3::uuid AND a.location_id=$4::uuid AND a.status='ACTIVE' AND (NOT $5::boolean OR a.serial_id IS NOT NULL) AND (a.serial_id IS NULL OR (serial.status='AVAILABLE' AND serial.location_id=$4::uuid)) FROM inventory_assets a LEFT JOIN inventory_serials serial ON serial.merchant_id=a.merchant_id AND serial.id=a.serial_id WHERE a.merchant_id=$1::uuid AND a.id=$2::uuid FOR UPDATE OF a`, merchant, *asset, variant, location, requireSerial).Scan(&available)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && !available) {
		return app.Validation("The selected stock asset is unavailable in this repair's location.", nil)
	}
	return err
}
