package application

import (
	"testing"

	catalogdto "business-central-backend/internal/catalog/application/dto"
)

func TestValidateProductDatesOrder(t *testing.T) {
	date := func(value string) *string { return &value }
	for name, tc := range map[string]struct {
		made, expires *string
		ok            bool
	}{
		"expiry after":     {date("2026-01-01"), date("2026-02-01"), true},
		"same day":         {date("2026-01-01"), date("2026-01-01"), true},
		"expiry only":      {nil, date("2026-01-01"), true},
		"expiry is before": {date("2026-10-01"), date("2026-01-01"), false},
	} {
		err := validateProductDates(catalogdto.ProductRequest{ManufactureDate: tc.made, ExpiredDate: tc.expires})
		if (err == nil) != tc.ok {
			t.Errorf("%s: err = %v", name, err)
		}
	}
}
