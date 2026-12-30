package http

import (
	"encoding/json"
	"net/url"
	"regexp"
	"strings"
	"sync"

	"business-central-backend/internal/app"
	"github.com/gofiber/fiber/v3"
	"github.com/valyala/fasthttp"
)

// batch answers several reads in one round trip: the small lists that forms
// need, and the lists inside one repair ticket. Every item runs as its own
// request through the same routes, so permissions, shop scope and cost hiding
// are exactly those of the single calls.
type batch struct {
	app     *fiber.App
	once    sync.Once
	handler fasthttp.RequestHandler
}

const maxBatchReads = 40

const batchID = `[0-9a-fA-F-]{36}`

var batchable = regexp.MustCompile(`^/(` + strings.Join([]string{
	`catalog/(categories|brands|attributes)`,
	`catalog/attributes/` + batchID + `/options`,
	`units`,
	`unit-conversions`,
	`inventory/locations`,
	`inventory/stock-conversion-rules`,
	`payment-types`,
	`payment-type-categories`,
	`pricing/price-lists`,
	`pricing/price-lists/` + batchID + `/prices`,
	`promotions`,
	`promotions/` + batchID + `/(codes|products)`,
	`shops`,
	`shops/` + batchID + `/deliveries`,
	`customers`,
	`roles`,
	`users`,
	`services/(catalog|categories|prices)`,
	`services/forms/definitions`,
	`services/orders/` + batchID + `(/(items|appointments|notes|billings))?`,
	`repairs/(devices|presets)`,
	`repairs/orders/` + batchID + `(/(work-items|payments|refunds|images|diagnostics|parts|approvals|warranties))?`,
}, "|") + `)$`)

type batchAnswer struct {
	Path   string          `json:"path"`
	Status int             `json:"status"`
	Body   json.RawMessage `json:"body,omitempty"`
}

func (b *batch) read(c fiber.Ctx) error {
	paths := c.RequestCtx().QueryArgs().PeekMulti("get")
	if len(paths) == 0 || len(paths) > maxBatchReads {
		return app.Validation("Ask for between 1 and 40 lists.", nil)
	}
	wanted := make([]string, len(paths))
	for index, raw := range paths {
		wanted[index] = string(raw)
		target, err := url.Parse(wanted[index])
		if err != nil || target.Scheme != "" || target.Host != "" || !batchable.MatchString(target.EscapedPath()) {
			return app.Validation("This read cannot be combined with others.", nil)
		}
	}
	b.once.Do(func() { b.handler = b.app.Handler() })
	answers := make([]batchAnswer, len(wanted))
	for index, path := range wanted {
		var request fasthttp.Request
		request.Header.SetMethod(fiber.MethodGet)
		request.SetRequestURI("/api/v1" + path)
		request.Header.SetHost(string(c.RequestCtx().Host()))
		for _, name := range []string{fiber.HeaderAuthorization, "X-Merchant-ID", "X-Request-ID", "X-Real-IP", fiber.HeaderAccept} {
			if value := c.Get(name); value != "" {
				request.Header.Set(name, value)
			}
		}
		// Init on a new context each time: the router keeps state in it.
		sub := new(fasthttp.RequestCtx)
		sub.Init(&request, c.RequestCtx().RemoteAddr(), nil)
		b.handler(sub)
		answer := batchAnswer{Path: path, Status: sub.Response.StatusCode()}
		if body := sub.Response.Body(); json.Valid(body) {
			answer.Body = append(json.RawMessage(nil), body...)
		}
		answers[index] = answer
	}
	return c.JSON(fiber.Map{"data": answers})
}
