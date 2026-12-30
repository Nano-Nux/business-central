package http

import (
	"strings"

	"business-central-backend/internal/app"
	"github.com/gofiber/fiber/v3"
)

// hideCosts removes purchase costs and profit from every JSON answer for users
// without reports.read. It sits in front of all protected routes so that a new
// endpoint cannot forget it. Repair and service routes are left alone: there
// total_cost is the customer's price.
func (api *API) hideCosts(c fiber.Ctx) error {
	if err := c.Next(); err != nil {
		return err
	}
	path := strings.TrimPrefix(c.Path(), "/api/v1")
	// Each answer inside a batch already passed through here on its own path.
	if path == "/batch" || strings.HasPrefix(path, "/repairs") || strings.HasPrefix(path, "/services") || api.claims(c) == nil || api.claims(c).PlatformAdmin {
		return nil
	}
	if !strings.HasPrefix(string(c.Response().Header.ContentType()), fiber.MIMEApplicationJSON) || c.Response().IsBodyStream() {
		return nil
	}
	body := c.Response().Body()
	if !app.MentionsCosts(body) {
		return nil
	}
	// Decoding a long list is slow, so it is only done for users who need it.
	allowed, err := api.auth.HasPermission(c.Context(), api.claims(c), "reports.read")
	if err != nil {
		return app.Internal(err)
	}
	if allowed {
		return nil
	}
	stripped, err := app.WithoutCosts(body)
	if err != nil {
		return app.Internal(err)
	}
	if len(stripped) != len(body) {
		c.Response().SetBody(stripped)
	}
	return nil
}
