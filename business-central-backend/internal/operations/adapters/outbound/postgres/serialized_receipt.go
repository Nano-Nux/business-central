package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"business-central-backend/internal/app"
	authdto "business-central-backend/internal/auth/application/dto"
	"business-central-backend/internal/operations/application/dto"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

func serializedWriteError(err error, duplicateMessage string) error {
	var postgresError *pgconn.PgError
	if errors.As(err, &postgresError) && postgresError.Code == "23505" {
		return app.Validation(duplicateMessage, nil)
	}
	return err
}

func serializedReceiptScope(ctx context.Context, tx pgx.Tx, claims *authdto.Claims, location string) error {
	if err := requireStockMerchant(ctx, tx, claims); err != nil {
		return err
	}
	var allowed bool
	err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM locations l JOIN user_memberships um ON um.merchant_id=l.merchant_id AND um.id=$3::uuid WHERE l.merchant_id=$1::uuid AND l.id=$2::uuid AND l.shop_id IS NOT NULL AND (um.shop_id IS NULL OR um.shop_id=l.shop_id))`, claims.MerchantID, location, claims.MembershipID).Scan(&allowed)
	if err != nil {
		return err
	}
	if !allowed {
		return app.Validation("Select an inventory location in the assigned shop.", nil)
	}
	return nil
}

func (s *Service) ReceiveSerializedStock(ctx context.Context, claims *authdto.Claims, request dto.SerializedReceiptRequest) (dto.SerializedReceipt, error) {
	if claims == nil || claims.PlatformAdmin {
		return dto.SerializedReceipt{}, app.NewError("FORBIDDEN", "Only the merchant owner can receive serialized stock.", 403)
	}
	// Replayed commands also require the owner's current membership and shop scope.
	_, err := writeOperation(ctx, s.pool, claims, func(tx pgx.Tx) (bool, error) {
		return true, serializedReceiptScope(ctx, tx, claims, request.DestinationLocationID)
	})
	if err != nil {
		return dto.SerializedReceipt{}, err
	}
	return writeIdempotent(ctx, s.pool, claims, "inventory.serialized-receipt", request.EventKey, request, func(tx pgx.Tx) (dto.SerializedReceipt, error) {
		result := dto.SerializedReceipt{EventKey: request.EventKey, AssetIDs: []string{}, MovementIDs: []string{}}
		if err := serializedReceiptScope(ctx, tx, claims, request.DestinationLocationID); err != nil {
			return result, err
		}
		var unitID, shopID string
		var stockTracked, active bool
		if err := tx.QueryRow(ctx, `SELECT pv.base_unit_id::text,pv.is_stock_tracked,p.is_active FROM product_variants pv JOIN products p ON p.merchant_id=pv.merchant_id AND p.id=pv.product_id WHERE pv.merchant_id=$1::uuid AND pv.id=$2::uuid FOR UPDATE OF pv`, claims.MerchantID, request.VariantID).Scan(&unitID, &stockTracked, &active); err != nil {
			return result, err
		}
		if !stockTracked || !active {
			return result, app.Validation("Choose an active stock-tracked product.", nil)
		}
		if err := tx.QueryRow(ctx, `SELECT shop_id::text FROM locations WHERE merchant_id=$1::uuid AND id=$2::uuid AND is_active`, claims.MerchantID, request.DestinationLocationID).Scan(&shopID); err != nil {
			return result, err
		}
		var batches, expiry, serials, reconciled bool
		if err := tx.QueryRow(ctx, `SELECT COALESCE((SELECT track_batches FROM variant_inventory_policies WHERE merchant_id=$1::uuid AND variant_id=$2::uuid),false),COALESCE((SELECT track_expiry FROM variant_inventory_policies WHERE merchant_id=$1::uuid AND variant_id=$2::uuid),false),COALESCE((SELECT track_serials FROM variant_inventory_policies WHERE merchant_id=$1::uuid AND variant_id=$2::uuid),false),(SELECT COALESCE(sum(quantity_on_hand),0) FROM inventory_balances WHERE merchant_id=$1::uuid AND variant_id=$2::uuid)=(SELECT count(*) FROM inventory_assets WHERE merchant_id=$1::uuid AND variant_id=$2::uuid AND status='ACTIVE')`, claims.MerchantID, request.VariantID).Scan(&batches, &expiry, &serials, &reconciled); err != nil {
			return result, err
		}
		if batches || expiry || !reconciled {
			return result, app.Validation("Use the batch receiving workflow or reconcile existing stock before enabling per-unit tracking.", nil)
		}
		if request.TrackSerials && !serials {
			var missingSerials bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM inventory_assets WHERE merchant_id=$1::uuid AND variant_id=$2::uuid AND status='ACTIVE' AND serial_id IS NULL)`, claims.MerchantID, request.VariantID).Scan(&missingSerials); err != nil {
				return result, err
			}
			if missingSerials {
				return result, app.Validation("Existing active stock has no serial numbers. Reconcile those units before enabling serial tracking.", nil)
			}
		}
		serials = serials || request.TrackSerials
		if _, err := tx.Exec(ctx, `INSERT INTO variant_inventory_policies(merchant_id,variant_id,track_unique_assets,track_serials,allow_pack_breaking) VALUES($1::uuid,$2::uuid,true,$3,false) ON CONFLICT(merchant_id,variant_id) DO UPDATE SET track_unique_assets=true,track_serials=EXCLUDED.track_serials,allow_pack_breaking=false,updated_at=now()`, claims.MerchantID, request.VariantID, serials); err != nil {
			return result, err
		}
		for index, unit := range request.Units {
			if serials && unit.SerialNumber == "" {
				return result, app.Validation("Every serial-tracked unit requires a serial number.", nil)
			}
			var movement, asset string
			if err := tx.QueryRow(ctx, `INSERT INTO inventory_movements(merchant_id,variant_id,movement_type,destination_location_id,quantity,unit_id,unit_cost,event_key) VALUES($1::uuid,$2::uuid,'RECEIPT',$3::uuid,1,$4::uuid,$5::numeric,$6) RETURNING id::text`, claims.MerchantID, request.VariantID, request.DestinationLocationID, unitID, request.UnitCost, fmt.Sprintf("%s:unit:%d", request.EventKey, index)).Scan(&movement); err != nil {
				return result, err
			}
			var serial *string
			if unit.SerialNumber != "" {
				var id string
				if err := tx.QueryRow(ctx, `INSERT INTO inventory_serials(merchant_id,variant_id,location_id,serial_number) VALUES($1::uuid,$2::uuid,$3::uuid,$4) RETURNING id::text`, claims.MerchantID, request.VariantID, request.DestinationLocationID, unit.SerialNumber).Scan(&id); err != nil {
					return result, serializedWriteError(err, "This serial number is already in use.")
				}
				serial = &id
				if _, err := tx.Exec(ctx, `INSERT INTO inventory_movement_serials(merchant_id,movement_id,serial_id) VALUES($1::uuid,$2::uuid,$3::uuid)`, claims.MerchantID, movement, id); err != nil {
					return result, err
				}
			}
			if err := tx.QueryRow(ctx, `INSERT INTO inventory_assets(merchant_id,variant_id,location_id,serial_id,asset_tag) VALUES($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5) RETURNING id::text`, claims.MerchantID, request.VariantID, request.DestinationLocationID, serial, unit.AssetTag).Scan(&asset); err != nil {
				return result, serializedWriteError(err, "This asset tag is already in use.")
			}
			if _, err := tx.Exec(ctx, `INSERT INTO inventory_movement_assets(merchant_id,movement_id,asset_id) VALUES($1::uuid,$2::uuid,$3::uuid)`, claims.MerchantID, movement, asset); err != nil {
				return result, err
			}
			if _, err := tx.Exec(ctx, `INSERT INTO barcode_registry(merchant_id,code,normalized_code,asset_id,is_primary) VALUES($1::uuid,$2,$3,$4::uuid,true)`, claims.MerchantID, unit.Barcode, strings.ToLower(unit.Barcode), asset); err != nil {
				return result, serializedWriteError(err, "This barcode is already assigned.")
			}
			result.AssetIDs = append(result.AssetIDs, asset)
			result.MovementIDs = append(result.MovementIDs, movement)
			payload, _ := json.Marshal(map[string]any{"id": movement, "merchant_id": claims.MerchantID, "shop_id": shopID, "variant_id": request.VariantID, "destination_location_id": request.DestinationLocationID, "quantity": "1", "unit_cost": request.UnitCost, "asset_id": asset, "event_key": fmt.Sprintf("%s:unit:%d", request.EventKey, index)})
			if _, err := tx.Exec(ctx, `INSERT INTO sync_entity_versions(merchant_id,entity_type,entity_id,version) VALUES($1::uuid,'STOCK_RECEIPT',$2::uuid,1)`, claims.MerchantID, movement); err != nil {
				return result, err
			}
			if _, err := tx.Exec(ctx, `INSERT INTO sync_changes(merchant_id,shop_id,server_sequence,entity_type,entity_id,entity_version,operation_type,payload) VALUES($1::uuid,$2::uuid,nextval('sync_server_sequence_seq'),'STOCK_RECEIPT',$3::uuid,1,'CREATE',$4::jsonb)`, claims.MerchantID, shopID, movement, payload); err != nil {
				return result, err
			}
		}
		payload, err := json.Marshal(result)
		if err != nil {
			return result, err
		}
		_, err = tx.Exec(ctx, `INSERT INTO audit_events(merchant_id,actor_membership_id,action,entity_type,entity_id,after_data) VALUES($1::uuid,$2::uuid,'inventory.serialized.receive','product_variant',$3::uuid,$4::jsonb)`, claims.MerchantID, claims.MembershipID, request.VariantID, payload)
		return result, err
	})
}
