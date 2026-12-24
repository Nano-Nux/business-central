package http

import (
	"context"
	"io"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/gofiber/fiber/v3"

	authdto "business-central-backend/internal/auth/application/dto"
	"business-central-backend/internal/backup/domain"
	backupinbound "business-central-backend/internal/backup/ports/inbound"
)

type storedBackup struct {
	backupinbound.BackupService
	path string
}

func (s storedBackup) GetLatestBackup(context.Context, string) (*domain.MerchantBackup, io.ReadCloser, error) {
	file, err := os.Open(s.path)
	return &domain.MerchantBackup{ID: "b1"}, file, err
}

// The body is written after the handler returns, so the handler must not close
// the file itself.
func TestDownloadSendsTheWholeFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "backup")
	if err := os.WriteFile(path, []byte("merchant data"), 0o600); err != nil {
		t.Fatal(err)
	}
	server := fiber.New()
	server.Use(func(c fiber.Ctx) error {
		c.Locals("claims", &authdto.Claims{PlatformAdmin: true})
		return c.Next()
	})
	NewHandler(storedBackup{path: path}, nil).RegisterRoutes(server)
	response, err := server.Test(httptest.NewRequest("GET", "/merchants/m1/backups/latest", nil))
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)
	if err != nil || response.StatusCode != 200 || string(body) != "merchant data" {
		t.Fatalf("status=%d body=%q err=%v", response.StatusCode, body, err)
	}
}
