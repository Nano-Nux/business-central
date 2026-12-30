package http

import (
	"encoding/json"
	"net/url"
	"testing"

	"github.com/google/uuid"
)

func TestConfiguredBatchMatchesSeparateReads(t *testing.T) {
	s := newRuleShop(t, "COMPLEX")
	s.product("Batch item", "10.00")
	ticket := s.ok("POST", "/repairs/tickets", object{"idempotency_key": uuid.NewString(), "order_number": "B-" + uuid.NewString()[:8], "shop_id": s.shop,
		"device": object{"device_type": "PHONE", "model": "X"}, "issue_description": "broken", "additional_fee": "12"}, s.owner)["repair_order"].(object)
	repair, service := ticket["id"].(string), ticket["service_order_id"].(string)
	paths := []string{
		"/catalog/categories?page_size=500", "/catalog/brands?page_size=500",
		"/catalog/attributes?page_size=500", "/units?page_size=500", "/unit-conversions?page_size=500",
		"/inventory/locations?page_size=500", "/payment-types?active_only=true",
		"/pricing/price-lists?page_size=500", "/promotions?page_size=500",
		"/customers?page_size=500", "/shops?page_size=500", "/repairs/devices?page_size=200",
		"/services/catalog?page_size=100", "/repairs/orders/00000000-0000-0000-0000-000000000001/parts",
		"/repairs/orders/" + repair, "/services/orders/" + service + "/items",
		"/repairs/orders/" + repair + "/work-items", "/repairs/orders/" + repair + "/payments", "/repairs/orders/" + repair + "/images",
		"/repairs/orders/" + repair + "/diagnostics", "/repairs/orders/" + repair + "/parts", "/repairs/orders/" + repair + "/approvals",
		"/repairs/orders/" + repair + "/warranties",
	}
	query := url.Values{}
	for _, path := range paths {
		query.Add("get", path)
	}
	for user, token := range map[string]string{"owner": s.owner, "staff": s.staff} {
		status, data := s.call("GET", "/batch?"+query.Encode(), nil, token)
		answers, ok := data.([]any)
		if status != 200 || !ok || len(answers) != len(paths) {
			t.Fatalf("%s: %d %v", user, status, data)
		}
		for index, entry := range answers {
			answer := entry.(object)
			singleStatus, single := s.call("GET", paths[index], nil, token)
			if answer["path"] != paths[index] || int(answer["status"].(float64)) != singleStatus {
				t.Fatalf("%s %s: batch %v, single %d", user, paths[index], answer["status"], singleStatus)
			}
			if singleStatus != 200 {
				continue
			}
			a, _ := json.Marshal(answer["body"].(object)["data"])
			b, _ := json.Marshal(single)
			if string(a) != string(b) {
				t.Errorf("%s %s differs:\n%s\n%s", user, paths[index], a, b)
			}
		}
	}
	for _, refused := range []string{"/pos/orders", "/batch?get=/units", "/reports/sales-summary", "https://example.test/units", "/units/../users"} {
		status, _ := s.call("GET", "/batch?"+url.Values{"get": {refused}}.Encode(), nil, s.owner)
		if status == 200 {
			t.Errorf("%s must be refused", refused)
		}
	}
}
