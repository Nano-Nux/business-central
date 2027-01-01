package database

import (
	"testing"
	"time"
)

func TestShopLocationDay(t *testing.T) {
	evening := time.Date(2026, 3, 1, 20, 0, 0, 0, time.UTC)
	night := time.Date(2026, 3, 2, 2, 0, 0, 0, time.UTC)
	for _, c := range []struct {
		zone string
		at   time.Time
		want string
	}{
		{"Asia/Yangon", evening, "2026-03-02"},
		{"Asia/Bangkok", evening, "2026-03-02"},
		{"America/Los_Angeles", night, "2026-03-01"},
		{"UTC", evening, "2026-03-01"},
		{"", evening, "2026-03-01"},
		{"Local", evening, "2026-03-01"},
		{"Not/AZone", evening, "2026-03-01"},
	} {
		if got := c.at.In(shopLocation(c.zone)).Format(time.DateOnly); got != c.want {
			t.Errorf("%q: got %s, want %s", c.zone, got, c.want)
		}
	}
}

func TestRepairReceivedAtNeverInFuture(t *testing.T) {
	past := time.Now().Add(-48 * time.Hour)
	if got := RepairReceivedAt(&past); !got.Equal(past) {
		t.Errorf("past time changed: %s", got)
	}
	future := time.Now().Add(48 * time.Hour)
	if got := RepairReceivedAt(&future); got.After(time.Now()) {
		t.Errorf("future time kept: %s", got)
	}
}

func TestRepairWaitingStart(t *testing.T) {
	number := func(v int) *int { return &v }
	text := func(v string) *string { return &v }
	for _, c := range []struct {
		name  string
		days  *int
		end   *string
		knows bool
		want  string
	}{
		{"nothing sent", nil, nil, false, "2026-03-05"},
		{"same day", number(3), text("2026-03-08"), true, "2026-03-05"},
		{"older app, synced later", number(7), text("2026-03-09"), false, "2026-03-02"},
		{"older app, already ended", number(0), text("2026-03-02"), false, "2026-03-02"},
		{"form left open past midnight", number(0), text("2026-03-04"), true, "2026-03-04"},
		{"received day wins while the range is valid", number(7), text("2026-03-09"), true, "2026-03-05"},
		{"end date only", nil, text("2026-03-09"), false, "2026-03-05"},
	} {
		if got := RepairWaitingStart("2026-03-05", c.days, c.end, c.knows); got != c.want {
			t.Errorf("%s: got %s, want %s", c.name, got, c.want)
		}
	}
}
