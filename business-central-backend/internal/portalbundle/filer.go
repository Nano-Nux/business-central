// Package portalbundle reads the in-app update from the SeaweedFS filer, for
// hosts such as Render whose own disk is erased on every restart.
//
// The portal's publish:mobile script stores the archive as small parts, because
// the filer proxy limits a request to 1 MB, and writes latest.json last:
//
//	/portal-updates/latest.json
//	/portal-updates/<sha256>/<part number>
package portalbundle

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	root         = "/portal-updates/"
	maxPartBytes = 1 << 20
	maxParts     = 200
	partAttempts = 3
	// Every app asks at launch. Failures are retried sooner.
	keepFor        = time.Minute
	keepFailureFor = 10 * time.Second
)

var (
	// ErrNotPublished means the filer answered and holds no update.
	ErrNotPublished = errors.New("no portal update is published")
	sha256Pattern   = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

// Release is the content of latest.json.
type Release struct {
	Version     string    `json:"version"`
	Release     string    `json:"release"`
	BuiltAt     int64     `json:"built_at"`
	NativeAPI   int       `json:"native_api"`
	Notes       string    `json:"notes"`
	SHA256      string    `json:"sha256"`
	SizeBytes   int64     `json:"size_bytes"`
	Parts       int       `json:"parts"`
	PublishedAt time.Time `json:"published_at"`
}

type Filer struct {
	url           string
	authorization string
	client        *http.Client

	mu        sync.Mutex
	latest    Release
	latestErr error
	expires   time.Time
}

func NewFiler(url, authorization string) *Filer {
	return &Filer{
		url:           strings.TrimRight(url, "/"),
		authorization: strings.TrimSpace(authorization),
		// The app waits 30 seconds for an answer.
		client: &http.Client{Timeout: 20 * time.Second},
	}
}

// Latest describes the published update, or returns ErrNotPublished.
func (f *Filer) Latest() (Release, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if time.Now().Before(f.expires) {
		return f.latest, f.latestErr
	}
	f.latest, f.latestErr = f.readLatest()
	keep := keepFor
	if f.latestErr != nil && !errors.Is(f.latestErr, ErrNotPublished) {
		keep = keepFailureFor
		log.Printf("portal update: %v", f.latestErr)
	}
	f.expires = time.Now().Add(keep)
	return f.latest, f.latestErr
}

func (f *Filer) readLatest() (Release, error) {
	var release Release
	body, err := f.get(context.Background(), "latest.json")
	if err != nil {
		return release, err
	}
	if err := json.Unmarshal(body, &release); err != nil {
		return Release{}, fmt.Errorf("read latest.json: %w", err)
	}
	if release.Version == "" || !sha256Pattern.MatchString(release.SHA256) || release.SizeBytes <= 0 ||
		release.Parts < 1 || release.Parts > maxParts {
		return Release{}, errors.New("latest.json is not valid")
	}
	return release, nil
}

// Open streams the archive. The first part is read before returning, so a missing
// file or unreachable filer is reported instead of a broken download.
// The app verifies the SHA-256 of the whole archive.
func (f *Filer) Open(release Release) (io.ReadCloser, error) {
	ctx, cancel := context.WithCancel(context.Background())
	stream := &partStream{filer: f, release: release, ctx: ctx, cancel: cancel}
	if err := stream.next(); err != nil {
		cancel()
		return nil, err
	}
	return stream, nil
}

type partStream struct {
	filer   *Filer
	release Release
	ctx     context.Context
	cancel  context.CancelFunc
	part    int
	current bytes.Reader
}

func (s *partStream) next() error {
	name := s.release.SHA256 + "/" + strconv.Itoa(s.part)
	var err error
	for attempt := 1; attempt <= partAttempts; attempt++ {
		var body []byte
		if body, err = s.filer.get(s.ctx, name); err == nil {
			s.current.Reset(body)
			s.part++
			return nil
		}
		if s.ctx.Err() != nil || errors.Is(err, ErrNotPublished) {
			break
		}
	}
	return fmt.Errorf("read part %d: %w", s.part, err)
}

func (s *partStream) Read(target []byte) (int, error) {
	for s.current.Len() == 0 {
		if s.part >= s.release.Parts {
			return 0, io.EOF
		}
		if err := s.next(); err != nil {
			log.Printf("portal update: %v", err)
			return 0, err
		}
	}
	return s.current.Read(target)
}

func (s *partStream) Close() error {
	s.cancel()
	return nil
}

func (f *Filer) get(ctx context.Context, name string) ([]byte, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, f.url+root+name, nil)
	if err != nil {
		return nil, err
	}
	if f.authorization != "" {
		request.Header.Set("Authorization", f.authorization)
	}
	response, err := f.client.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusNotFound {
		return nil, ErrNotPublished
	}
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("filer returned %s for %s", response.Status, name)
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, maxPartBytes+1))
	if err != nil {
		return nil, err
	}
	if len(body) > maxPartBytes {
		return nil, fmt.Errorf("%s is larger than expected", name)
	}
	return body, nil
}
