package postgres

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	authdto "business-central-backend/internal/auth/application/dto"
	"business-central-backend/internal/services/application/dto"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Connections run in UTC, so the waiting period must be dated from the shop's
// own day, and from when the ticket was taken in rather than when it arrived.
func TestConfiguredDatabaseRepairWaitingUsesShopDay(t *testing.T) {
	if os.Getenv("RUN_DB_TESTS") != "1" {
		t.Skip("requires isolated PostgreSQL schema")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	admin, err := pgxpool.New(ctx, os.Getenv("DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(admin.Close)
	name := "repair_waiting_test_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if _, err = admin.Exec(ctx, "CREATE SCHEMA "+pgx.Identifier{name}.Sanitize()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := admin.Exec(context.Background(), "DROP SCHEMA "+pgx.Identifier{name}.Sanitize()+" CASCADE"); err != nil {
			t.Error(err)
		}
	})
	config, err := pgxpool.ParseConfig(os.Getenv("DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	config.ConnConfig.RuntimeParams["search_path"] = name + ",public"
	config.ConnConfig.RuntimeParams["timezone"] = "UTC"
	config.MaxConns = 1
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	schema, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "..", "schema.sql"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, string(schema)); err != nil {
		t.Fatal(err)
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	claims := &authdto.Claims{MerchantID: uuid.NewString(), IdentityID: uuid.NewString(), MembershipID: uuid.NewString()}
	exec(`INSERT INTO merchants(id,name,slug,default_currency_code) VALUES($1::uuid,'Repairs',$1::text,'USD')`, claims.MerchantID)
	exec(`INSERT INTO user_identities(id,email,password_hash) VALUES($1::uuid,$1::text||'@example.test','unused')`, claims.IdentityID)
	exec(`INSERT INTO user_memberships(id,merchant_id,identity_id,display_name) VALUES($1,$2,$3,'Owner')`, claims.MembershipID, claims.MerchantID, claims.IdentityID)

	repository := NewRepository(pool)
	number := func(v int) *int { return &v }
	text := func(v string) *string { return &v }
	instant := func(v string) *time.Time {
		at, err := time.Parse(time.RFC3339, v)
		if err != nil {
			t.Fatal(err)
		}
		return &at
	}
	day := func(zone string, at time.Time) string {
		location, err := time.LoadLocation(zone)
		if err != nil {
			location = time.UTC
		}
		return at.In(location).Format(time.DateOnly)
	}
	now := time.Now()
	for i, c := range []struct {
		name, zone string
		received   *time.Time
		days       *int
		end        *string
		start      string
		wantEnd    string
		wantDays   int
	}{
		// One of these two zones is always on a different day from UTC.
		{"far ahead, now", "Pacific/Kiritimati", nil, number(0), nil, day("Pacific/Kiritimati", now), day("Pacific/Kiritimati", now), 0},
		{"far behind, now", "Pacific/Pago_Pago", nil, number(0), nil, day("Pacific/Pago_Pago", now), day("Pacific/Pago_Pago", now), 0},
		{"far behind, form sends both", "Pacific/Pago_Pago", nil, number(0), text(day("Pacific/Pago_Pago", now)), day("Pacific/Pago_Pago", now), day("Pacific/Pago_Pago", now), 0},
		{"Myanmar early morning, sent later", "Asia/Yangon", instant("2026-03-01T20:00:00Z"), number(3), text("2026-03-05"), "2026-03-02", "2026-03-05", 3},
		{"Thailand days only", "Asia/Bangkok", instant("2026-03-01T20:00:00Z"), number(2), nil, "2026-03-02", "2026-03-04", 2},
		{"behind UTC evening, sent later", "America/Los_Angeles", instant("2026-03-02T02:00:00Z"), number(0), text("2026-03-01"), "2026-03-01", "2026-03-01", 0},
		{"older app, sent later", "Asia/Yangon", nil, number(7), text("2026-03-09"), "2026-03-02", "2026-03-09", 7},
		{"unknown zone", "Not/AZone", instant("2026-03-01T20:00:00Z"), number(1), nil, "2026-03-01", "2026-03-02", 1},
	} {
		shop := uuid.NewString()
		code := "S" + shop[:8]
		exec(`INSERT INTO shops(id,merchant_id,name,code,timezone) VALUES($1,$2,$3,$4,$5)`, shop, claims.MerchantID, c.name, code, c.zone)
		exec(`INSERT INTO locations(merchant_id,shop_id,code,name,location_type) VALUES($1,$2,$3,'Main','SHOP')`, claims.MerchantID, shop, code)
		ticket, err := repository.CreateRepairTicket(ctx, claims, dto.CreateRepairTicketRequest{
			IdempotencyKey: uuid.NewString(), OrderNumber: "W-" + uuid.NewString()[:8], ShopID: shop, ReceivedAt: c.received,
			WorkItems: []dto.RepairWorkItemRequest{{Device: dto.RepairDeviceRequest{DeviceType: "Phone"}, IssueDescription: "Screen", WaitingDays: c.days, WaitingEndDate: c.end}},
		})
		if err != nil {
			t.Fatalf("case %d %s: %v", i, c.name, err)
		}
		var start, end string
		var days int
		var received time.Time
		if err := pool.QueryRow(ctx, `SELECT d.waiting_start_date::text,d.waiting_end_date::text,d.waiting_end_date-d.waiting_start_date,r.received_at
			FROM repair_work_item_devices d JOIN repair_orders r ON r.merchant_id=d.merchant_id AND r.id=$2::uuid WHERE d.merchant_id=$1::uuid AND d.work_item_id=$3::uuid`,
			claims.MerchantID, ticket.RepairOrder.ID, ticket.WorkItems[0].ID).Scan(&start, &end, &days, &received); err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		if start != c.start || end != c.wantEnd || days != c.wantDays {
			t.Errorf("%s: got %s..%s (%d), want %s..%s (%d)", c.name, start, end, days, c.start, c.wantEnd, c.wantDays)
		}
		if c.received != nil && !received.Equal(*c.received) {
			t.Errorf("%s: received_at %s, want %s", c.name, received, *c.received)
		}
	}
}
