package http

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"business-central-backend/internal/auth"
	"business-central-backend/internal/database"
	synchronizationpostgres "business-central-backend/internal/synchronization/adapters/outbound/postgres"
	synchronizationapp "business-central-backend/internal/synchronization/application"
	"github.com/gofiber/fiber/v3"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

type object = map[string]any

// ruleShop is a merchant with two shops, an owner, a manager and a staff member
// who works in the first shop only.
type ruleShop struct {
	t                             *testing.T
	ctx                           context.Context
	app                           *fiber.App
	pool                          *pgxpool.Pool
	merchant                      string
	admin, owner, manager, staff  string
	staffMember                   string
	shop, other, location, remote string
	cash, unit, priceList         string
}

func newRuleShop(t *testing.T, mode string) *ruleShop {
	t.Helper()
	if os.Getenv("RUN_API_DB_TESTS") != "1" {
		t.Skip("set RUN_API_DB_TESTS=1 to run the API/database integration test")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	t.Cleanup(cancel)
	pool, err := database.Open(ctx, os.Getenv("DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if err := database.Migrate(ctx, pool); err != nil {
		t.Fatal(err)
	}
	service := auth.NewService(pool, []byte("business-rules-test-secret-1234567890"), 15*time.Minute, time.Hour, 10)
	dependencies := testDependencies(service, pool)
	dependencies.Synchronization = synchronizationapp.NewService(synchronizationpostgres.NewRepository(pool))
	s := &ruleShop{t: t, ctx: ctx, pool: pool, app: New(pool, dependencies).App()}
	id := uuid.NewString()[:8]
	const password = "Business-rules-password-123"
	admin := "rules-admin-" + id + "@example.test"
	if err := service.BootstrapPlatformAdmin(ctx, admin, password); err != nil {
		t.Fatal(err)
	}
	login := func(email string) string {
		return s.ok("POST", "/auth/login", object{"email": email, "password": password}, "")["access_token"].(string)
	}
	ownerEmail := "rules-owner-" + id + "@example.test"
	s.admin = login(admin)
	account := s.ok("POST", "/admin/merchant-users", object{
		"merchant_name": "Rules " + id, "merchant_slug": "rules-" + id, "default_currency_code": "USD", "merchant_country_code": "US",
		"pos_complexity_level": mode, "email": ownerEmail, "password": password, "display_name": "Owner",
	}, s.admin)
	s.merchant = account["merchant"].(object)["id"].(string)
	t.Cleanup(func() {
		tx, err := pool.Begin(context.Background())
		if err != nil {
			return
		}
		defer tx.Rollback(context.Background())
		_, _ = tx.Exec(context.Background(), `SET LOCAL row_security = off`)
		_, _ = tx.Exec(context.Background(), `DELETE FROM user_identities WHERE email LIKE 'rules-%'||$1||'@example.test'`, id)
		_ = tx.Commit(context.Background())
	})
	s.owner = login(ownerEmail)
	s.shop = s.ok("POST", "/shops", object{"name": "First", "code": "A" + id, "timezone": "UTC"}, s.owner)["id"].(string)
	s.other = s.ok("POST", "/shops", object{"name": "Second", "code": "B" + id, "timezone": "UTC"}, s.owner)["id"].(string)
	for _, role := range []string{"manager", "staff"} {
		email := "rules-" + role + "-" + id + "@example.test"
		body := object{"email": email, "password": password, "display_name": role, "role_code": role}
		if role == "staff" {
			body["shop_id"] = s.shop
		}
		user := s.ok("POST", "/users", body, s.owner)
		if role == "staff" {
			s.staff, s.staffMember = login(email), user["membership_id"].(string)
		} else {
			s.manager = login(email)
		}
	}
	for _, item := range s.list("/inventory/locations") {
		if item["shop_id"] == s.shop {
			s.location = item["id"].(string)
		}
		if item["shop_id"] == s.other {
			s.remote = item["id"].(string)
		}
	}
	s.cash = s.list("/payment-types")[0]["id"].(string)
	if units := s.list("/units"); len(units) > 0 {
		s.unit = units[0]["id"].(string)
	} else {
		s.unit = s.ok("POST", "/units", object{"code": "EA", "name": "Each", "symbol": "ea"}, s.owner)["id"].(string)
	}
	if lists := s.list("/pricing/price-lists"); len(lists) > 0 {
		s.priceList = lists[0]["id"].(string)
	} else {
		s.priceList = s.ok("POST", "/pricing/price-lists", object{"name": "Default", "code": "DEF", "currency_code": "USD", "is_default": true}, s.owner)["id"].(string)
	}
	return s
}

func (s *ruleShop) call(method, path string, body any, token string) (int, any) {
	s.t.Helper()
	response := requestJSON(s.t, s.app, method, "/api/v1"+path, body, token)
	defer response.Body.Close()
	raw, err := io.ReadAll(response.Body)
	if err != nil {
		s.t.Fatal(err)
	}
	var decoded object
	_ = json.Unmarshal(raw, &decoded)
	if response.StatusCode < 300 && decoded["data"] != nil {
		return response.StatusCode, decoded["data"]
	}
	return response.StatusCode, decoded
}

func (s *ruleShop) ok(method, path string, body any, token string) object {
	s.t.Helper()
	status, data := s.call(method, path, body, token)
	if status >= 300 {
		s.t.Fatalf("%s %s: %d %v", method, path, status, data)
	}
	result, _ := data.(object)
	return result
}

// refuse expects an error; code may be empty when only the status matters.
func (s *ruleShop) refuse(method, path string, body any, token string, want int, code string) {
	s.t.Helper()
	status, data := s.call(method, path, body, token)
	if status != want || !strings.Contains(fmt.Sprint(data), code) {
		s.t.Errorf("%s %s: %d %v, want %d %s", method, path, status, data, want, code)
	}
}

func (s *ruleShop) list(path string) []object {
	s.t.Helper()
	status, data := s.call("GET", path, nil, s.owner)
	items, ok := data.([]any)
	if status != http.StatusOK || !ok {
		s.t.Fatalf("GET %s: %d %v", path, status, data)
	}
	result := make([]object, len(items))
	for index := range items {
		result[index] = items[index].(object)
	}
	return result
}

func (s *ruleShop) value(query string, args ...any) string {
	s.t.Helper()
	tx, err := s.pool.Begin(s.ctx)
	if err != nil {
		s.t.Fatal(err)
	}
	defer tx.Rollback(s.ctx)
	if _, err = tx.Exec(s.ctx, `SELECT set_config('app.merchant_id',$1,true)`, s.merchant); err != nil {
		s.t.Fatal(err)
	}
	var result *string
	if err := tx.QueryRow(s.ctx, "SELECT ("+query+")::text", args...).Scan(&result); err != nil {
		s.t.Fatalf("%s: %v", query, err)
	}
	if result == nil {
		return ""
	}
	return *result
}

func (s *ruleShop) want(name, got, want string) {
	s.t.Helper()
	if got != want {
		s.t.Errorf("%s = %q, want %q", name, got, want)
	}
}

// product creates a stocked product; an empty price leaves it without a price.
func (s *ruleShop) product(name, price string) (string, string) {
	s.t.Helper()
	product := s.ok("POST", "/catalog/products", object{"name": name}, s.owner)["id"].(string)
	variant := ""
	if status, data := s.call("GET", "/catalog/products/"+product+"/variants", nil, s.owner); status == http.StatusOK {
		if items, _ := data.([]any); len(items) > 0 {
			variant = items[0].(object)["id"].(string)
		}
	}
	if variant == "" {
		variant = s.ok("POST", "/catalog/products/"+product+"/variants", object{"name": "Standard", "sku": uuid.NewString()[:8], "base_unit_id": s.unit}, s.owner)["id"].(string)
	}
	if price != "" {
		s.ok("POST", "/pricing/prices", object{"price_list_id": s.priceList, "variant_id": variant, "amount": price}, s.owner)
	}
	for _, location := range []string{s.location, s.remote} {
		s.ok("POST", "/inventory/stock-in", object{"variant_id": variant, "destination_location_id": location, "quantity": "50", "unit_cost": "4", "receipt_number": uuid.NewString()[:8], "event_key": uuid.NewString()}, s.owner)
	}
	return product, variant
}

func (s *ruleShop) sale(variant string, change object) object {
	body := object{"shop_id": s.shop, "location_id": s.location, "payment_type_id": s.cash, "payment_method": "CASH",
		"idempotency_key": uuid.NewString(), "lines": []object{{"variant_id": variant, "quantity": "1"}}}
	for key, value := range change {
		if value == nil {
			delete(body, key)
		} else {
			body[key] = value
		}
	}
	return body
}

func (s *ruleShop) payment(order string) string {
	return s.value(`SELECT id FROM payments WHERE order_id=$1::uuid ORDER BY created_at LIMIT 1`, order)
}

func TestConfiguredSaleRules(t *testing.T) {
	s := newRuleShop(t, "COMPLEX")
	product, variant := s.product("Tea", "10")
	_, unpriced := s.product("No price", "")
	_, free := s.product("Gift", "0")

	// A retry returns the first result, whatever the server filled in itself.
	for name, change := range map[string]object{
		"plain": {}, "without shop": {"shop_id": nil},
		"with customer": {"customer_name": "Ann", "customer_phone": "0911000111"},
		"phone only":    {"customer_phone": "0911000222"},
	} {
		body := s.sale(variant, change)
		first, again := s.ok("POST", "/pos/orders", body, s.owner), s.ok("POST", "/pos/orders", body, s.owner)
		s.want(name+" retry", fmt.Sprint(again["id"]), fmt.Sprint(first["id"]))
		body["lines"] = []object{{"variant_id": variant, "quantity": "2"}}
		s.refuse("POST", "/pos/orders", body, s.owner, 409, "IDEMPOTENCY_CONFLICT")
	}
	s.want("customer found by phone", s.value(`SELECT count(*) FROM customers WHERE merchant_id=$1::uuid AND phone='0911000222'`, s.merchant), "1")

	// The name typed on a sale stays on that sale.
	renamed := s.ok("POST", "/pos/orders", s.sale(variant, object{"customer_name": "Bob", "customer_phone": "0911000111"}), s.owner)
	s.want("name on the sale", s.value(`SELECT billing_address->>'name' FROM orders WHERE id=$1::uuid`, renamed["id"]), "Bob")

	// No price is not the same as a price of zero.
	s.refuse("POST", "/pos/orders", s.sale(unpriced, nil), s.owner, 400, "no selling price")
	s.refuse("POST", "/pos/quote", s.sale(unpriced, nil), s.owner, 400, "no selling price")
	s.ok("POST", "/pos/orders", s.sale(variant, object{"lines": []object{{"variant_id": variant, "quantity": "1"}, {"variant_id": free, "quantity": "1"}}}), s.owner)

	// A quote uses the tax of the shop the location belongs to.
	withShop := s.ok("POST", "/pos/quote", s.sale(variant, nil), s.owner)
	withoutShop := s.ok("POST", "/pos/quote", s.sale(variant, object{"shop_id": nil}), s.owner)
	s.want("quote total", fmt.Sprint(withoutShop["grand_total"]), fmt.Sprint(withShop["grand_total"]))

	// Correcting an old sale keeps its date and its promotion.
	promotion := s.ok("POST", "/promotions", object{"name": "Ten", "promotion_type": "PERCENTAGE", "value": "10"}, s.owner)["id"].(string)
	body := s.sale(variant, object{"promotion_id": promotion, "lines": []object{{"variant_id": variant, "quantity": "2"}}})
	order := s.ok("POST", "/pos/orders", body, s.owner)["id"].(string)
	if _, err := s.pool.Exec(s.ctx, `UPDATE orders SET created_at=created_at-interval '3 days',placed_at=placed_at-interval '3 days' WHERE id=$1`, order); err != nil {
		t.Fatal(err)
	}
	day := s.value(`SELECT created_at::date FROM orders WHERE id=$1::uuid`, order)
	s.ok("PATCH", "/catalog/products/"+product, object{"name": "Tea", "is_active": false}, s.owner)
	corrected := s.ok("PATCH", "/pos/orders/"+order, object{
		"idempotency_key": uuid.NewString(), "expected_updated_at": s.value(`SELECT to_json(updated_at)#>>'{}' FROM orders WHERE id=$1::uuid`, order),
		"shop_id": s.shop, "payment_method": "Cash", "note": "corrected", "delivery_fee": "0",
		"lines": []object{{"variant_id": variant, "quantity": "1", "unit_price": "10", "discount": "1", "tax": "0", "discount_amount": "1", "tax_amount": "0"}},
	}, s.owner)
	newest := fmt.Sprint(corrected["id"])
	s.want("date after correction", s.value(`SELECT created_at::date FROM orders WHERE id=$1::uuid`, newest), day)
	s.want("promotion after correction", s.value(`SELECT count(*) FROM order_promotions WHERE order_id=$1::uuid`, newest), "1")
	s.want("promotion use count", s.value(`SELECT redemption_count FROM promotions WHERE id=$1::uuid`, promotion), "1")

	// The till refuses a removed product, a sale made offline before still counts.
	s.refuse("POST", "/pos/orders", s.sale(variant, nil), s.owner, 400, "")
	session := s.ok("POST", "/sync/handshake", object{"device_identifier": uuid.NewString(), "device_name": "Till", "client_session_key": uuid.NewString()}, s.owner)["session"].(object)["id"]
	key := uuid.NewString()
	request := object{"shop_id": s.shop, "lines": []object{{"variant_id": variant, "quantity": "1"}}, "customer_name": nil, "delivery_fee": "0",
		"delivery_payment_status": "UN_PAID", "manual_promotion": "0", "payment_method": "Cash", "payment_type_id": s.cash, "idempotency_key": key}
	operation := object{"operation_id": key, "entity_type": "POS_CHECKOUT", "entity_id": key, "operation_type": "CREATE", "shop_id": s.shop,
		"client_created_at": time.Now().Add(-time.Hour).UTC().Format(time.RFC3339),
		"payload": object{"shop_id": s.shop, "request": request,
			"snapshot": object{"currency_code": "USD", "subtotal": "10.00", "discount_total": "0.00", "tax_total": "0.00", "grand_total": "10.00"},
			"line_snapshots": []object{{"variant_id": variant, "product_id": product, "product_name": "Tea", "variant_name": "Standard", "sku": "x", "unit_id": s.unit,
				"quantity": "1", "unit_price": "10.00", "line_subtotal": "10.00", "stock_tracked": true, "quantity_on_hand": "10"}},
			"inventory_snapshots": []object{{"variant_id": variant, "quantity_on_hand": "10", "provisional_quantity": "1"}}}}
	push := func(token string, operation object) string {
		result := s.ok("POST", "/sync/push", object{"session_id": session, "operations": []object{operation}}, token)
		first := result["results"].([]any)[0].(object)
		return fmt.Sprint(first["status"], " ", first["code"])
	}
	if got := push(s.owner, operation); !strings.HasPrefix(got, "ACCEPTED") && !strings.HasPrefix(got, "APPLIED") {
		t.Errorf("offline sale of a removed product: %s", got)
	}
	s.want("offline sale saved once", s.value(`SELECT count(*) FROM order_lines WHERE variant_id=$1::uuid AND order_id IN (SELECT id FROM orders WHERE created_at<now()-interval '30 minutes' AND created_at>now()-interval '90 minutes')`, variant), "1")

	// A refunded sale owes nothing, and top products show it.
	s.ok("PATCH", "/catalog/products/"+product, object{"name": "Tea", "is_active": true}, s.owner)
	refunded := s.ok("POST", "/pos/orders", s.sale(variant, nil), s.owner)["id"].(string)
	refund := object{"payment_id": s.payment(refunded), "amount": "10", "reason": "returned", "return_to_stock": true, "idempotency_key": uuid.NewString()}
	first, again := s.ok("POST", "/pos/orders/"+refunded+"/refunds", refund, s.owner), s.ok("POST", "/pos/orders/"+refunded+"/refunds", refund, s.owner)
	s.want("refund retry", fmt.Sprint(again["id"]), fmt.Sprint(first["id"]))
	for _, entry := range s.list("/transaction-history?query=" + s.value(`SELECT order_number FROM orders WHERE id=$1::uuid`, refunded)) {
		if entry["id"] == refunded && (entry["payment_status"] != "REFUNDED" || entry["outstanding_total"] != "0.00") {
			t.Errorf("refunded sale: %v %v", entry["payment_status"], entry["outstanding_total"])
		}
	}
	summary, products := s.ok("GET", "/reports/sales-summary", nil, s.owner), s.list("/reports/top-products?page_size=100")
	totals := map[string]float64{}
	for _, item := range products {
		for _, field := range []string{"net_sales", "refunds", "cost_of_goods_sold", "gross_profit"} {
			var amount float64
			_, _ = fmt.Sscan(fmt.Sprint(item[field]), &amount)
			totals[field] += amount
		}
	}
	for field, total := range totals {
		var want float64
		_, _ = fmt.Sscan(fmt.Sprint(summary[field]), &want)
		if total-want > 0.01 || want-total > 0.01 {
			t.Errorf("top products %s = %.2f, summary = %.2f", field, total, want)
		}
	}
	if totals["refunds"] != 10 {
		t.Errorf("refunds by product = %.2f", totals["refunds"])
	}
}

func TestConfiguredStaffLimits(t *testing.T) {
	s := newRuleShop(t, "COMPLEX")
	product, variant := s.product("Tea", "10")

	// Staff sell and look; managers and owners change products and prices.
	price := object{"price_list_id": s.priceList, "variant_id": variant, "amount": "0.01"}
	promotion := object{"name": "Half", "promotion_type": "PERCENTAGE", "value": "50"}
	s.refuse("POST", "/pricing/prices", price, s.staff, 403, "")
	s.refuse("POST", "/promotions", promotion, s.staff, 403, "")
	s.refuse("POST", "/catalog/products", object{"name": "Mine"}, s.staff, 403, "")
	s.refuse("PATCH", "/catalog/products/"+product, object{"name": "Mine"}, s.staff, 403, "")
	s.refuse("DELETE", "/catalog/products/"+product, nil, s.staff, 403, "")
	s.refuse("POST", "/units", object{"code": "BX", "name": "Box", "symbol": "bx"}, s.staff, 403, "")
	price["amount"] = "11"
	s.ok("POST", "/pricing/prices", price, s.manager)
	s.ok("POST", "/promotions", promotion, s.manager)
	s.ok("PATCH", "/catalog/products/"+product, object{"name": "Green tea"}, s.manager)

	// The empty product passes the permission check and stops at validation.
	session := func(token string) any {
		return s.ok("POST", "/sync/handshake", object{"device_identifier": uuid.NewString(), "device_name": "Till", "client_session_key": uuid.NewString()}, token)["session"].(object)["id"]
	}
	for token, want := range map[string]string{s.staff: "FORBIDDEN", s.manager: "INVALID_PAYLOAD"} {
		id := uuid.NewString()
		result := s.ok("POST", "/sync/push", object{"session_id": session(token), "operations": []object{{"operation_id": id, "entity_type": "CATALOG_PRODUCT", "entity_id": id,
			"operation_type": "CREATE", "base_version": 0, "payload": object{}, "client_created_at": time.Now().UTC().Format(time.RFC3339)}}}, token)
		first := result["results"].([]any)[0].(object)
		if code, _ := first["code"].(string); code != want {
			t.Errorf("offline product: %v, want code %q", first, want)
		}
	}

	// A member of the first shop cannot reach the second.
	s.ok("POST", "/pos/orders", s.sale(variant, nil), s.staff)
	// Staff receive stock into their own shop only, at the latest cost.
	received := object{"variant_id": variant, "destination_location_id": s.location, "quantity": "1", "unit_cost": "999", "event_key": uuid.NewString()}
	if movement := s.ok("POST", "/inventory/stock-in", received, s.staff); movement["unit_cost"] != nil {
		s.t.Errorf("staff saw a cost: %v", movement)
	}
	if cost := s.value(`SELECT unit_cost::numeric(12,0)::text FROM inventory_movements WHERE event_key=$1`, received["event_key"]); cost == "999" {
		s.t.Errorf("staff set the cost of their receipt: %s", cost)
	}
	received["destination_location_id"], received["event_key"] = s.remote, uuid.NewString()
	s.refuse("POST", "/inventory/stock-in", received, s.staff, 400, "assigned shop")
	// Staff read their shop's sales, never what the goods cost or earned.
	for _, path := range []string{"/reports/sales-summary", "/reports/profit-summary", "/reports/sales-by-day", "/reports/top-products", "/transaction-history"} {
		status, data := s.call("GET", path, nil, s.staff)
		text := fmt.Sprint(data)
		if status != http.StatusOK || strings.Contains(text, "profit") || strings.Contains(text, "cost") || strings.Contains(text, "margin") {
			s.t.Errorf("staff GET %s: %d %s", path, status, text)
		}
	}
	s.refuse("POST", "/pos/orders", s.sale(variant, object{"shop_id": s.other, "location_id": s.remote}), s.staff, 403, "")
	s.refuse("POST", "/pos/orders", s.sale(variant, object{"shop_id": nil, "location_id": s.remote}), s.staff, 403, "")
	delivery := s.ok("POST", "/deliveries", object{"shop_id": s.other, "name": "Rider", "contact_info": "1"}, s.owner)["id"].(string)
	own := s.ok("POST", "/deliveries", object{"shop_id": s.shop, "name": "Rider", "contact_info": "1"}, s.owner)["id"].(string)
	s.refuse("POST", "/deliveries", object{"shop_id": s.other, "name": "Mine", "contact_info": "1"}, s.staff, 403, "")
	s.refuse("DELETE", "/deliveries/"+delivery, nil, s.staff, 403, "")
	s.refuse("DELETE", "/deliveries/"+own, nil, s.staff, 403, "")
	s.refuse("GET", "/shops/"+s.other, nil, s.staff, 404, "")
	s.ok("GET", "/shops/"+s.shop, nil, s.staff)
	s.ok("DELETE", "/deliveries/"+own, nil, s.owner)

	// The shop limit of a member can be removed again, but not of staff.
	s.refuse("PATCH", "/users/"+s.staffMember, object{"shop_id": ""}, s.owner, 400, "")
	var managerRole string
	for _, role := range s.list("/roles") {
		if role["code"] == "manager" {
			managerRole = role["id"].(string)
		}
	}
	s.ok("PATCH", "/users/"+s.staffMember, object{"role_ids": []string{managerRole}, "shop_id": s.shop}, s.owner)
	s.ok("PATCH", "/users/"+s.staffMember, object{"shop_id": nil}, s.owner)
	s.want("shop limit", s.value(`SELECT shop_id FROM user_memberships WHERE merchant_id=$1::uuid AND id=$2::uuid`, s.merchant, s.staffMember), "")
}

func TestConfiguredAccountWithBusinessSettings(t *testing.T) {
	s := newRuleShop(t, "SIMPLE")
	save := func(token string, business object) int {
		body, _ := json.Marshal(object{"display_name": "Renamed", "merchant": business})
		request, _ := http.NewRequest("PATCH", "/api/v1/users/"+s.staffMember, strings.NewReader(string(body)))
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("Authorization", "Bearer "+token)
		request.Header.Set("X-Merchant-ID", s.merchant)
		response, err := s.app.Test(request, fiber.TestConfig{Timeout: 30 * time.Second})
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		return response.StatusCode
	}
	name := func() string {
		return s.value(`SELECT display_name FROM user_memberships WHERE merchant_id=$1::uuid AND id=$2::uuid`, s.merchant, s.staffMember)
	}
	mode := func() string {
		return s.value(`SELECT pos_complexity_level FROM merchants WHERE id=$1::uuid`, s.merchant)
	}
	// Either the account and the business are both saved, or neither.
	if status := save(s.admin, object{"pos_complexity_level": "UNKNOWN"}); status != 400 {
		t.Errorf("invalid business settings: status %d", status)
	}
	s.want("name after a refused save", name(), "staff")
	if status := save(s.owner, object{"pos_complexity_level": "COMPLEX"}); status != 403 {
		t.Errorf("owner changing platform settings: status %d", status)
	}
	s.want("name after a forbidden save", name(), "staff")
	s.want("mode after a forbidden save", mode(), "SIMPLE")
	if status := save(s.admin, object{"pos_complexity_level": "COMPLEX"}); status != 200 {
		t.Errorf("administrator save: status %d", status)
	}
	s.want("name", name(), "Renamed")
	s.want("mode", mode(), "COMPLEX")
}

func TestConfiguredPromotionProducts(t *testing.T) {
	s := newRuleShop(t, "COMPLEX")
	product, _ := s.product("Tea", "10")
	promotion := s.ok("POST", "/promotions", object{"name": "Tea week", "promotion_type": "PERCENTAGE", "value": "10", "is_active": true}, s.owner)["id"].(string)
	s.want("without a limit", fmt.Sprint(s.list("/promotions")[0]["products"]), "[]")
	s.ok("POST", "/promotions/products", object{"promotion_id": promotion, "product_id": product}, s.owner)
	products := s.list("/promotions")[0]["products"].([]any)
	if len(products) != 1 || products[0].(object)["product_id"] != product {
		t.Errorf("promotion products = %v", products)
	}
}

func TestConfiguredRepairMoneyRules(t *testing.T) {
	s := newRuleShop(t, "COMPLEX")
	ticket := func(fee string) (string, object) {
		repair := s.ok("POST", "/repairs/tickets", object{"idempotency_key": uuid.NewString(), "order_number": "R-" + uuid.NewString()[:8], "shop_id": s.shop,
			"device": object{"device_type": "PHONE", "model": "X"}, "issue_description": "broken", "additional_fee": fee}, s.owner)["repair_order"].(object)
		return repair["id"].(string), repair
	}
	advance := func(id string, repair object, status string) (int, any) {
		return s.call("PATCH", "/repairs/orders/"+id, object{"service_order_id": repair["service_order_id"], "device_id": repair["device_id"],
			"order_number": repair["order_number"], "issue_description": "broken", "status": status}, s.owner)
	}
	const state = `SELECT ro.status||' '||ro.payment_status||' '||o.status FROM repair_orders ro JOIN service_orders so ON so.id=ro.service_order_id JOIN orders o ON o.id=so.order_id WHERE ro.id=$1::uuid`

	id, repair := ticket("0")
	for _, status := range []string{"IN_PROGRESS", "READY_FOR_PICKUP", "COMPLETED"} {
		if code, data := advance(id, repair, status); code >= 300 {
			t.Errorf("free repair %s: %d %v", status, code, data)
		}
	}
	s.want("free repair", s.value(state, id), "COMPLETED PAID FULFILLED")

	id, repair = ticket("30")
	paid := s.ok("POST", "/repairs/orders/"+id+"/payments", object{"kind": "DEPOSIT", "payment_type_id": s.cash, "method": "CASH", "amount": "10", "idempotency_key": uuid.NewString()}, s.owner)
	s.ok("POST", "/repairs/orders/"+id+"/refunds", object{"payment_id": paid["id"], "amount": "10", "reason": "cancelled", "idempotency_key": uuid.NewString()}, s.owner)
	after := s.ok("GET", "/reports/sales-summary", nil, s.owner)
	s.want("profit after returning a deposit", fmt.Sprint(after["net_sales"], after["refunds"], after["gross_profit"]), "000")
	if code, data := advance(id, repair, "IN_PROGRESS"); code != 409 {
		t.Errorf("reopening a refunded repair: %d %v", code, data)
	}
	s.want("refunded repair order", strings.Fields(s.value(state, id))[2], "REFUNDED")
}

func TestConfiguredMerchantSetup(t *testing.T) {
	for _, mode := range []string{"NANO", "MINI", "SIMPLE", "COMPLEX"} {
		t.Run(mode, func(t *testing.T) {
			s := newRuleShop(t, mode)
			// A new merchant can price and sell a product without further setup.
			body := object{"name": "First product", "sell_price": "5", "original_price": "2"}
			if mode == "SIMPLE" || mode == "COMPLEX" {
				body["standard_variant"] = object{"is_stock_tracked": true, "base_unit_id": s.unit, "sell_price": "5", "original_price": "2"}
			}
			product := s.ok("POST", "/catalog/products", body, s.owner)["id"].(string)
			var variant string
			for _, item := range s.list("/pos/catalog?page_size=100&shop_id=" + s.shop) {
				if item["product_id"] == product {
					variant = item["id"].(string)
				}
			}
			if variant == "" {
				t.Fatal("the product is not in the till")
			}
			s.ok("POST", "/inventory/stock-in", object{"variant_id": variant, "destination_location_id": s.location, "quantity": "5", "unit_cost": "2", "receipt_number": uuid.NewString()[:8], "event_key": uuid.NewString()}, s.owner)
			sale := s.ok("POST", "/pos/orders", s.sale(variant, nil), s.owner)
			s.want("total", fmt.Sprint(sale["grand_total"]), "5.00")
		})
	}
}
