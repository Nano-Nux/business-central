package http

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"time"

	"business-central-backend/internal/app"
	authdto "business-central-backend/internal/auth/application/dto"
	authinbound "business-central-backend/internal/auth/ports/inbound"
	catalogdto "business-central-backend/internal/catalog/application/dto"
	cataloginbound "business-central-backend/internal/catalog/ports/inbound"
	"business-central-backend/internal/database"
	operationsdto "business-central-backend/internal/operations/application/dto"
	operationsinbound "business-central-backend/internal/operations/ports/inbound"
	posdto "business-central-backend/internal/pos/application/dto"
	posinbound "business-central-backend/internal/pos/ports/inbound"
	"github.com/gofiber/fiber/v3"
)

const sharedPageSize = 500

// sharedCatalog answers in one call what the product, POS and storage screens
// read, so that a device keeps one copy for all of them. Every section comes from
// the same query as its own endpoint and therefore follows the same rules.
type sharedCatalog struct {
	authentication authinbound.Authentication
	catalog        cataloginbound.Catalog
	pos            posinbound.POS
	operations     operationsinbound.Operations
}

type sharedCatalogData struct {
	Fingerprint string                      `json:"fingerprint"`
	NotModified bool                        `json:"not_modified,omitempty"`
	Products    []catalogdto.Product        `json:"products"`
	Variants    []catalogdto.Variant        `json:"variants"`
	POS         []posdto.CatalogItem        `json:"pos"`
	Storage     []operationsdto.StorageItem `json:"storage"`
	Assets      []operationsdto.StockAsset  `json:"assets"`
}

type sharedCatalogMeta struct {
	PageIndex  int `json:"page_index"`
	PageSize   int `json:"page_size"`
	TotalPages int `json:"total_pages"`
}

func (s sharedCatalog) read(c fiber.Ctx) error {
	claims, _ := c.Locals("claims").(*authdto.Claims)
	allowed, err := s.authentication.HasPermission(c.Context(), claims, "tenant.read")
	if err != nil {
		return app.Internal(err)
	}
	if !allowed {
		return app.NewError("FORBIDDEN", "You do not have permission to perform this action.", 403)
	}
	// Costs are removed from the answer later for users without reports.read, so
	// gaining or losing that permission must also count as a change.
	seesCosts, err := s.authentication.HasPermission(c.Context(), claims, "reports.read")
	if err != nil {
		return app.Internal(err)
	}
	shopID, err := app.ShopQuery(c.Query("shop_id"))
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(c.Context(), 30*time.Second)
	defer cancel()
	page := app.ListQuery{PageIndex: app.ParsePageIndex(c.Query("page_index"), c.Query("page")), PageSize: sharedPageSize}
	if size := c.Query("page_size"); size != "" {
		page.PageSize = app.ParsePageSize(size)
	}
	data := sharedCatalogData{}
	totals := [5]int{}
	if data.Products, totals[0], err = s.catalog.ListProductsPage(ctx, claims, shopID, page); err != nil {
		return database.APIError(err)
	}
	if data.Variants, totals[1], err = s.catalog.ListShopVariantsPage(ctx, claims, shopID, page); err != nil {
		return database.APIError(err)
	}
	if data.POS, totals[2], err = s.pos.ListCatalogPage(ctx, claims, shopID, page); err != nil {
		return database.APIError(err)
	}
	if data.Storage, totals[3], err = s.operations.ListStoragePage(ctx, claims, shopID, page); err != nil {
		return database.APIError(err)
	}
	assets, err := s.operations.ListStockAssets(ctx, claims, shopID)
	if err != nil {
		return database.APIError(err)
	}
	totals[4] = len(assets)
	data.Assets = app.Paginate(assets, page, nil).Data
	meta := sharedCatalogMeta{PageIndex: page.PageIndex, PageSize: page.PageSize, TotalPages: 1}
	for _, total := range totals {
		meta.TotalPages = max(meta.TotalPages, (total+page.PageSize-1)/page.PageSize)
	}
	// The fingerprint is made from the answer itself. It therefore also notices
	// changes that no write announces, such as a scheduled price that starts.
	content, err := json.Marshal([]any{data, meta, seesCosts})
	if err != nil {
		return app.Internal(err)
	}
	sum := sha256.Sum256(content)
	data.Fingerprint = hex.EncodeToString(sum[:16])
	if c.Query("fingerprint") == data.Fingerprint {
		return c.JSON(map[string]any{"data": map[string]any{"fingerprint": data.Fingerprint, "not_modified": true}, "meta": meta})
	}
	return c.JSON(map[string]any{"data": data, "meta": meta})
}
