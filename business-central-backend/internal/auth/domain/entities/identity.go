package entities

import (
	"errors"
	"net/mail"
	"strings"
	"unicode/utf8"
)

var ErrInvalidCredentials = errors.New("email and password are required")
var ErrInvalidUser = errors.New("email, password, and display_name are required")

// Passwords are limited to 72 bytes because bcrypt cannot hash more.
const (
	MinPasswordLength = 8
	MaxPasswordBytes  = 72
)

// ValidateEmail accepts a bare address only, without a display name.
func ValidateEmail(value string) error {
	email := strings.TrimSpace(value)
	address, err := mail.ParseAddress(email)
	if err != nil || address.Address != email {
		return errors.New("Enter a valid email address.")
	}
	return nil
}

// ValidatePassword applies to passwords being set, never to sign-in.
func ValidatePassword(value string) error {
	if utf8.RuneCountInString(value) < MinPasswordLength {
		return errors.New("Password must be at least 8 characters.")
	}
	if len(value) > MaxPasswordBytes {
		return errors.New("Password is too long.")
	}
	return nil
}

func NormalizeEmail(value string) (string, error) {
	email := strings.ToLower(strings.TrimSpace(value))
	if email == "" {
		return "", ErrInvalidCredentials
	}
	if _, err := mail.ParseAddress(email); err != nil {
		return "", errors.New("email must be valid")
	}
	return email, nil
}

func ValidateLogin(email, password string) error {
	if strings.TrimSpace(email) == "" || password == "" {
		return ErrInvalidCredentials
	}
	return nil
}

func ValidateUser(email, password, displayName string) error {
	if strings.TrimSpace(email) == "" || password == "" || strings.TrimSpace(displayName) == "" {
		return ErrInvalidUser
	}
	return nil
}
