package http

import (
	"context"
	"io"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	authpostgres "business-central-backend/internal/auth/adapters/outbound/postgres"
	authapp "business-central-backend/internal/auth/application"
	authdto "business-central-backend/internal/auth/application/dto"
	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestConfiguredMerchantStatusSession(t *testing.T) {
	if os.Getenv("RUN_DB_TESTS") != "1" {
		t.Skip("set RUN_DB_TESTS=1 with an isolated test database")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	admin, err := pgxpool.New(ctx, os.Getenv("DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close()
	name := "status_test_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	quoted := pgx.Identifier{name}.Sanitize()
	if _, err = admin.Exec(ctx, "CREATE SCHEMA "+quoted); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if _, e := admin.Exec(context.Background(), "DROP SCHEMA "+quoted+" CASCADE"); e != nil {
			t.Errorf("drop schema: %v", e)
		}
	}()
	cfg, err := pgxpool.ParseConfig(os.Getenv("DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	cfg.ConnConfig.RuntimeParams["search_path"] = name + ",public"
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	schema, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "schema.sql"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, string(schema)); err != nil {
		t.Fatal(err)
	}
	exec := func(q string, args ...any) {
		t.Helper()
		if _, e := pool.Exec(ctx, q, args...); e != nil {
			t.Fatal(e)
		}
	}
	identity, merchant, member, role := uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
	exec(`INSERT INTO user_identities(id,email,password_hash) VALUES($1,$1::uuid::text||'@status.test','unused')`, identity)
	exec(`INSERT INTO merchants(id,name,slug,default_currency_code,is_active) VALUES($1,'Status merchant',$1::uuid::text,'USD',false)`, merchant)
	exec(`INSERT INTO user_memberships(id,merchant_id,identity_id,display_name) VALUES($1,$2,$3,'Owner')`, member, merchant, identity)
	exec(`INSERT INTO roles(id,merchant_id,code,name) VALUES($1,$2,'merchant','Merchant')`, role, merchant)
	exec(`INSERT INTO membership_roles(merchant_id,membership_id,role_id) VALUES($1,$2,$3)`, merchant, member, role)
	roleName := pgx.Identifier{"status_app_" + strings.ReplaceAll(uuid.NewString(), "-", "")}.Sanitize()
	exec("CREATE ROLE " + roleName)
	defer func() {
		if _, e := pool.Exec(context.Background(), "DROP OWNED BY "+roleName); e != nil {
			t.Errorf("drop grants: %v", e)
		}
		if _, e := pool.Exec(context.Background(), "DROP ROLE "+roleName); e != nil {
			t.Errorf("drop role: %v", e)
		}
	}()
	exec("GRANT USAGE ON SCHEMA " + quoted + " TO " + roleName)
	exec("GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA " + quoted + " TO " + roleName)
	exec("GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA " + quoted + " TO " + roleName)
	cfg.AfterConnect = func(ctx context.Context, c *pgx.Conn) error { _, e := c.Exec(ctx, "SET ROLE "+roleName); return e }
	restricted, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer restricted.Close()
	secret := []byte("disposable-test-secret")
	service := authapp.NewService(authpostgres.NewRepository(restricted, secret, time.Hour, time.Hour, 4))
	a := New(nil, Dependencies{Authentication: service}).App()
	token := func(exp time.Time) string {
		value, e := jwt.NewWithClaims(jwt.SigningMethodHS256, authdto.Claims{IdentityID: identity, MerchantID: merchant, MembershipID: member, RegisteredClaims: jwt.RegisteredClaims{ExpiresAt: jwt.NewNumericDate(exp)}}).SignedString(secret)
		if e != nil {
			t.Fatal(e)
		}
		return value
	}
	request := func(path, raw string, want int, bodyContains string) {
		t.Helper()
		req := httptest.NewRequest("GET", path, nil)
		req.Header.Set("Authorization", "Bearer "+raw)
		req.Header.Set("X-Merchant-ID", uuid.NewString())
		res, e := a.Test(req)
		if e != nil {
			t.Fatal(e)
		}
		body, e := io.ReadAll(res.Body)
		res.Body.Close()
		if e != nil {
			t.Fatal(e)
		}
		if res.StatusCode != want || !strings.Contains(string(body), bodyContains) {
			t.Fatalf("%s: %d %s", path, res.StatusCode, body)
		}
	}
	good := token(time.Now().Add(time.Hour))
	request("/api/v1/merchants/me/status", good, 200, `"status":"SUSPENDED"`)
	request("/api/v1/auth/me", good, 401, "")
	request("/api/v1/merchants/me/status/", good, 401, "")
	request("/api/v1/merchants/me/status", token(time.Now().Add(-time.Hour)), 401, "")
	request("/api/v1/merchants/me/status", "bad", 401, "")
	exec(`UPDATE user_memberships SET is_active=false WHERE id=$1`, member)
	request("/api/v1/merchants/me/status", good, 401, "")
	exec(`UPDATE user_memberships SET is_active=true WHERE id=$1`, member)
	exec(`UPDATE user_identities SET is_active=false WHERE id=$1`, identity)
	request("/api/v1/merchants/me/status", good, 401, "")
}
