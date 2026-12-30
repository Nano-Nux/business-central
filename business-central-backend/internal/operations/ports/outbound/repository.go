package outbound

import (
	"context"

	"business-central-backend/internal/app"
	authdto "business-central-backend/internal/auth/application/dto"
	operationsdto "business-central-backend/internal/operations/application/dto"
)

// Repository is the pricing, promotion, and inventory persistence port.
type Repository interface {
	ReceiveSerializedStock(context.Context, *authdto.Claims, operationsdto.SerializedReceiptRequest) (operationsdto.SerializedReceipt, error)
	ListPaymentTypeCategories(context.Context) ([]operationsdto.PaymentTypeCategory, error)
	ListPaymentTypes(context.Context, *authdto.Claims, bool) ([]operationsdto.PaymentType, error)
	CreatePaymentType(context.Context, *authdto.Claims, operationsdto.PaymentTypeRequest) (operationsdto.PaymentType, error)
	UpdatePaymentType(context.Context, *authdto.Claims, string, operationsdto.PaymentTypeRequest) (operationsdto.PaymentType, error)
	DeletePaymentType(context.Context, *authdto.Claims, string) error
	ListPriceLists(context.Context, *authdto.Claims) ([]operationsdto.PriceList, error)
	CreatePriceList(context.Context, *authdto.Claims, operationsdto.PriceListRequest) (operationsdto.PriceList, error)
	UpdatePriceList(context.Context, *authdto.Claims, string, operationsdto.PriceListRequest) (operationsdto.PriceList, error)
	DeletePriceList(context.Context, *authdto.Claims, string) error
	ListPrices(context.Context, *authdto.Claims, string, string) ([]operationsdto.ProductPrice, error)
	ListPricesPage(context.Context, *authdto.Claims, string, string, app.ListQuery) ([]operationsdto.ProductPrice, int, error)
	UpsertPrice(context.Context, *authdto.Claims, operationsdto.ProductPriceRequest) (operationsdto.ProductPrice, error)
	DeletePrice(context.Context, *authdto.Claims, operationsdto.ProductPriceRequest) error
	ListPromotions(context.Context, *authdto.Claims) ([]operationsdto.Promotion, error)
	CreatePromotion(context.Context, *authdto.Claims, operationsdto.PromotionRequest) (operationsdto.Promotion, error)
	UpdatePromotion(context.Context, *authdto.Claims, string, operationsdto.PromotionRequest) (operationsdto.Promotion, error)
	DeletePromotion(context.Context, *authdto.Claims, string) error
	CreatePromotionCode(context.Context, *authdto.Claims, operationsdto.PromotionCodeRequest) (operationsdto.PromotionCode, error)
	ListPromotionCodes(context.Context, *authdto.Claims, string) ([]operationsdto.PromotionCode, error)
	DeletePromotionCode(context.Context, *authdto.Claims, string) error
	AssignPromotionProduct(context.Context, *authdto.Claims, operationsdto.PromotionProductRequest) error
	ListPromotionProducts(context.Context, *authdto.Claims, string) ([]operationsdto.PromotionProduct, error)
	RemovePromotionProduct(context.Context, *authdto.Claims, string) error
	ListMovements(ctx context.Context, actor *authdto.Claims, shopID string) ([]operationsdto.Movement, error)
	ListMovementsPage(context.Context, *authdto.Claims, string, app.ListQuery) ([]operationsdto.Movement, int, error)
	ListStockAssets(ctx context.Context, actor *authdto.Claims, shopID string) ([]operationsdto.StockAsset, error)
	ListStorage(ctx context.Context, actor *authdto.Claims, shopID string) ([]operationsdto.StorageItem, error)
	ListStoragePage(context.Context, *authdto.Claims, string, app.ListQuery) ([]operationsdto.StorageItem, int, error)
	GetMovementDetail(context.Context, *authdto.Claims, string) (operationsdto.StockMovementDetail, error)
	GetMovementDetails(context.Context, *authdto.Claims, []string) ([]operationsdto.StockMovementDetail, error)
	ListTransactionHistory(context.Context, *authdto.Claims, app.ListQuery) ([]operationsdto.TransactionHistoryEntry, int, error)
	GetTransactionHistoryDetail(context.Context, *authdto.Claims, string) (operationsdto.TransactionHistoryDetail, error)
	GetTransactionHistoryDetails(context.Context, *authdto.Claims, []string) ([]operationsdto.TransactionHistoryDetail, error)
	ListReceivableLines(context.Context, *authdto.Claims, string) ([]operationsdto.ReceivableLine, error)
	StockIn(context.Context, *authdto.Claims, operationsdto.StockInRequest) (operationsdto.Movement, error)
	StockOut(context.Context, *authdto.Claims, operationsdto.StockOutRequest) (operationsdto.Movement, error)
	ReduceStock(context.Context, *authdto.Claims, operationsdto.StockReductionRequest) (operationsdto.Movement, error)
	ListStockConversionRules(context.Context, *authdto.Claims, string) ([]operationsdto.StockConversionRule, error)
	SaveStockConversionRule(context.Context, *authdto.Claims, operationsdto.StockConversionRuleRequest) (operationsdto.StockConversionRule, error)
	ApplyStockConversion(context.Context, *authdto.Claims, operationsdto.StockConversionRequest) (operationsdto.StockConversion, error)
	PreviewStockConversion(context.Context, *authdto.Claims, operationsdto.StockConversionRequest) (operationsdto.StockConversionPreview, error)
	ListStockConversions(context.Context, *authdto.Claims, string) ([]operationsdto.StockConversion, error)
	ListCustomThemes(context.Context, *authdto.Claims) ([]operationsdto.CustomTheme, error)
	GetCustomTheme(context.Context, *authdto.Claims, string) (operationsdto.CustomTheme, error)
	CreateCustomTheme(context.Context, *authdto.Claims, operationsdto.CustomThemeRequest) (operationsdto.CustomTheme, error)
	UpdateCustomTheme(context.Context, *authdto.Claims, string, operationsdto.CustomThemeRequest) (operationsdto.CustomTheme, error)
	DeleteCustomTheme(context.Context, *authdto.Claims, string) error
}
