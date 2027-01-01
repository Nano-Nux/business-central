package postgres

import (
	"context"
	"encoding/json"
	"os"
	"testing"
	"time"

	authdto "business-central-backend/internal/auth/application/dto"
	"business-central-backend/internal/synchronization/application/dto"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

// A ticket synced late starts on the shop's day when the device saved it.
func TestConfiguredDatabaseSyncedRepairWaitingUsesShopDay(t *testing.T) {
	if os.Getenv("RUN_DB_TESTS") != "1" {
		t.Skip("set RUN_DB_TESTS=1 with an isolated schema-initialized database")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	config, err := pgxpool.ParseConfig(os.Getenv("DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	config.ConnConfig.RuntimeParams["timezone"] = "UTC"
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(context.Background())
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := tx.Exec(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	merchant, device, session := uuid.NewString(), uuid.NewString(), uuid.NewString()
	exec(`INSERT INTO merchants(id,name,slug,default_currency_code) VALUES($1::uuid,'Synced repairs',$1::uuid::text,'USD')`, merchant)
	exec(`INSERT INTO sync_devices(id,merchant_id,device_identifier) VALUES($1,$2,'repair-device')`, device, merchant)
	exec(`INSERT INTO sync_sessions(id,merchant_id,device_id,client_session_key) VALUES($1,$2,$3,'repair-session')`, session, merchant, device)
	claims := &authdto.Claims{MerchantID: merchant, PlatformAdmin: true}
	repository := NewRepository(pool)
	for _, c := range []struct {
		name, zone, saved, end, start string
		days                          int
	}{
		{"ahead of UTC", "Asia/Yangon", "2026-03-01T20:00:00Z", "", "2026-03-02", 3},
		{"behind UTC, zero days", "America/Los_Angeles", "2026-03-02T02:00:00Z", "2026-03-01", "2026-03-01", 0},
		{"no device time", "Asia/Bangkok", "", "2026-03-09", "2026-03-02", 7},
	} {
		shop, ticket := uuid.NewString(), uuid.NewString()
		code := "S" + shop[:8]
		exec(`INSERT INTO shops(id,merchant_id,name,code,timezone) VALUES($1,$2,$3,$4,$5)`, shop, merchant, c.name, code, c.zone)
		exec(`INSERT INTO locations(merchant_id,shop_id,code,name,location_type) VALUES($1,$2,$3,'Main','SHOP')`, merchant, shop, code)
		item := map[string]any{"device": map[string]any{"device_type": "Phone"}, "issue_description": "Screen", "issues": []string{"Screen"}, "waiting_days": c.days}
		if c.end != "" {
			item["waiting_end_date"] = c.end
		}
		payload, _ := json.Marshal(map[string]any{"shop_id": shop, "order_number": "Y-" + code, "device": item["device"], "issue_description": "Screen", "work_items": []any{item}})
		operation := dto.Operation{ClientOperationID: uuid.NewString(), EntityType: "REPAIR_TICKET", EntityID: ticket, ShopID: &shop, OperationType: "CREATE", Payload: payload}
		if c.saved != "" {
			at, err := time.Parse(time.RFC3339, c.saved)
			if err != nil {
				t.Fatal(err)
			}
			operation.ClientCreatedAt = &at
		}
		result, err := repository.applyOperation(ctx, tx, claims, device, session, operation)
		if err != nil || result.Status != "APPLIED" {
			t.Fatalf("%s: %+v %v", c.name, result, err)
		}
		var applied struct {
			Start      string `json:"waiting_start_date"`
			Days       int    `json:"waiting_days"`
			ReceivedAt string `json:"received_at"`
		}
		if err := json.Unmarshal(result.ServerPayload, &applied); err != nil {
			t.Fatal(err)
		}
		if applied.Start != c.start || applied.Days != c.days {
			t.Errorf("%s: got %s (%d days), want %s (%d)", c.name, applied.Start, applied.Days, c.start, c.days)
		}
		if c.saved != "" && applied.ReceivedAt != c.saved {
			t.Errorf("%s: received_at %s, want %s", c.name, applied.ReceivedAt, c.saved)
		}
	}
}
