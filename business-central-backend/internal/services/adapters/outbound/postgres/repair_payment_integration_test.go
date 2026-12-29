package postgres

import (
	"context"
	"fmt"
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

// A connection switches a reused statement to a generic plan after five runs.
// Deposits must keep working past that point.
func TestConfiguredDatabaseRepeatedRepairDeposits(t *testing.T) {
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
	name := "repair_payment_test_" + strings.ReplaceAll(uuid.NewString(), "-", "")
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

	claims := &authdto.Claims{MerchantID: uuid.NewString(), IdentityID: uuid.NewString(), MembershipID: uuid.NewString()}
	shop := uuid.NewString()
	for _, statement := range []struct {
		sql  string
		args []any
	}{
		{`INSERT INTO merchants(id,name,slug,default_currency_code) VALUES($1::uuid,'Repairs',$1::text,'USD')`, []any{claims.MerchantID}},
		{`INSERT INTO shops(id,merchant_id,name,code) VALUES($1,$2,'Main','MAIN')`, []any{shop, claims.MerchantID}},
		{`INSERT INTO user_identities(id,email,password_hash) VALUES($1::uuid,$1::text||'@example.test','unused')`, []any{claims.IdentityID}},
		{`INSERT INTO user_memberships(id,merchant_id,identity_id,display_name) VALUES($1,$2,$3,'Owner')`, []any{claims.MembershipID, claims.MerchantID, claims.IdentityID}},
		{`INSERT INTO locations(merchant_id,shop_id,code,name,location_type) VALUES($1,$2,'MAIN','Main','SHOP')`, []any{claims.MerchantID, shop}},
	} {
		if _, err = pool.Exec(ctx, statement.sql, statement.args...); err != nil {
			t.Fatal(err)
		}
	}

	repository := NewRepository(pool)
	for i := range 8 {
		_, err = repository.CreateRepairTicket(ctx, claims, dto.CreateRepairTicketRequest{
			IdempotencyKey: uuid.NewString(), OrderNumber: fmt.Sprintf("R-%d", i), ShopID: shop,
			Device: dto.RepairDeviceRequest{DeviceType: "Phone"}, IssueDescription: "Screen", AdditionalFee: "25",
			PaymentStatus: "DEPOSIT_PAID", DepositAmount: "10", PaymentMethod: "CASH",
		})
		if err != nil {
			t.Fatalf("deposit %d: %v", i+1, err)
		}
	}
}
