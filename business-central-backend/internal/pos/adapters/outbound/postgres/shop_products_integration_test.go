package postgres_test

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	aipostgres "business-central-backend/internal/ai/adapters/outbound/postgres"
	aidomain "business-central-backend/internal/ai/domain"
	"business-central-backend/internal/app"
	authdto "business-central-backend/internal/auth/application/dto"
	catalogpostgres "business-central-backend/internal/catalog/adapters/outbound/postgres"
	catalogdto "business-central-backend/internal/catalog/application/dto"
	"business-central-backend/internal/database"
	operationspostgres "business-central-backend/internal/operations/adapters/outbound/postgres"
	operationsdto "business-central-backend/internal/operations/application/dto"
	pospostgres "business-central-backend/internal/pos/adapters/outbound/postgres"
	posdto "business-central-backend/internal/pos/application/dto"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Two shops of one merchant: the phone shop shares the merchant's products, the
// cafe keeps its own. Neither may see, scan, sell or stock the other's goods.
func TestConfiguredDatabaseShopKeepsItsOwnProducts(t *testing.T) {
	if os.Getenv("RUN_DB_TESTS") != "1" {
		t.Skip("set RUN_DB_TESTS=1 with an isolated test database")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()
	pool, err := pgxpool.New(ctx, os.Getenv("DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	merchant, owner, staff, ownerMember, staffMember := uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
	exec(`INSERT INTO user_identities(id,email,password_hash) VALUES($1::uuid,'o-'||$1::text||'@example.test','unused'),($2::uuid,'s-'||$2::text||'@example.test','unused')`, owner, staff)
	exec(`INSERT INTO merchants(id,name,slug,default_currency_code,pos_complexity_level) VALUES($1,'Shop lists',$2,'USD','NANO')`, merchant, "shop-lists-"+merchant)
	t.Cleanup(func() {
		clean, stop := context.WithTimeout(context.Background(), 15*time.Second)
		defer stop()
		_, _ = pool.Exec(clean, `DELETE FROM merchants WHERE id=$1::uuid`, merchant)
		_, _ = pool.Exec(clean, `DELETE FROM user_identities WHERE id IN ($1::uuid,$2::uuid)`, owner, staff)
	})
	pos, catalog, operations := pospostgres.NewRepository(pool), catalogpostgres.NewRepository(pool), operationspostgres.NewService(pool)
	admin := &authdto.Claims{IdentityID: owner, MerchantID: merchant, PlatformAdmin: true}
	off, on := false, true
	phone, err := pos.CreateShop(ctx, admin, posdto.ShopRequest{Name: "Phone shop", Code: "PHONE"})
	if err != nil || !phone.ShareMerchantProducts {
		t.Fatalf("a new shop must share products by default: %+v %v", phone, err)
	}
	cafe, err := pos.CreateShop(ctx, admin, posdto.ShopRequest{Name: "Cafe", Code: "CAFE", ShareMerchantProducts: &off})
	if err != nil || cafe.ShareMerchantProducts {
		t.Fatalf("the cafe must keep its own products: %+v %v", cafe, err)
	}
	exec(`INSERT INTO user_memberships(id,merchant_id,identity_id,display_name,shop_id) VALUES($1,$3,$4,'Owner',NULL),($2,$3,$5,'Cafe staff',$6)`, ownerMember, staffMember, merchant, owner, staff, cafe.ID)
	exec(`WITH r AS (INSERT INTO roles(merchant_id,code,name) VALUES($1,'merchant','Merchant') RETURNING id) INSERT INTO membership_roles(merchant_id,membership_id,role_id) SELECT $1,m,r.id FROM r,unnest(ARRAY[$2::uuid,$3::uuid]) m`, merchant, ownerMember, staffMember)
	ownerClaims := &authdto.Claims{IdentityID: owner, MerchantID: merchant, MembershipID: ownerMember}
	staffClaims := &authdto.Claims{IdentityID: staff, MerchantID: merchant, MembershipID: staffMember}

	code, price, cost := "8850001", "10.00", "4.00"
	create := func(name, shop string) catalogdto.Product {
		t.Helper()
		product, err := catalog.CreateProduct(ctx, ownerClaims, catalogdto.ProductRequest{Name: name, Barcode: &code, SellPrice: &price, OriginalPrice: &cost, ShopID: shop})
		if err != nil {
			t.Fatalf("create %s: %v", name, err)
		}
		return product
	}
	// The same barcode may exist once in every product list.
	cable, coffee := create("Cable", phone.ID), create("Coffee", cafe.ID)
	if cable.OwnerShopID != nil || coffee.OwnerShopID == nil || *coffee.OwnerShopID != cafe.ID {
		t.Fatalf("wrong product lists: %v %v", cable.OwnerShopID, coffee.OwnerShopID)
	}
	if _, err = catalog.CreateProduct(ctx, ownerClaims, catalogdto.ProductRequest{Name: "Second cable", Barcode: &code, ShopID: phone.ID}); err == nil {
		t.Fatal("a barcode was accepted twice in one product list")
	}
	if _, err = catalog.CreateProduct(ctx, ownerClaims, catalogdto.ProductRequest{Name: "Nowhere", ShopID: uuid.NewString()}); err == nil {
		t.Fatal("a product was created for an unknown shop")
	}

	variants, locations := map[string]string{}, map[string]string{}
	for _, shop := range []struct{ id, product, productID string }{{phone.ID, "Cable", cable.ID}, {cafe.ID, "Coffee", coffee.ID}} {
		products, err := catalog.ListProducts(ctx, ownerClaims, shop.id)
		if err != nil || len(products) != 1 || products[0].Name != shop.product {
			t.Fatalf("%s product list: %+v %v", shop.product, products, err)
		}
		items, err := pos.ListCatalog(ctx, ownerClaims, shop.id)
		if err != nil || len(items) != 1 || items[0].ProductID != shop.productID {
			t.Fatalf("%s POS catalog: %+v %v", shop.product, items, err)
		}
		found, err := pos.LookupBarcode(ctx, ownerClaims, code, shop.id)
		if err != nil || len(found) != 1 || found[0].ProductID != shop.productID {
			t.Fatalf("%s barcode: %+v %v", shop.product, found, err)
		}
		storage, err := operations.ListStorage(ctx, ownerClaims, shop.id)
		if err != nil || len(storage) != 1 || storage[0].ProductName != shop.product {
			t.Fatalf("%s storage: %+v %v", shop.product, storage, err)
		}
		var list string
		if err = pool.QueryRow(ctx, `SELECT id::text FROM price_lists WHERE merchant_id=$1::uuid AND is_default`, merchant).Scan(&list); err != nil {
			t.Fatal(err)
		}
		prices, err := operations.ListPrices(ctx, ownerClaims, list, shop.id)
		if err != nil || len(prices) != 1 || prices[0].VariantID != items[0].ID {
			t.Fatalf("%s prices: %+v %v", shop.product, prices, err)
		}
		query, args, err := aipostgres.CompileReadQuery(aidomain.ReadQuery{Dataset: "products", Columns: []string{"name"}, Limit: 10}, merchant, shop.id, false)
		if err != nil {
			t.Fatal(err)
		}
		rows, err := pool.Query(ctx, query, args...)
		if err != nil {
			t.Fatal(err)
		}
		names, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (string, error) {
			values, err := row.Values()
			raw, _ := json.Marshal(values)
			return string(raw), err
		})
		if err != nil || len(names) != 1 || !strings.Contains(names[0], shop.product) {
			t.Fatalf("%s assistant products: %v %v", shop.product, names, err)
		}
		variants[shop.product] = items[0].ID
		var location string
		if err = pool.QueryRow(ctx, `SELECT id::text FROM locations WHERE merchant_id=$1::uuid AND shop_id=$2::uuid`, merchant, shop.id).Scan(&location); err != nil {
			t.Fatal(err)
		}
		locations[shop.product] = location
	}
	// Staff of the cafe stay in the cafe's list even when they ask for another shop.
	if products, err := catalog.ListProducts(ctx, staffClaims, phone.ID); err != nil || len(products) != 1 || products[0].Name != "Coffee" {
		t.Fatalf("staff product list: %+v %v", products, err)
	}
	if err = catalog.AuthorizeCatalogRecord(ctx, staffClaims, "product", cable.ID); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("staff reached a product of another list: %v", err)
	}
	if err = catalog.AuthorizeCatalogRecord(ctx, staffClaims, "variant", variants["Coffee"]); err != nil {
		t.Fatal(err)
	}

	stock := func(product, at string) error {
		_, err := operations.StockIn(ctx, ownerClaims, operationsdto.StockInRequest{VariantID: variants[product], DestinationLocationID: locations[at], Quantity: "3", UnitCost: "4.00", EventKey: uuid.NewString()})
		return err
	}
	if err = stock("Cable", "Coffee"); err == nil || !strings.Contains(err.Error(), "product list of this shop") {
		t.Fatalf("the cafe received a cable: %v", err)
	}
	for _, product := range []string{"Cable", "Coffee"} {
		if err = stock(product, product); err != nil {
			t.Fatal(err)
		}
	}
	quote := func(product, shop string) error {
		_, err := pos.QuoteSale(ctx, ownerClaims, posdto.CreateSaleRequest{ShopID: shop, Lines: []posdto.SaleLineRequest{{VariantID: variants[product], Quantity: "1"}}})
		return err
	}
	sell := func(product, shop string) error {
		_, err := pos.CreateSale(app.WithIdempotencyKey(ctx, uuid.NewString()), ownerClaims, posdto.CreateSaleRequest{ShopID: shop, PaymentMethod: "CASH", IdempotencyKey: uuid.NewString(), Lines: []posdto.SaleLineRequest{{VariantID: variants[product], Quantity: "1"}}})
		return err
	}
	if quote("Cable", cafe.ID) == nil || quote("Coffee", phone.ID) == nil || sell("Cable", cafe.ID) == nil || sell("Coffee", phone.ID) == nil {
		t.Fatal("a shop sold a product of another list")
	}
	if err = quote("Coffee", cafe.ID); err != nil {
		t.Fatal(err)
	}
	if err = sell("Coffee", cafe.ID); err != nil {
		t.Fatal(err)
	}

	// Repairs and services of a shop only take products from its own list.
	ticket := uuid.NewString()
	exec(`INSERT INTO service_orders(id,merchant_id,shop_id,order_number) VALUES($1,$2,$3,'T-1')`, ticket, merchant, cafe.ID)
	exec(`INSERT INTO service_order_items(merchant_id,service_order_id,variant_id,description,quantity,unit_price) VALUES($1,$2,$3,'Coffee',1,10)`, merchant, ticket, variants["Coffee"])
	if _, err = pool.Exec(ctx, `INSERT INTO service_order_items(merchant_id,service_order_id,variant_id,description,quantity,unit_price) VALUES($1,$2,$3,'Cable',1,10)`, merchant, ticket, variants["Cable"]); err == nil {
		t.Fatal("a service ticket took a product of another list")
	}

	// Private product changes only reach devices of their own shop.
	var scoped, merchantWide int
	if err = pool.QueryRow(ctx, `SELECT count(*) FILTER (WHERE shop_id=$2::uuid),count(*) FILTER (WHERE shop_id IS NULL) FROM sync_changes WHERE merchant_id=$1::uuid AND entity_type IN ('CATALOG_PRODUCT','CATALOG_VARIANT')`, merchant, cafe.ID).Scan(&scoped, &merchantWide); err != nil || scoped != 2 || merchantWide != 2 {
		t.Fatalf("sync scope: %d own, %d merchant-wide, %v", scoped, merchantWide, err)
	}

	flip := func(claims *authdto.Claims, shop posdto.Shop, value *bool) error {
		_, err := pos.UpdateShop(ctx, claims, shop.ID, posdto.ShopRequest{Name: shop.Name, Code: shop.Code, ShareMerchantProducts: value})
		return database.APIError(err)
	}
	if err = flip(ownerClaims, cafe, &on); err == nil || !strings.Contains(err.Error(), "platform administrator") {
		t.Fatalf("a merchant changed the switch: %v", err)
	}
	for _, change := range []struct {
		shop  posdto.Shop
		value *bool
	}{{cafe, &on}, {phone, &off}} {
		if err = flip(admin, change.shop, change.value); err == nil || !strings.Contains(err.Error(), "still has stock") {
			t.Fatalf("%s hid goods on the shelf: %v", change.shop.Name, err)
		}
	}
	if err = flip(admin, phone, nil); err != nil {
		t.Fatalf("other shop settings must still save: %v", err)
	}
	exec(`INSERT INTO inventory_movements(merchant_id,variant_id,movement_type,source_location_id,quantity,event_key) VALUES($1,$2,'ADJUSTMENT',$3,2,$4)`, merchant, variants["Coffee"], locations["Coffee"], uuid.NewString())
	if err = flip(admin, cafe, &on); err != nil {
		t.Fatalf("an empty shop could not change: %v", err)
	}
	if products, err := catalog.ListProducts(ctx, ownerClaims, cafe.ID); err != nil || len(products) != 1 || products[0].Name != "Cable" {
		t.Fatalf("after sharing: %+v %v", products, err)
	}
}
