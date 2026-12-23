package domain

import (
	"errors"
	"math/big"
	"regexp"
	"strings"
	"unicode/utf8"
)

type SerializedUnit struct{ AssetTag, SerialNumber, Barcode string }

var serializedUnitCostPattern = regexp.MustCompile(`^[0-9]{1,13}(\.[0-9]{1,2})?$`)

func ValidateSerializedReceipt(cost, event string, trackSerials bool, units []SerializedUnit) error {
	value, valid := new(big.Rat).SetString(cost)
	if !serializedUnitCostPattern.MatchString(cost) || !valid || value.Sign() < 0 {
		return errors.New("Original unit cost must be nonnegative with at most two decimal places.")
	}
	if strings.TrimSpace(event) == "" || len(event) > 180 || len(units) < 1 || len(units) > 500 {
		return errors.New("A stable event key of at most 180 characters and one to 500 units are required.")
	}
	tags, serials, barcodes := map[string]bool{}, map[string]bool{}, map[string]bool{}
	for _, unit := range units {
		if unit.AssetTag == "" || utf8.RuneCountInString(unit.AssetTag) > 255 || utf8.RuneCountInString(unit.SerialNumber) > 255 || unit.Barcode == "" || utf8.RuneCountInString(unit.Barcode) > 255 || (trackSerials && unit.SerialNumber == "") {
			return errors.New("Each unit requires an asset tag/barcode, and serial-tracked units require a serial number; each value is limited to 255 characters.")
		}
		code := strings.ToLower(unit.Barcode)
		if tags[unit.AssetTag] || (unit.SerialNumber != "" && serials[unit.SerialNumber]) || barcodes[code] {
			return errors.New("Asset tags, serial numbers and barcodes must identify distinct units.")
		}
		tags[unit.AssetTag], barcodes[code] = true, true
		if unit.SerialNumber != "" {
			serials[unit.SerialNumber] = true
		}
	}
	return nil
}
