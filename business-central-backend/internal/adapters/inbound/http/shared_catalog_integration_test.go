package http

import (
	"encoding/json"
	"fmt"
	"net/url"
	"sort"
	"strings"
	"testing"
)

// whole reads every row of a list endpoint for one user.
func (s *ruleShop) whole(path, token string) []object {
	s.t.Helper()
	status, data := s.call("GET", path, nil, token)
	items, ok := data.([]any)
	if status != 200 || !ok {
		s.t.Fatalf("GET %s: %d %v", path, status, data)
	}
	result := make([]object, len(items))
	for index := range items {
		result[index] = items[index].(object)
	}
	return result
}

// canonical prints rows in a stable order so that two answers can be compared.
func canonical(rows []object) string {
	lines := make([]string, len(rows))
	for index, row := range rows {
		line, _ := json.Marshal(row)
		lines[index] = string(line)
	}
	sort.Strings(lines)
	return strings.Join(lines, "\n")
}

func rowsOf(value any) []object {
	items, _ := value.([]any)
	result := make([]object, len(items))
	for index := range items {
		result[index] = items[index].(object)
	}
	return result
}

func TestConfiguredSharedCatalogMatchesSeparateReads(t *testing.T) {
	for _, mode := range []string{"NANO", "COMPLEX"} {
		t.Run(mode, func(t *testing.T) {
			s := newRuleShop(t, mode)
			first, variant := s.product("Apple", "10")
			s.product("Banana", "")
			third, _ := s.product("Cherry", "3")
			s.ok("POST", "/catalog/products/"+first+"/images", object{"image_url": "https://example.test/a.png", "source_type": "URL"}, s.owner)
			s.ok("POST", "/catalog/variants/"+variant+"/images", object{"image_url": "https://example.test/v.png", "source_type": "URL"}, s.owner)
			s.ok("POST", "/catalog/barcodes", object{"target_type": "VARIANT", "target_id": variant, "code": "SHARED-" + s.merchant[:8]}, s.owner)
			s.ok("PATCH", "/catalog/products/"+third, object{"name": "Cherry", "is_active": false}, s.owner)

			for user, token := range map[string]string{"owner": s.owner, "manager": s.manager, "assigned staff": s.staff} {
				for _, shop := range []string{s.shop, s.other} {
					query := "shop_id=" + url.QueryEscape(shop)
					shared := s.ok("GET", "/catalog/shared-list?"+query, nil, token)
					name := user + " " + mode
					same := func(section, path string) {
						t.Helper()
						want := canonical(s.whole(path, token))
						if got := canonical(rowsOf(shared[section])); got != want {
							t.Errorf("%s %s differs from %s\n got: %s\nwant: %s", name, section, path, got, want)
						}
					}
					same("products", "/catalog/products?page_size=500&"+query)
					same("pos", "/pos/catalog?page_size=500&"+query)
					same("storage", "/inventory/storage?page_size=500&"+query)
					same("assets", "/inventory/assets?page_size=500&"+query)
					var variants []object
					for _, product := range rowsOf(shared["products"]) {
						variants = append(variants, s.whole(fmt.Sprintf("/catalog/products/%s/variants?page_size=100", product["id"]), token)...)
					}
					if got, want := canonical(rowsOf(shared["variants"])), canonical(variants); got != want {
						t.Errorf("%s variants differ\n got: %s\nwant: %s", name, got, want)
					}
					// Users without reports.read receive no cost or profit.
					if token == s.staff {
						raw, _ := json.Marshal(shared)
						for _, key := range []string{`"original_price":"`, `"profit":"4`, `"unit_cost"`} {
							if strings.Contains(string(raw), key) {
								t.Errorf("%s receives %s", name, key)
							}
						}
					}
					fingerprint := shared["fingerprint"].(string)
					unchanged := s.ok("GET", "/catalog/shared-list?"+query+"&fingerprint="+fingerprint, nil, token)
					if unchanged["not_modified"] != true || unchanged["products"] != nil {
						t.Errorf("%s unchanged answer = %v", name, unchanged)
					}
				}
			}

			read := func() string {
				return s.ok("GET", "/catalog/shared-list?shop_id="+s.shop, nil, s.owner)["fingerprint"].(string)
			}
			before := read()
			s.ok("POST", "/inventory/stock-in", object{"variant_id": variant, "destination_location_id": s.location, "quantity": "1", "unit_cost": "4", "receipt_number": "R2-" + s.merchant[:8], "event_key": "k2-" + s.merchant}, s.owner)
			if read() == before {
				t.Error("fingerprint did not change after a stock receipt")
			}

			// Another merchant sees nothing of this one, even when naming its shop.
			other := newRuleShop(t, mode)
			foreign := other.ok("GET", "/catalog/shared-list?shop_id="+s.shop, nil, other.owner)
			for _, section := range []string{"products", "variants", "pos", "storage", "assets"} {
				if rows := rowsOf(foreign[section]); len(rows) > 0 {
					t.Errorf("another merchant received %s: %v", section, rows)
				}
			}

			// Pages add up to the whole list.
			var products []object
			for page := 0; page < 3; page++ {
				part := s.ok("GET", fmt.Sprintf("/catalog/shared-list?shop_id=%s&page_size=1&page_index=%d", s.shop, page), nil, s.owner)
				products = append(products, rowsOf(part["products"])...)
			}
			if canonical(products) != canonical(s.whole("/catalog/products?page_size=500&shop_id="+s.shop, s.owner)) {
				t.Errorf("paged products differ: %s", canonical(products))
			}
		})
	}
}
