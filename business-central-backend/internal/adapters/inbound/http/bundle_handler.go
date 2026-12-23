package http

import (
	"archive/zip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sync"
	"time"

	"business-central-backend/internal/portalbundle"
	"github.com/gofiber/fiber/v3"
)

type BundleHandler struct {
	bundlesDir string
	remote     *portalbundle.Filer

	mu     sync.Mutex
	cached *bundleInfo
}

// bundleManifest is written into the archive by the portal's build:mobile.
type bundleManifest struct {
	Version   string `json:"version"`
	Release   string `json:"release"`
	BuiltAt   int64  `json:"built_at"`
	NativeAPI int    `json:"native_api"`
	Notes     string `json:"notes"`
}

type bundleInfo struct {
	manifest bundleManifest
	sha256   string
	size     int64
	modTime  time.Time
}

// NewBundleHandler offers portal_bundle.zip from bundlesDir. Without that file it
// offers the update published to remote, which may be nil.
func NewBundleHandler(bundlesDir string, remote *portalbundle.Filer) *BundleHandler {
	if bundlesDir == "" {
		bundlesDir = "./data/bundles"
	}
	_ = os.MkdirAll(bundlesDir, 0755)
	return &BundleHandler{bundlesDir: bundlesDir, remote: remote}
}

func (b *BundleHandler) RegisterRoutes(r fiber.Router) {
	r.Get("/portal-bundle/version", b.getVersion)
	r.Get("/portal-bundle/download", b.downloadBundle)
}

func (b *BundleHandler) getVersion(c fiber.Ctx) error {
	bundlePath := filepath.Join(b.bundlesDir, "portal_bundle.zip")
	info, err := b.inspect(bundlePath)
	if err != nil && b.remote != nil {
		release, remoteErr := b.remote.Latest()
		if remoteErr == nil {
			return c.JSON(map[string]any{
				"data": map[string]any{
					"version":      release.Version,
					"release":      release.Release,
					"built_at":     release.BuiltAt,
					"native_api":   release.NativeAPI,
					"notes":        release.Notes,
					"available":    true,
					"sha256":       release.SHA256,
					"size_bytes":   release.SizeBytes,
					"download_url": "/api/v1/portal-bundle/download",
					"released_at":  release.PublishedAt.UTC(),
				},
			})
		}
		// Not "no update": the app would tell people that they are up to date.
		if !errors.Is(remoteErr, portalbundle.ErrNotPublished) {
			return bundleUnavailable(c)
		}
	}
	if err != nil {
		return c.JSON(map[string]any{
			"data": map[string]any{
				"version":      "1.0.0",
				"available":    false,
				"sha256":       "",
				"size_bytes":   0,
				"download_url": "",
				"released_at":  time.Now().UTC(),
			},
		})
	}

	return c.JSON(map[string]any{
		"data": map[string]any{
			"version":      info.manifest.Version,
			"release":      info.manifest.Release,
			"built_at":     info.manifest.BuiltAt,
			"native_api":   info.manifest.NativeAPI,
			"notes":        info.manifest.Notes,
			"available":    true,
			"sha256":       info.sha256,
			"size_bytes":   info.size,
			"download_url": "/api/v1/portal-bundle/download",
			"released_at":  info.modTime.UTC(),
		},
	})
}

// inspect describes the archive. Every app asks on launch, so the checksum is
// computed once per uploaded file.
func (b *BundleHandler) inspect(path string) (*bundleInfo, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	stat, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if b.cached != nil && b.cached.size == stat.Size() && b.cached.modTime.Equal(stat.ModTime()) {
		return b.cached, nil
	}
	checksum, err := computeFileSHA256(path)
	if err != nil {
		return nil, err
	}
	manifest, err := readBundleManifest(path)
	if err != nil || manifest.Version == "" {
		// Archives without a manifest keep the original version scheme. Apps do
		// not install them, because their contents cannot be verified.
		manifest = bundleManifest{Version: fmt.Sprintf("1.0.%d", stat.ModTime().Unix())}
	}
	b.cached = &bundleInfo{manifest: manifest, sha256: checksum, size: stat.Size(), modTime: stat.ModTime()}
	return b.cached, nil
}

func readBundleManifest(path string) (bundleManifest, error) {
	var manifest bundleManifest
	archive, err := zip.OpenReader(path)
	if err != nil {
		return manifest, err
	}
	defer archive.Close()
	file, err := archive.Open("manifest.json")
	if err != nil {
		return manifest, err
	}
	defer file.Close()
	err = json.NewDecoder(io.LimitReader(file, 1<<20)).Decode(&manifest)
	return manifest, err
}

func (b *BundleHandler) downloadBundle(c fiber.Ctx) error {
	bundlePath := filepath.Join(b.bundlesDir, "portal_bundle.zip")
	if _, err := os.Stat(bundlePath); err != nil {
		if b.remote != nil {
			release, remoteErr := b.remote.Latest()
			if remoteErr == nil {
				var archive io.ReadCloser
				if archive, remoteErr = b.remote.Open(release); remoteErr == nil {
					setBundleHeaders(c)
					return c.SendStream(archive, int(release.SizeBytes))
				}
			}
			if !errors.Is(remoteErr, portalbundle.ErrNotPublished) {
				return bundleUnavailable(c)
			}
		}
		return c.Status(404).JSON(map[string]any{
			"error": map[string]any{"code": "NOT_FOUND", "message": "Portal bundle file not found."},
		})
	}
	setBundleHeaders(c)
	return c.SendFile(bundlePath)
}

func setBundleHeaders(c fiber.Ctx) {
	c.Set("Content-Type", "application/zip")
	c.Set("Content-Disposition", `attachment; filename="portal_bundle.zip"`)
}

func bundleUnavailable(c fiber.Ctx) error {
	return c.Status(503).JSON(map[string]any{
		"error": map[string]any{"code": "BUNDLE_STORAGE_UNAVAILABLE", "message": "The file server is not reachable. Try again later."},
	})
}

func computeFileSHA256(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}
