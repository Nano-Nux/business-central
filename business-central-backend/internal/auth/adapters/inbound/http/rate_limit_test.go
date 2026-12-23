package http

import (
	"errors"
	nethttp "net/http"
	"net/http/httptest"
	"strings"
	"testing"

	apperrors "business-central-backend/internal/app"
	"github.com/gofiber/fiber/v3"
)

func TestLoginIsRateLimitedPerClientIP(t *testing.T) {
	app := fiber.New(fiber.Config{
		ErrorHandler: func(c fiber.Ctx, err error) error {
			var appErr *apperrors.Error
			if errors.As(err, &appErr) {
				return c.SendStatus(appErr.Status)
			}
			return c.SendStatus(fiber.StatusInternalServerError)
		},
		TrustProxy: true,
		// app.Test connects from 0.0.0.0; production trusts loopback nginx instead.
		TrustProxyConfig: fiber.TrustProxyConfig{Proxies: []string{"0.0.0.0"}},
		ProxyHeader:      "X-Real-IP",
	})
	h := (&Handler{}).WithRateLimit(2)
	app.Post(LoginRoute, h.authLimit(h.rateLimitPerMinute), func(c fiber.Ctx) error { return c.SendStatus(fiber.StatusNoContent) })

	attempt := func(ip string) int {
		req := httptest.NewRequest(nethttp.MethodPost, LoginRoute, strings.NewReader("{}"))
		req.Header.Set("X-Real-IP", ip)
		res, err := app.Test(req)
		if err != nil {
			t.Fatal(err)
		}
		return res.StatusCode
	}
	for i := 0; i < 2; i++ {
		if got := attempt("203.0.113.10"); got != fiber.StatusNoContent {
			t.Fatalf("attempt %d: got %d", i, got)
		}
	}
	if got := attempt("203.0.113.10"); got != fiber.StatusTooManyRequests {
		t.Fatalf("third attempt should be limited, got %d", got)
	}
	if got := attempt("198.51.100.7"); got != fiber.StatusNoContent {
		t.Fatalf("a different client must not share the limit, got %d", got)
	}
}

func TestZeroRateLimitDisablesLimiter(t *testing.T) {
	app := fiber.New()
	h := (&Handler{}).WithRateLimit(0)
	app.Post(LoginRoute, h.authLimit(h.rateLimitPerMinute), func(c fiber.Ctx) error { return c.SendStatus(fiber.StatusNoContent) })
	for i := 0; i < 50; i++ {
		res, err := app.Test(httptest.NewRequest(nethttp.MethodPost, LoginRoute, nil))
		if err != nil || res.StatusCode != fiber.StatusNoContent {
			t.Fatalf("attempt %d limited unexpectedly", i)
		}
	}
}
