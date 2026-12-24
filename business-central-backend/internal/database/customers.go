package database

import (
	"context"
	"errors"
	"strings"

	"github.com/jackc/pgx/v5"
)

// FindOrCreateCustomer returns the merchant's customer for a name and phone, so
// that every channel keeps one history per person. A phone number identifies a
// customer regardless of how it is formatted; without one, only a customer that
// has the same name and no phone matches. Existing details are never changed.
// It returns an empty identifier when there is nothing to identify a customer by.
func FindOrCreateCustomer(ctx context.Context, tx pgx.Tx, merchantID, numberPrefix, name, phone string) (string, error) {
	name, phone = strings.TrimSpace(name), strings.TrimSpace(phone)
	digits := strings.Map(func(r rune) rune {
		if r >= '0' && r <= '9' {
			return r
		}
		return -1
	}, phone)
	if name == "" {
		if digits == "" {
			return "", nil
		}
		name = phone // Until the shop learns the name, the number identifies them.
	}
	key := "phone:" + digits
	if digits == "" {
		key = "name:" + strings.ToLower(name)
	}
	// Serializes two simultaneous first visits of the same customer.
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('customer:'||$1::text||':'||$2::text,0))`, merchantID, key); err != nil {
		return "", err
	}
	var id string
	var err error
	if digits != "" {
		err = tx.QueryRow(ctx, `SELECT id::text FROM customers WHERE merchant_id=$1::uuid AND regexp_replace(phone,'[^0-9]','','g')=$2 ORDER BY created_at,id LIMIT 1`, merchantID, digits).Scan(&id)
	} else {
		err = tx.QueryRow(ctx, `SELECT id::text FROM customers WHERE merchant_id=$1::uuid AND lower(btrim(display_name))=lower($2) AND COALESCE(btrim(phone),'')='' ORDER BY created_at,id LIMIT 1`, merchantID, name).Scan(&id)
	}
	if err == nil || !errors.Is(err, pgx.ErrNoRows) {
		return id, err
	}
	err = tx.QueryRow(ctx, `INSERT INTO customers(merchant_id,customer_number,display_name,phone) VALUES($1::uuid,$2||substring(uuid_generate_v4()::text,1,8),$3,NULLIF($4,'')) RETURNING id::text`, merchantID, numberPrefix, name, phone).Scan(&id)
	return id, err
}
