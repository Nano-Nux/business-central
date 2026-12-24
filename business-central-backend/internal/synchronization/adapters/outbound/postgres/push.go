package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"

	"business-central-backend/internal/app"
	authdto "business-central-backend/internal/auth/application/dto"
	"business-central-backend/internal/database"
	"business-central-backend/internal/synchronization/application/dto"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// rejection is a business refusal of one operation. Raising it as an error lets
// Push undo everything the operation wrote before the refusal is recorded.
type rejection struct {
	code, message string
	payload       json.RawMessage
}

func (r *rejection) Error() string { return r.code + ": " + r.message }

// deferredChecks are the validations the database otherwise postpones until
// commit, where one invalid operation would undo the whole batch.
const deferredChecks = `trg_order_totals_validate,trg_order_line_totals_validate,trg_purchase_order_totals_validate,trg_purchase_order_line_totals_validate,trg_inventory_movement_completeness,trg_inventory_batch_link_completeness,trg_inventory_serial_link_completeness,trg_inventory_asset_link_completeness,trg_journal_balance,trg_journal_entry_balance`

// Push applies each operation in its own savepoint. A refused or failing
// operation gets its own REJECTED result and never blocks the others; only a
// temporary problem, such as a lost connection, makes the device retry the batch.
func (r *Repository) Push(ctx context.Context, claims *authdto.Claims, request dto.PushRequest) (dto.PushResponse, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return dto.PushResponse{}, err
	}
	defer tx.Rollback(ctx)
	if err := setContext(ctx, tx, claims); err != nil {
		return dto.PushResponse{}, err
	}
	deviceID, err := sessionDevice(ctx, tx, claims, request.SessionID)
	if err != nil {
		return dto.PushResponse{}, err
	}
	results := make([]dto.OperationResult, 0, len(request.Operations))
	for _, operation := range request.Operations {
		result, operationErr := r.pushOperation(ctx, tx, claims, deviceID, request.SessionID, operation)
		if operationErr != nil {
			return dto.PushResponse{}, operationErr
		}
		results = append(results, result)
	}
	if _, err := tx.Exec(ctx, `UPDATE sync_devices SET last_seen_at=now() WHERE merchant_id=$1::uuid AND id=$2::uuid`, claims.MerchantID, deviceID); err != nil {
		return dto.PushResponse{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return dto.PushResponse{}, err
	}
	return dto.PushResponse{Results: results}, nil
}

func (r *Repository) pushOperation(ctx context.Context, tx pgx.Tx, claims *authdto.Claims, deviceID, sessionID string, operation dto.Operation) (dto.OperationResult, error) {
	savepoint, err := tx.Begin(ctx)
	if err != nil {
		return dto.OperationResult{}, err
	}
	result, operationErr := r.applyOperation(ctx, savepoint, claims, deviceID, sessionID, operation)
	if operationErr == nil {
		_, operationErr = savepoint.Exec(ctx, `SET CONSTRAINTS `+deferredChecks+` IMMEDIATE`)
	}
	if operationErr == nil {
		_, operationErr = savepoint.Exec(ctx, `SET CONSTRAINTS `+deferredChecks+` DEFERRED`)
	}
	if operationErr == nil {
		return result, savepoint.Commit(ctx)
	}
	if temporary(ctx, operationErr) {
		return dto.OperationResult{}, operationErr
	}
	if err := savepoint.Rollback(ctx); err != nil {
		return dto.OperationResult{}, err
	}

	var refused *rejection
	if errors.As(operationErr, &refused) {
		return recordRejection(ctx, tx, claims, deviceID, sessionID, operation, refused)
	}
	apiErr := database.APIError(operationErr)
	var public *app.Error
	if errors.As(apiErr, &public) && public.Status < 500 {
		if public.Code == "PAYLOAD_HASH_MISMATCH" || public.Code == "IDEMPOTENCY_KEY_REUSED" {
			// The stored operation belongs to other content and must stay as it is.
			return dto.OperationResult{ClientOperationID: operation.ClientOperationID, Status: "REJECTED", Code: public.Code, Message: public.Message}, nil
		}
		return recordRejection(ctx, tx, claims, deviceID, sessionID, operation, &rejection{code: public.Code, message: public.Message})
	}
	slog.ErrorContext(ctx, "synchronization operation failed", "merchant_id", claims.MerchantID, "entity_type", operation.EntityType, "client_operation_id", operation.ClientOperationID, "error", operationErr)
	return dto.OperationResult{ClientOperationID: operation.ClientOperationID, Status: "REJECTED", Code: "OPERATION_FAILED", Message: "The server could not save this item. Please try it again, or contact support if it keeps failing."}, nil
}

