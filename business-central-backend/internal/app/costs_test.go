package app

import "testing"

func TestWithoutCosts(t *testing.T) {
	for _, row := range []struct{ name, in, want string }{
		{"nested costs", `{"data":[{"name":"Tea","original_price":"60","lines":[{"quantity":1,"unit_cost":"60"}]}]}`, `{"data":[{"lines":[{"quantity":1}],"name":"Tea"}]}`},
		{"large numbers keep their digits", `{"id":9007199254740993,"total_cost":1}`, `{"id":9007199254740993}`},
		{"repair price stays", `{"changes":[{"entity_type":"REPAIR_TICKET","payload":{"total_cost":"50"}}]}`, `{"changes":[{"entity_type":"REPAIR_TICKET","payload":{"total_cost":"50"}}]}`},
		{"untouched without costs", `{"b":1,"a":2}`, `{"b":1,"a":2}`},
	} {
		got, err := WithoutCosts([]byte(row.in))
		if err != nil || string(got) != row.want {
			t.Errorf("%s: got %s, %v", row.name, got, err)
		}
	}
}
