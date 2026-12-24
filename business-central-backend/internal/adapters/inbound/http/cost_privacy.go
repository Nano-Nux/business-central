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
	if strings.HasPrefix(path, "/repairs") || strings.HasPrefix(path, "/services") || api.claims(c) == nil || api.claims(c).PlatformAdmin {
		return nil
	}
	if !strings.HasPrefix(string(c.Response().Header.ContentType()), fiber.MIMEApplicationJSON) || c.Response().IsBodyStream() {
		return nil
	}
	body := c.Response().Body()
	stripped, err := app.WithoutCosts(body)
	if err != nil {
		return app.Internal(err)
	}
	if len(stripped) == len(body) {
		return nil
	}
	allowed, err := api.auth.HasPermission(c.Context(), api.claims(c), "reports.read")
	if err != nil {
		return app.Internal(err)
	}
	if !allowed {
		c.Response().SetBody(stripped)
	}
	return nil
}
