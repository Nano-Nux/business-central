package app

import (
	"bytes"
	"encoding/json"
	"strings"
)

// costKeys are the response and synchronization fields that reveal what the
// merchant paid for goods, or the profit made on them.
var costKeys = map[string]bool{
	"original_price": true, "unit_cost": true, "original_unit_cost": true, "original_cost": true,
	"total_cost": true, "gross_profit": true, "gross_margin": true, "cost_allocations": true,
	"cost_of_goods_sold": true, "gross_margin_percent": true, "profit": true,
}

// MentionsCosts reports whether a JSON document may contain cost or profit fields.
func MentionsCosts(document []byte) bool {
	for key := range costKeys {
		if bytes.Contains(document, []byte(`"`+key+`"`)) {
			return true
		}
	}
	return false
}

// WithoutCosts returns a JSON document without cost and profit fields, for
// users who lack the reports.read permission. Repair and service records are
// kept as they are: their total_cost is the price the customer pays.
func WithoutCosts(document []byte) ([]byte, error) {
	if !MentionsCosts(document) {
		return document, nil
	}
	decoder := json.NewDecoder(bytes.NewReader(document))
	decoder.UseNumber()
	var decoded any
	if err := decoder.Decode(&decoded); err != nil {
		return nil, err
	}
	stripCosts(decoded)
	return json.Marshal(decoded)
}

func stripCosts(value any) {
	switch typed := value.(type) {
	case []any:
		for _, item := range typed {
			stripCosts(item)
		}
	case map[string]any:
		if entity, _ := typed["entity_type"].(string); strings.HasPrefix(entity, "REPAIR") || strings.HasPrefix(entity, "SERVICE") {
			return
		}
		for key, item := range typed {
			if costKeys[key] {
				delete(typed, key)
				continue
			}
			stripCosts(item)
		}
	}
}
