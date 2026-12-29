package entities

import (
	"strings"
	"testing"
)

func TestValidateEmail(t *testing.T) {
	for value, valid := range map[string]bool{
		"owner@example.test": true, "notanemail": false, "": false, "Name <a@b.test>": false,
	} {
		if err := ValidateEmail(value); (err == nil) != valid {
			t.Errorf("ValidateEmail(%q) error = %v, want valid %v", value, err, valid)
		}
	}
}

func TestValidatePassword(t *testing.T) {
	for value, valid := range map[string]bool{
		"12345678": true, "1234567": false, "": false, strings.Repeat("a", 73): false,
	} {
		if err := ValidatePassword(value); (err == nil) != valid {
			t.Errorf("ValidatePassword(%d chars) error = %v, want valid %v", len(value), err, valid)
		}
	}
}
