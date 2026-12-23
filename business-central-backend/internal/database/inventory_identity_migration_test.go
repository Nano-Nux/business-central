package database

import (
	"os"
	"path/filepath"
	"testing"
)

func TestInventoryIdentityMigrationMatchesPublishedSQL(t *testing.T) {
	published, err := os.ReadFile(filepath.Join("..", "..", "migrations", "0057_inventory_identity_trigger_scope.sql"))
	if err != nil {
		t.Fatal(err)
	}
	if string(published) != inventoryIdentityTriggerScope {
		t.Fatal("embedded 0057 differs from published migration")
	}
}
