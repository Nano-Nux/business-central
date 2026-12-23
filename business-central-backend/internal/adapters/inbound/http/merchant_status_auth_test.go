package http

import (
	"context"
	"io"
	"net/http/httptest"
	"strings"
	"testing"

	"business-central-backend/internal/app"
	authdto "business-central-backend/internal/auth/application/dto"
	authinbound "business-central-backend/internal/auth/ports/inbound"
)

type merchantStatusAuth struct{ authinbound.Authentication }

func (merchantStatusAuth) ParseAccessToken(token string) (*authdto.Claims, *app.Error) {
	if token != "active" && token != "suspended" && token != "inactive-user" {
		return nil, app.NewError("UNAUTHENTICATED", "Authentication is required.", 401)
	}
	return &authdto.Claims{IdentityID: token, MerchantID: "own-merchant"}, nil
}
func (merchantStatusAuth) ValidateSession(_ context.Context, c *authdto.Claims) error {
	if c.IdentityID != "active" {
		return app.NewError("UNAUTHENTICATED", "Authentication is required.", 401)
	}
	return nil
}
func (merchantStatusAuth) ValidateMerchantStatusSession(_ context.Context, c *authdto.Claims) error {
	if c.IdentityID == "inactive-user" {
		return app.NewError("UNAUTHENTICATED", "Authentication is required.", 401)
	}
	return nil
}
func (merchantStatusAuth) GetMerchant(_ context.Context, c *authdto.Claims) (authdto.Merchant, error) {
	return authdto.Merchant{ID: c.MerchantID, Name: "Own merchant", IsActive: c.IdentityID == "active"}, nil
}
func TestMerchantStatusUsesNarrowSessionPolicy(t *testing.T) {
	a := New(nil, Dependencies{Authentication: merchantStatusAuth{}}).App()
	for _, tc := range []struct {
		path, token string
		status      int
		body        string
	}{
		{"/api/v1/merchants/me/status", "suspended", 200, `"status":"SUSPENDED"`},
		{"/api/v1/merchants/me/status", "active", 200, `"status":"ACTIVE"`},
		{"/api/v1/merchants/me/status", "inactive-user", 401, ""},
		{"/api/v1/merchants/me/status", "expired", 401, ""},
		{"/api/v1/merchants/me/status", "invalid", 401, ""},
		{"/api/v1/merchants/me/status", "", 401, ""},
		{"/api/v1/auth/me", "suspended", 401, ""},
	} {
		req := httptest.NewRequest("GET", tc.path, nil)
		if tc.token != "" {
			req.Header.Set("Authorization", "Bearer "+tc.token)
		}
		req.Header.Set("X-Merchant-ID", "11111111-1111-4111-8111-111111111111")
		res, err := a.Test(req)
		if err != nil {
			t.Fatal(err)
		}
		body, err := io.ReadAll(res.Body)
		res.Body.Close()
		if err != nil {
			t.Fatal(err)
		}
		if res.StatusCode != tc.status || !strings.Contains(string(body), tc.body) {
			t.Fatalf("%s %s: status %d body %s", tc.path, tc.token, res.StatusCode, body)
		}
		if tc.body != "" && !strings.Contains(string(body), `"merchant_id":"own-merchant"`) {
			t.Fatalf("merchant scope changed: %s", body)
		}
	}
}
