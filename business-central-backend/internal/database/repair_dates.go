package database

import (
	"context"
	"errors"
	"strings"
	"time"
	// Shop time zones must resolve on hosts that ship without a zone database.
	_ "time/tzdata"

	"github.com/jackc/pgx/v5"
)

// RepairReceivedAt is when a repair was taken in: the device's own time for a
// ticket saved while offline, otherwise now. A device clock running ahead never
// puts a ticket in the future.
func RepairReceivedAt(client *time.Time) time.Time {
	now := time.Now().UTC()
	if client == nil || client.IsZero() || client.After(now) {
		return now
	}
	return client.UTC()
}

// ShopDay is the calendar day (YYYY-MM-DD) of an instant in the shop's time
// zone. Connections run in UTC, so CURRENT_DATE cannot be used for this. A
// missing or unknown zone counts as UTC.
func ShopDay(ctx context.Context, tx pgx.Tx, merchantID, shopID string, at time.Time) (string, error) {
	var name string
	err := tx.QueryRow(ctx, `SELECT COALESCE(timezone,'') FROM shops WHERE merchant_id=$1::uuid AND id=$2::uuid`, merchantID, shopID).Scan(&name)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return "", err
	}
	return at.In(shopLocation(name)).Format(time.DateOnly), nil
}

func shopLocation(name string) *time.Location {
	name = strings.TrimSpace(name)
	// "Local" would mean the server's own zone.
	if name == "" || name == "Local" {
		return time.UTC
	}
	location, err := time.LoadLocation(name)
	if err != nil {
		return time.UTC
	}
	return location
}

// RepairWaitingStart returns the first waiting day of a device received on
// receivedDay. A request carries its end date and day count, both counted from
// the day staff entered them. That earlier day is used when the request does not
// say when it was received (saved offline by an older app, sent later), or when
// the end date would otherwise fall before the start.
func RepairWaitingStart(receivedDay string, days *int, endDate *string, knowsReceived bool) string {
	if days == nil || *days < 0 || endDate == nil {
		return receivedDay
	}
	end, err := time.Parse(time.DateOnly, strings.TrimSpace(*endDate))
	if err != nil {
		return receivedDay
	}
	entered := end.AddDate(0, 0, -*days).Format(time.DateOnly)
	if entered < receivedDay && (!knowsReceived || end.Format(time.DateOnly) < receivedDay) {
		return entered
	}
	return receivedDay
}
