package database

import (
	"errors"
	"strings"

	"business-central-backend/internal/app"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// APIError converts a repository error into a client-safe API error. Database
// text (table, column and constraint names) is kept only as the internal cause,
// which the request log records.
func APIError(err error) error {
	if err == nil {
		return nil
	}
	var apiErr *app.Error
	if errors.As(err, &apiErr) {
		return apiErr
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return withCause("NOT_FOUND", "The requested record was not found.", 404, err)
	}
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) {
		return app.Internal(err)
	}
	switch pgErr.Code {
	case "P0001":
		if strings.Contains(pgErr.Message, "Inventory cannot become negative") || strings.Contains(strings.ToLower(pgErr.Message), "insufficient") {
			return withCause("INSUFFICIENT_STOCK", "There is not enough stock for this item at this shop.", 409, err)
		}
		// Messages raised by the schema's own business-rule triggers.
		return withCause("CONFLICT", pgErr.Message, 409, err)
	case "23505":
		return withCause("CONFLICT", "The requested resource conflicts with an existing record.", 409, err)
	case "23503", "23001":
		return withCause("CONFLICT", "This record is linked to another record that is missing or still in use.", 409, err)
	case "23514", "23502", "22P02", "22003", "22001", "22007", "22008":
		return withCause("VALIDATION_ERROR", "One or more values are not valid.", 400, err)
	case "42501":
		return withCause("FORBIDDEN", "You do not have permission to perform this action.", 403, err)
	case "40001", "40P01", "55P03":
		return withCause("CONFLICT", "Another change was being saved at the same time. Please try again.", 409, err)
	}
	return app.Internal(err)
}

func withCause(code, message string, status int, cause error) *app.Error {
	return &app.Error{Code: code, Message: message, Status: status, Internal: cause}
}
