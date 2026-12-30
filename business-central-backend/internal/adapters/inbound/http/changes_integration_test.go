package http

import (
	"sync"
	"testing"

	"github.com/google/uuid"
)

func (s *ruleShop) versions(token string) map[string]string {
	s.t.Helper()
	result := map[string]string{}
	for set, value := range s.ok("GET", "/changes", nil, token)["versions"].(object) {
		result[set] = value.(string)
	}
	return result
}

func differing(before, after map[string]string) map[string]bool {
	result := map[string]bool{}
	for set := range after {
		if before[set] != after[set] {
			result[set] = true
		}
	}
	return result
}

func TestConfiguredChangeNumbers(t *testing.T) {
	s := newRuleShop(t, "NANO")
	_, variant := s.product("Tea", "5")

	before := s.versions(s.owner)
	if changed := differing(before, s.versions(s.owner)); len(changed) != 0 {
		t.Errorf("reading changed %v", changed)
	}
	expect := func(action string, token string, before map[string]string, sets ...string) {
		t.Helper()
		changed := differing(before, s.versions(token))
		for _, set := range sets {
			if !changed[set] {
				t.Errorf("%s did not change %s (changed %v)", action, set, changed)
			}
		}
	}

	before = s.versions(s.owner)
	s.ok("POST", "/pos/orders", s.sale(variant, nil), s.owner)
	expect("a sale", s.owner, before, "stock", "history", "sales")

	before = s.versions(s.owner)
	s.ok("POST", "/pos/orders", s.sale(variant, object{"customer_name": "Mya", "customer_phone": "0911111111"}), s.owner)
	expect("a customer", s.owner, before, "customers")

	before = s.versions(s.owner)
	s.ok("POST", "/catalog/categories", object{"name": "Drinks"}, s.owner)
	expect("a category", s.owner, before, "lists", "catalog")

	// A scheduled price starts without any write.
	before = s.versions(s.owner)
	if tag, err := s.pool.Exec(s.ctx, `UPDATE product_prices SET valid_from=now()+interval '1 second' WHERE variant_id=$1::uuid`, variant); err != nil || tag.RowsAffected() == 0 {
		t.Fatal(tag, err)
	}
	expect("a rescheduled price", s.owner, before, "catalog", "lists")
	scheduled := s.versions(s.owner)
	s.value(`SELECT pg_sleep(1.5)::text`)
	if changed := differing(scheduled, s.versions(s.owner)); !changed["catalog"] || !changed["lists"] {
		t.Errorf("a price that started changed %v", changed)
	}

	// Stock of another shop does not concern staff of the first shop.
	before = s.versions(s.staff)
	s.ok("POST", "/inventory/stock-in", object{"variant_id": variant, "destination_location_id": s.remote, "quantity": "1", "unit_cost": "1", "receipt_number": uuid.NewString()[:8], "event_key": uuid.NewString()}, s.owner)
	if changed := differing(before, s.versions(s.staff)); changed["stock"] || changed["history"] {
		t.Errorf("another shop's receipt changed %v for assigned staff", changed)
	}

	// Another merchant's writes change nothing here.
	before = s.versions(s.owner)
	other := newRuleShop(t, "NANO")
	other.product("Coffee", "3")
	if changed := differing(before, s.versions(s.owner)); len(changed) != 0 {
		t.Errorf("another merchant changed %v", changed)
	}

	// Sales at the same time all succeed.
	var group sync.WaitGroup
	for range 8 {
		group.Add(1)
		go func() {
			defer group.Done()
			if status, data := s.call("POST", "/pos/orders", s.sale(variant, nil), s.owner); status != 201 {
				t.Errorf("concurrent sale: %d %v", status, data)
			}
		}()
	}
	group.Wait()

	// Folding the rows of closed connections keeps every version.
	if _, err := s.pool.Exec(s.ctx, `INSERT INTO data_change_counters(merchant_id,data_set,scope_id,writer,changes) SELECT $1::uuid,'stock','00000000-0000-0000-0000-000000000000',-n,1 FROM generate_series(1,500) n`, s.merchant); err != nil {
		t.Fatal(err)
	}
	before = s.versions(s.owner)
	if changed := differing(before, s.versions(s.owner)); len(changed) != 0 {
		t.Errorf("compaction changed %v", changed)
	}
	if rows := s.value(`SELECT count(*)::text FROM data_change_counters WHERE merchant_id=$1::uuid AND writer<0`, s.merchant); rows != "0" {
		t.Errorf("%s rows of closed connections remain", rows)
	}
}
