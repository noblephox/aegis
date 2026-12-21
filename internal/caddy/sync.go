package caddy

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"

	"github.com/noblephox/aegis/internal/ca"
	"github.com/noblephox/aegis/internal/store"
)

// Syncer renders Aegis-managed Caddyfile snippets and atomically reloads stock Caddy with rollback.
type Syncer struct {
	mu            sync.Mutex
	caddyfilePath string // e.g. /etc/caddy/Caddyfile
	managedDir    string // e.g. /etc/caddy/aegis
	client        *Client
	skipReload    bool // for tests without a live Caddy daemon
}

func NewSyncer(caddyfilePath, managedDir string, client *Client, skipReload bool) *Syncer {
	return &Syncer{
		caddyfilePath: caddyfilePath,
		managedDir:    managedDir,
		client:        client,
		skipReload:    skipReload,
	}
}

// Apply writes 00-sso.caddy and 10-projects.caddy atomically and reloads Caddy.
// If Caddy rejects the new config, previous snippet files are restored immediately.
func (s *Syncer) Apply(ctx context.Context, projects []store.Project, params RenderParams) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	if err := os.MkdirAll(s.managedDir, 0o750); err != nil {
		return fmt.Errorf("create managed caddy dir: %w", err)
	}

	ssoPath := filepath.Join(s.managedDir, "00-sso.caddy")
	projPath := filepath.Join(s.managedDir, "10-projects.caddy")

	prevSSO, prevSSOExists := readFileIfExists(ssoPath)
	prevProj, prevProjExists := readFileIfExists(projPath)

	newSSO := []byte(RenderSSOCaddy(params))
	newProj := []byte(RenderProjectsCaddy(projects, params))

	restore := func() {
		if prevSSOExists {
			_ = ca.WriteFileAtomic(ssoPath, prevSSO, 0o640)
		} else {
			_ = os.Remove(ssoPath)
		}
		if prevProjExists {
			_ = ca.WriteFileAtomic(projPath, prevProj, 0o640)
		} else {
			_ = os.Remove(projPath)
		}
	}

	if err := ca.WriteFileAtomic(ssoPath, newSSO, 0o640); err != nil {
		return fmt.Errorf("write 00-sso.caddy: %w", err)
	}
	if err := ca.WriteFileAtomic(projPath, newProj, 0o640); err != nil {
		restore()
		return fmt.Errorf("write 10-projects.caddy: %w", err)
	}

	if s.skipReload || s.client == nil {
		return nil
	}

	rootCaddyfile, err := os.ReadFile(s.caddyfilePath)
	if err != nil {
		restore()
		return fmt.Errorf("read %s: %w", s.caddyfilePath, err)
	}
	if err := s.client.LoadCaddyfile(ctx, rootCaddyfile); err != nil {
		restore()
		// Best-effort reload of previous good state.
		_ = s.client.LoadCaddyfile(ctx, rootCaddyfile)
		return err
	}
	return nil
}

// Reload reloads Caddy without rewriting snippets (e.g. after updating /var/lib/aegis/ca.pem).
func (s *Syncer) Reload(ctx context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.skipReload || s.client == nil {
		return nil
	}
	rootCaddyfile, err := os.ReadFile(s.caddyfilePath)
	if err != nil {
		return fmt.Errorf("read %s: %w", s.caddyfilePath, err)
	}
	return s.client.ReloadCaddyfile(ctx, rootCaddyfile)
}

func readFileIfExists(path string) ([]byte, bool) {
	b, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, false
		}
		return nil, false
	}
	return b, true
}
