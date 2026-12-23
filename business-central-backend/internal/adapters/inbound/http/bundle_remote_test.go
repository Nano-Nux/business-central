package http_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	adapterhttp "business-central-backend/internal/adapters/inbound/http"
	"business-central-backend/internal/portalbundle"
	"github.com/gofiber/fiber/v3"
)

const remoteToken = "Bearer filer-test-token"

func remoteBundleApp(t *testing.T, dir string, filer http.HandlerFunc) *fiber.App {
	t.Helper()
	server := httptest.NewServer(filer)
	t.Cleanup(server.Close)
	app := fiber.New()
	adapterhttp.NewBundleHandler(dir, portalbundle.NewFiler(server.URL, remoteToken)).RegisterRoutes(app.Group("/api/v1"))
	return app
}

func getBundle(t *testing.T, app *fiber.App, route string) (int, []byte) {
	t.Helper()
	resp, err := app.Test(httptest.NewRequest("GET", "/api/v1/portal-bundle/"+route, nil))
	if err != nil {
		t.Fatal(err)
	}
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	return resp.StatusCode, body
}

func TestBundleHandlerServesUpdateFromFiler(t *testing.T) {
	sha := strings.Repeat("a", 64)
	parts := [][]byte{bytes.Repeat([]byte("x"), 900_000), []byte("the end")}
	size := len(parts[0]) + len(parts[1])
	failures := 1
	dir := t.TempDir()
	app := remoteBundleApp(t, dir, func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != remoteToken {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch r.URL.Path {
		case "/portal-updates/latest.json":
			fmt.Fprintf(w, `{"version":"v2","release":"2.0.0","built_at":100,"native_api":1,"notes":"Faster","sha256":%q,"size_bytes":%d,"parts":2,"published_at":"2026-12-23T00:00:00Z"}`, sha, size)
		case "/portal-updates/" + sha + "/0":
			_, _ = w.Write(parts[0])
		case "/portal-updates/" + sha + "/1":
			if failures > 0 { // One failed part must not break the download.
				failures--
				w.WriteHeader(http.StatusBadGateway)
				return
			}
			_, _ = w.Write(parts[1])
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	})

	status, body := getBundle(t, app, "version")
	var version struct {
		Data map[string]any `json:"data"`
	}
	if err := json.Unmarshal(body, &version); err != nil {
		t.Fatal(err)
	}
	data := version.Data
	if status != 200 || data["available"] != true || data["version"] != "v2" || data["release"] != "2.0.0" ||
		data["sha256"] != sha || data["size_bytes"] != float64(size) || data["native_api"] != float64(1) {
		t.Fatalf("unexpected version %d: %s", status, body)
	}
	status, body = getBundle(t, app, "download")
	if status != 200 || !bytes.Equal(body, bytes.Join(parts, nil)) {
		t.Fatalf("unexpected download: status %d, %d bytes", status, len(body))
	}

	// A file in PORTAL_BUNDLES_DIR takes precedence.
	if err := os.WriteFile(filepath.Join(dir, "portal_bundle.zip"), []byte("local"), 0644); err != nil {
		t.Fatal(err)
	}
	if _, body = getBundle(t, app, "download"); string(body) != "local" {
		t.Fatalf("expected the local bundle, got %d bytes", len(body))
	}
}

func TestBundleHandlerWithoutRemoteUpdate(t *testing.T) {
	for _, test := range []struct{ filer, version, download int }{
		{http.StatusNotFound, 200, 404},
		{http.StatusBadGateway, 503, 503},
		{http.StatusUnauthorized, 503, 503},
	} {
		app := remoteBundleApp(t, t.TempDir(), func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(test.filer) })
		status, body := getBundle(t, app, "version")
		if status != test.version || status == 200 && !strings.Contains(string(body), `"available":false`) {
			t.Errorf("filer %d: version returned %d %s", test.filer, status, body)
		}
		if status, _ = getBundle(t, app, "download"); status != test.download {
			t.Errorf("filer %d: download returned %d", test.filer, status)
		}
	}
}
