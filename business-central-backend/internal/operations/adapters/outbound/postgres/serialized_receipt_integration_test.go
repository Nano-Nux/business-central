package postgres

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	authdto "business-central-backend/internal/auth/application/dto"
	operationsapp "business-central-backend/internal/operations/application"
	"business-central-backend/internal/operations/application/dto"
	pospostgres "business-central-backend/internal/pos/adapters/outbound/postgres"
	posdto "business-central-backend/internal/pos/application/dto"
	servicespostgres "business-central-backend/internal/services/adapters/outbound/postgres"
	servicesdto "business-central-backend/internal/services/application/dto"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestConfiguredDatabaseSerializedReceipt(t *testing.T) {
	if os.Getenv("RUN_DB_TESTS") != "1" {
		t.Skip("set RUN_DB_TESTS=1 with an isolated test database")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	pool, err := pgxpool.New(ctx, os.Getenv("DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	adminPool := pool
	// Keep all fixtures in a private schema so immutable ledger rows can be
	// removed even when an assertion fails.
	schemaName := "serialized_test_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	quotedSchema := pgx.Identifier{schemaName}.Sanitize()
	if _, err = pool.Exec(ctx, "CREATE SCHEMA "+quotedSchema); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if _, cleanupErr := adminPool.Exec(context.Background(), "DROP SCHEMA "+quotedSchema+" CASCADE"); cleanupErr != nil {
			t.Errorf("drop test schema: %v", cleanupErr)
		}
	}()
	config, err := pgxpool.ParseConfig(os.Getenv("DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	config.ConnConfig.RuntimeParams["search_path"] = schemaName + ",public"
	fixturePool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	defer fixturePool.Close()
	schema, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "..", "schema.sql"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = fixturePool.Exec(ctx, string(schema)); err != nil {
		t.Fatalf("initialize test schema: %v", err)
	}
	pool = fixturePool
	merchant, identity, member, shop, location, product, variant, unit, role := uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO user_identities(id,email,password_hash) VALUES($1::uuid,$1::uuid::text||'@serialized.test','unused')`, identity)
	exec(`INSERT INTO merchants(id,name,slug,default_currency_code) VALUES($1::uuid,'Serialized test',$1::uuid::text,'USD')`, merchant)
	exec(`INSERT INTO shops(id,merchant_id,name,code) VALUES($1,$2,'Main','MAIN')`, shop, merchant)
	exec(`INSERT INTO user_memberships(id,merchant_id,identity_id,display_name,shop_id) VALUES($1,$2,$3,'Owner',$4)`, member, merchant, identity, shop)
	exec(`INSERT INTO roles(id,merchant_id,code,name) VALUES($1,$2,'merchant','Merchant')`, role, merchant)
	exec(`INSERT INTO membership_roles(merchant_id,membership_id,role_id) VALUES($1,$2,$3)`, merchant, member, role)
	exec(`INSERT INTO locations(id,merchant_id,shop_id,code,name,location_type) VALUES($1,$2,$3,'MAIN','Main','SHOP')`, location, merchant, shop)
	exec(`INSERT INTO unit_definitions(id,merchant_id,code,name,dimension_code,allows_decimal) VALUES($1,$2,'EA','Each','COUNT',false)`, unit, merchant)
	exec(`INSERT INTO products(id,merchant_id,name,product_type) VALUES($1,$2,'Phone','PHYSICAL')`, product, merchant)
	exec(`INSERT INTO product_variants(id,merchant_id,product_id,sku,name,base_unit_id,is_stock_tracked) VALUES($1,$2,$3,'PHONE','Phone',$4,true)`, variant, merchant, product, unit)
	appRole := pgx.Identifier{"serialized_app_" + uuid.NewString()[:8]}.Sanitize()
	exec("CREATE ROLE " + appRole)
	defer func() {
		if _, cleanupErr := pool.Exec(context.Background(), "DROP OWNED BY "+appRole); cleanupErr != nil {
			t.Errorf("drop test role grants: %v", cleanupErr)
		}
		if _, cleanupErr := pool.Exec(context.Background(), "DROP ROLE "+appRole); cleanupErr != nil {
			t.Errorf("drop test role: %v", cleanupErr)
		}
	}()
	exec("GRANT USAGE ON SCHEMA " + quotedSchema + " TO " + appRole)
	exec("GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA " + quotedSchema + " TO " + appRole)
	exec("GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA " + quotedSchema + " TO " + appRole)
	config.AfterConnect = func(ctx context.Context, conn *pgx.Conn) error {
		_, err := conn.Exec(ctx, "SET ROLE "+appRole)
		return err
	}
	appPool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	defer appPool.Close()
	service := operationsapp.NewService(NewService(appPool))
	claims := &authdto.Claims{MerchantID: merchant, IdentityID: identity, MembershipID: member}
	request := dto.SerializedReceiptRequest{VariantID: variant, DestinationLocationID: location, UnitCost: "3.00", EventKey: "serialized:" + uuid.NewString(), TrackSerials: true,
		Units: []dto.SerializedStockUnit{{AssetTag: "A-1", SerialNumber: "S-1"}, {AssetTag: "A-2", SerialNumber: "S-2"}}}
	first, err := service.ReceiveSerializedStock(ctx, claims, request)
	if err != nil {
		t.Fatal(err)
	}
	if len(first.AssetIDs) != 2 || len(first.MovementIDs) != 2 {
		t.Fatalf("incomplete receipt: %+v", first)
	}
	replay, err := service.ReceiveSerializedStock(ctx, claims, request)
	if err != nil || replay.AssetIDs[0] != first.AssetIDs[0] {
		t.Fatalf("replay: %+v %v", replay, err)
	}
	check := func(expected int) {
		t.Helper()
		var movements, assets, serials, layers, links, barcodes int
		if err := pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM inventory_movements WHERE merchant_id=$1::uuid),(SELECT count(*) FROM inventory_assets WHERE merchant_id=$1::uuid),(SELECT count(*) FROM inventory_serials WHERE merchant_id=$1::uuid),(SELECT count(*) FROM inventory_cost_layers WHERE merchant_id=$1::uuid),(SELECT count(*) FROM inventory_movement_assets WHERE merchant_id=$1::uuid),(SELECT count(*) FROM barcode_registry WHERE merchant_id=$1::uuid)`, merchant).Scan(&movements, &assets, &serials, &layers, &links, &barcodes); err != nil {
			t.Fatal(err)
		}
		if movements != expected || assets != expected || serials != expected || layers != expected || links != expected || barcodes != expected {
			t.Fatalf("inconsistent stock: %d %d %d %d %d %d", movements, assets, serials, layers, links, barcodes)
		}
	}
	check(2)
	conflict := request
	conflict.UnitCost = "4.00"
	if _, err = service.ReceiveSerializedStock(ctx, claims, conflict); err == nil {
		t.Fatal("idempotency conflict accepted")
	}
	duplicate := request
	duplicate.EventKey = uuid.NewString()
	duplicate.Units = []dto.SerializedStockUnit{{AssetTag: "NEW", SerialNumber: "NEW"}, {AssetTag: "A-1", SerialNumber: "S-1"}}
	if _, err = service.ReceiveSerializedStock(ctx, claims, duplicate); err == nil {
		t.Fatal("duplicate serial accepted")
	}
	check(2)
	exec(`UPDATE roles SET code='staff' WHERE id=$1`, role)
	if _, err = service.ReceiveSerializedStock(ctx, claims, request); err == nil {
		t.Fatal("staff replayed an owner receipt")
	}
	check(2)
	// Identity validation still rejects cross-variant links after the trigger fix.
	otherVariant := uuid.NewString()
	exec(`INSERT INTO product_variants(id,merchant_id,product_id,sku,name,base_unit_id) VALUES($1,$2,$3,'OTHER','Other',$4)`, otherVariant, merchant, product, unit)
	exec(`INSERT INTO variant_inventory_policies(merchant_id,variant_id,track_unique_assets) VALUES($1,$2,true)`, merchant, otherVariant)
	if _, err = pool.Exec(ctx, `INSERT INTO inventory_assets(merchant_id,variant_id,location_id,serial_id,asset_tag) SELECT $1,$2,$3,id,'INVALID' FROM inventory_serials WHERE merchant_id=$1 AND serial_number='S-1'`, merchant, otherVariant, location); err == nil || !strings.Contains(err.Error(), "variant must match") {
		t.Fatalf("cross-variant serial link: %v", err)
	}
	if _, err = pool.Exec(ctx, `UPDATE inventory_serials SET status='DAMAGED' WHERE merchant_id=$1`, merchant); err == nil || !strings.Contains(err.Error(), "cannot be manually moved") {
		t.Fatalf("serial identity guard: %v", err)
	}
	exec(`UPDATE inventory_assets SET metadata='{"note":"kept"}'::jsonb WHERE merchant_id=$1`, merchant)
	exec(`UPDATE roles SET code='merchant' WHERE id=$1`, role)
	priceList, paymentType := uuid.NewString(), uuid.NewString()
	exec(`INSERT INTO price_lists(id,merchant_id,code,currency_code,is_default) VALUES($1,$2,'RETAIL','USD',true)`, priceList, merchant)
	exec(`INSERT INTO product_prices(merchant_id,price_list_id,variant_id,amount) VALUES($1,$2,$3,10)`, merchant, priceList, variant)
	exec(`INSERT INTO payment_types(id,merchant_id,category_code,name) VALUES($1,$2,'CASH','Serialized cash')`, paymentType, merchant)
	pos := pospostgres.NewService(appPool)
	_, err = pos.CreateSale(ctx, claims, posdto.CreateSaleRequest{ShopID: shop, PaymentTypeID: paymentType, PaymentMethod: "Serialized cash", IdempotencyKey: uuid.NewString(), Lines: []posdto.SaleLineRequest{{VariantID: variant, Quantity: "1"}}})
	if err == nil || !strings.Contains(err.Error(), "specific stock item") {
		t.Fatalf("missing asset should produce actionable validation: %v", err)
	}
	sale, err := pos.CreateSale(ctx, claims, posdto.CreateSaleRequest{ShopID: shop, PaymentTypeID: paymentType, PaymentMethod: "Serialized cash", IdempotencyKey: uuid.NewString(), Lines: []posdto.SaleLineRequest{{VariantID: variant, AssetID: first.AssetIDs[0], Quantity: "1"}}})
	if err != nil {
		t.Fatal(err)
	}
	var assetStatus, serialStatus string
	var serialLinks int
	if err = pool.QueryRow(ctx, `SELECT a.status,s.status,(SELECT count(*) FROM inventory_movement_serials trace JOIN inventory_movements movement ON movement.merchant_id=trace.merchant_id AND movement.id=trace.movement_id WHERE movement.merchant_id=$1::uuid AND movement.movement_type='SALE') FROM inventory_assets a JOIN inventory_serials s ON s.merchant_id=a.merchant_id AND s.id=a.serial_id WHERE a.merchant_id=$1::uuid AND a.id=$2::uuid`, merchant, first.AssetIDs[0]).Scan(&assetStatus, &serialStatus, &serialLinks); err != nil {
		t.Fatal(err)
	}
	if assetStatus != "SOLD" || serialStatus != "SOLD" || serialLinks != 1 {
		t.Fatalf("sale trace incomplete: %s %s links=%d", assetStatus, serialStatus, serialLinks)
	}
	detail, err := NewService(appPool).GetTransactionHistoryDetail(ctx, claims, sale.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(detail.Lines) != 1 || detail.Lines[0].AssetID != first.AssetIDs[0] || detail.TotalCost != "3.00" {
		t.Fatalf("serialized invoice/cost: %+v", detail)
	}
	repairRepo := servicespostgres.NewRepository(appPool)
	customerName := "Serialized repair"
	repair, err := repairRepo.CreateRepairTicket(ctx, claims, servicesdto.CreateRepairTicketRequest{
		IdempotencyKey: uuid.NewString(), OrderNumber: "REP-" + uuid.NewString()[:8], ShopID: shop,
		CustomerName: &customerName, Device: servicesdto.RepairDeviceRequest{DeviceType: "PHONE"},
		IssueDescription: "Replacement", AdditionalFee: "5.00", PaymentStatus: "UNPAID",
		Parts: []servicesdto.RepairTicketPartRequest{{VariantID: variant, AssetID: &first.AssetIDs[1], Quantity: "1"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(repair.Parts) != 1 || repair.Parts[0].AssetID == nil || *repair.Parts[0].AssetID != first.AssetIDs[1] {
		t.Fatalf("repair lost asset: %+v", repair.Parts)
	}
	if err = pool.QueryRow(ctx, `SELECT a.status,s.status FROM inventory_assets a JOIN inventory_serials s ON s.merchant_id=a.merchant_id AND s.id=a.serial_id WHERE a.merchant_id=$1::uuid AND a.id=$2::uuid`, merchant, first.AssetIDs[1]).Scan(&assetStatus, &serialStatus); err != nil {
		t.Fatal(err)
	}
	if assetStatus != "SOLD" || serialStatus != "SOLD" {
		t.Fatalf("repair identity not consumed: %s %s", assetStatus, serialStatus)
	}

	// Turning on serial tracking must not strand previously received assets.
	assetOnlyVariant := uuid.NewString()
	exec(`INSERT INTO product_variants(id,merchant_id,product_id,sku,name,base_unit_id,is_stock_tracked) VALUES($1,$2,$3,'ASSET-ONLY','Asset only',$4,true)`, assetOnlyVariant, merchant, product, unit)
	assetOnly := dto.SerializedReceiptRequest{VariantID: assetOnlyVariant, DestinationLocationID: location, UnitCost: "3.00", EventKey: uuid.NewString(), Units: []dto.SerializedStockUnit{{AssetTag: "ASSET-ONLY"}}}
	if _, err = service.ReceiveSerializedStock(ctx, claims, assetOnly); err != nil {
		t.Fatalf("asset-only receipt: %v", err)
	}
	assetOnly.EventKey = uuid.NewString()
	assetOnly.TrackSerials = true
	assetOnly.Units = []dto.SerializedStockUnit{{AssetTag: "SERIAL-NEW", SerialNumber: "SERIAL-NEW"}}
	if _, err = service.ReceiveSerializedStock(ctx, claims, assetOnly); err == nil || !strings.Contains(err.Error(), "Existing active stock has no serial numbers") {
		t.Fatalf("serial transition: %v", err)
	}
	var trackSerials bool
	if err = pool.QueryRow(ctx, `SELECT track_serials FROM variant_inventory_policies WHERE merchant_id=$1 AND variant_id=$2`, merchant, assetOnlyVariant).Scan(&trackSerials); err != nil || trackSerials {
		t.Fatalf("serial policy changed after rejected receipt: %v %v", trackSerials, err)
	}

}