// temporary reports problems that the same operation is expected to survive on
// a later attempt.
func temporary(ctx context.Context, err error) bool {
	if ctx.Err() != nil || errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	var dbErr *pgconn.PgError
	if errors.As(err, &dbErr) {
		switch dbErr.Code {
		case "40001", "40P01", "55P03":
			return true
		}
		return strings.HasPrefix(dbErr.Code, "08") || strings.HasPrefix(dbErr.Code, "53") || strings.HasPrefix(dbErr.Code, "57")
	}
	var connectErr *pgconn.ConnectError
	return errors.As(err, &connectErr) || pgconn.SafeToRetry(err)
}

func insertRejected(_ context.Context, _ pgx.Tx, _ *authdto.Claims, _, _ string, operation dto.Operation, code, message string) (dto.OperationResult, error) {
	return dto.OperationResult{ClientOperationID: operation.ClientOperationID}, &rejection{code: code, message: message}
}

func insertRejectedWithPayload(_ context.Context, _ pgx.Tx, _ *authdto.Claims, _, _ string, operation dto.Operation, code, message string, serverPayload json.RawMessage) (dto.OperationResult, error) {
	return dto.OperationResult{ClientOperationID: operation.ClientOperationID}, &rejection{code: code, message: message, payload: serverPayload}
}

// archiveRejected keeps an earlier refusal in the history under another name,
// so that the device can send the same operation again after a correction.
func archiveRejected(ctx context.Context, tx pgx.Tx, merchantID, deviceID, clientOperationID string) error {
	_, err := tx.Exec(ctx, `UPDATE sync_operations SET client_operation_id=left(client_operation_id,200)||':rejected:'||id::text
		WHERE merchant_id=$1::uuid AND device_id=$2::uuid AND client_operation_id=$3 AND status='REJECTED'`, merchantID, deviceID, clientOperationID)
	return err
}

func recordRejection(ctx context.Context, tx pgx.Tx, claims *authdto.Claims, deviceID, sessionID string, operation dto.Operation, refused *rejection) (dto.OperationResult, error) {
	if err := archiveRejected(ctx, tx, claims.MerchantID, deviceID, operation.ClientOperationID); err != nil {
		return dto.OperationResult{}, err
	}
	hash, err := canonicalPayloadHash(operation.Payload)
	if err != nil {
		return dto.OperationResult{ClientOperationID: operation.ClientOperationID, Status: "REJECTED", Code: refused.code, Message: refused.message}, nil
	}
	var serverID string
	var sequence int64
	if err := tx.QueryRow(ctx, `
		INSERT INTO sync_operations(merchant_id,device_id,session_id,client_operation_id,entity_type,entity_id,operation_type,base_version,payload_hash,dependency_client_operation_id,status,payload,result_payload)
		VALUES($1::uuid,$2::uuid,$3::uuid,$4,$5,$6::uuid,$7,$8,$9,$10,'REJECTED',$11::jsonb,$12::jsonb)
		RETURNING id,server_sequence`, claims.MerchantID, deviceID, sessionID, operation.ClientOperationID, operation.EntityType, operation.EntityID, operation.OperationType, operation.BaseVersion, hash, nilIfEmpty(operation.DependencyOperationID), operation.Payload, refused.payload).Scan(&serverID, &sequence); err != nil {
		return dto.OperationResult{}, err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO sync_logs(merchant_id,device_id,operation_id,level,message,details) VALUES($1::uuid,$2::uuid,$3::uuid,'WARN',$4,jsonb_build_object('code',$5::text))`, claims.MerchantID, deviceID, serverID, refused.message, refused.code); err != nil {
		return dto.OperationResult{}, err
	}
	return dto.OperationResult{ClientOperationID: operation.ClientOperationID, ServerOperationID: serverID, Status: "REJECTED", Code: refused.code, Message: refused.message, ServerSequence: &sequence, ServerPayload: refused.payload}, nil
}
