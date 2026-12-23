package application

import (
	"context"
	"strings"

	authdto "business-central-backend/internal/auth/application/dto"
	"business-central-backend/internal/operations/application/dto"
	"business-central-backend/internal/operations/domain"
	"github.com/google/uuid"
)

func (s *Service) ReceiveSerializedStock(ctx context.Context, claims *authdto.Claims, request dto.SerializedReceiptRequest) (dto.SerializedReceipt, error) {
	if _, err := uuid.Parse(request.VariantID); err != nil {
		return dto.SerializedReceipt{}, invalid("A valid product variant is required.")
	}
	if _, err := uuid.Parse(request.DestinationLocationID); err != nil {
		return dto.SerializedReceipt{}, invalid("A valid shop location is required.")
	}
	request.UnitCost, request.EventKey = strings.TrimSpace(request.UnitCost), strings.TrimSpace(request.EventKey)
	units := make([]domain.SerializedUnit, len(request.Units))
	for index := range request.Units {
		unit := &request.Units[index]
		unit.AssetTag, unit.SerialNumber, unit.Barcode = strings.TrimSpace(unit.AssetTag), strings.TrimSpace(unit.SerialNumber), strings.TrimSpace(unit.Barcode)
		if unit.AssetTag == "" {
			unit.AssetTag = unit.SerialNumber
		}
		if unit.Barcode == "" {
			unit.Barcode = unit.AssetTag
		}
		units[index] = domain.SerializedUnit{AssetTag: unit.AssetTag, SerialNumber: unit.SerialNumber, Barcode: unit.Barcode}
	}
	if err := domain.ValidateSerializedReceipt(request.UnitCost, request.EventKey, request.TrackSerials, units); err != nil {
		return dto.SerializedReceipt{}, invalid(err.Error())
	}
	return s.Repository.ReceiveSerializedStock(ctx, claims, request)
}
