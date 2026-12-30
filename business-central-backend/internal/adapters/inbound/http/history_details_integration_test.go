package http

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func TestConfiguredBulkHistoryDetailsMatchSingleReads(t *testing.T) {
	s := newRuleShop(t, "COMPLEX")
	_, first := s.product("Bulk history one", "10.00")
	_, second := s.product("Bulk history two", "7.00")
	for _, variant := range []string{first, second} {
		s.ok("POST", "/pos/orders", s.sale(variant, nil), s.owner)
	}

	compare := func(list, bulk, single, key string) {
		t.Helper()
		var ids []string
		for _, row := range s.list(list) {
			ids = append(ids, row["id"].(string))
		}
		if len(ids) < 2 {
			t.Fatalf("%s: %d rows", list, len(ids))
		}
		for user, token := range map[string]string{"owner": s.owner, "manager": s.manager, "staff": s.staff} {
			status, data := s.call("GET", bulk+"?ids="+strings.Join(ids, ",")+","+uuid.NewString(), nil, token)
			details, ok := data.([]any)
			if status != 200 || !ok {
				t.Fatalf("%s %s: %d %v", user, bulk, status, data)
			}
			found := map[string]string{}
			for _, detail := range details {
				raw, _ := json.Marshal(detail)
				found[detail.(object)[key].(object)["id"].(string)] = string(raw)
			}
			for _, id := range ids {
				status, data := s.call("GET", single+"/"+id, nil, token)
				raw, _ := json.Marshal(data)
				if status == 200 && found[id] != string(raw) {
					t.Errorf("%s %s %s differs:\n%s\n%s", user, single, id, found[id], raw)
				}
				if status != 200 && found[id] != "" {
					t.Errorf("%s %s %s: bulk shows what the single read refuses (%d)", user, single, id, status)
				}
				if user == "staff" && strings.Contains(strings.ReplaceAll(found[id], `"cost_posted"`, ""), "cost") {
					t.Errorf("staff must not see costs: %s", found[id])
				}
			}
			if user == "owner" && len(details) != len(ids) {
				t.Errorf("owner: %d details for %d rows", len(details), len(ids))
			}
		}
		s.refuse("GET", bulk+"?ids=nonsense", nil, s.owner, 400, "")
		s.refuse("GET", bulk+"?ids="+strings.Repeat(uuid.NewString()+",", 50)+uuid.NewString(), nil, s.owner, 400, "")
	}

	compare("/transaction-history?page_size=50", "/transaction-history-details", "/transaction-history", "entry")
	compare("/inventory/movements?page_size=50", "/inventory/movement-details", "/inventory/movements", "movement")

	for _, sale := range s.list("/transaction-history?page_size=50") {
		detail := s.ok("GET", "/transaction-history/"+sale["id"].(string), nil, s.owner)
		if len(detail["lines"].([]any)) != 1 || len(detail["payments"].([]any)) != 1 || detail["total_cost"] == nil {
			t.Errorf("incomplete detail: %v", detail)
		}
	}
}
