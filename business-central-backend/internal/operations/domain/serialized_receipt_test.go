package domain

import (
	"strings"
	"testing"
)

func TestSerializedReceiptValidation(t *testing.T) {
	valid := []SerializedUnit{{AssetTag: "A-1", SerialNumber: "S-1", Barcode: "B-1"}, {AssetTag: "A-2", SerialNumber: "S-2", Barcode: "B-2"}}
	for _, cost := range []string{"0", "3.12", "0.01"} {
		if err := ValidateSerializedReceipt(cost, "event", true, valid); err != nil {
			t.Fatal(err)
		}
	}
	cases := []struct {
		name, cost, event string
		serial            bool
		units             []SerializedUnit
	}{
		{"negative cost", "-1", "event", true, valid}, {"excess precision", "1.0000001", "event", true, valid},
		{"missing event", "3", "", true, valid}, {"long event", "3", strings.Repeat("e", 181), true, valid},
		{"empty units", "3", "event", true, nil}, {"too many units", "3", "event", true, make([]SerializedUnit, 501)},
		{"duplicate tag", "3", "event", true, []SerializedUnit{valid[0], {AssetTag: "A-1", SerialNumber: "S-3", Barcode: "B-3"}}},
		{"duplicate serial", "3", "event", true, []SerializedUnit{valid[0], {AssetTag: "A-3", SerialNumber: "S-1", Barcode: "B-3"}}},
		{"barcode case collision", "3", "event", true, []SerializedUnit{valid[0], {AssetTag: "A-3", SerialNumber: "S-3", Barcode: "b-1"}}},
		{"missing serial", "3", "event", true, []SerializedUnit{{AssetTag: "A", Barcode: "A"}}},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			if ValidateSerializedReceipt(test.cost, test.event, test.serial, test.units) == nil {
				t.Fatal("invalid serialized receipt accepted")
			}
		})
	}
	if err := ValidateSerializedReceipt("3", "event", false, []SerializedUnit{{AssetTag: "A", Barcode: "A"}}); err != nil {
		t.Fatal(err)
	}
}
