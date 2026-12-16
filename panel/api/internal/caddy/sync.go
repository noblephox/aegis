package caddy

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/noblephox/aegis/panel/api/internal/store"
)

const (
	PanelSnippetFile    = "00-panel.caddy"
	ProjectsSnippetFile = "10-projects.caddy"
)

// Syncer serializes atomic writes of panel-managed Caddyfile snippets and reloads Caddy via its Admin API.
type Syncer struct {
	Client        *Client
	CaddyfilePath string
	PanelDir      string
	Opts          RenderOptions
	SkipReload    bool

	mu sync.Mutex
}

// SnapshotOpts returns a race-free copy of the current RenderOptions.
func (s *Syncer) SnapshotOpts() RenderOptions {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.Opts
}

// SetHeaderPrefix updates Opts.HeaderPrefix under Syncer.mu and returns true if it changed.
func (s *Syncer) SetHeaderPrefix(prefix string) bool {
	p := strings.TrimSpace(prefix)
	if p == "" {
		p = "X-Aegis"
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.Opts.HeaderPrefix == p {
		return false
	}
	s.Opts.HeaderPrefix = p
	return true
}

// Apply writes `00-panel.caddy` and `10-projects.caddy` atomically and reloads Caddy.
// If Caddy rejects the config, the previous snippet files are restored immediately.
func (s *Syncer) Apply(ctx context.Context, projects []store.Project) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.applyLocked(ctx, projects)
}

// ApplyFromStore acquires Syncer.mu and reads the latest projects from st inside the lock
// so concurrent reloads or project mutations can never overwrite newer state with stale snapshots.
func (s *Syncer) ApplyFromStore(ctx context.Context, st *store.Store) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	projects, err := st.ListProjects(ctx)
	if err != nil {
		return err
	}
	return s.applyLocked(ctx, projects)
}

func (s *Syncer) applyLocked(ctx context.Context, projects []store.Project) error {
	if err := os.MkdirAll(s.PanelDir, 0o770); err != nil {
		return fmt.Errorf("ensure caddy panel dir %q: %w", s.PanelDir, err)
	}

	panelPath := filepath.Join(s.PanelDir, PanelSnippetFile)
	projectsPath := filepath.Join(s.PanelDir, ProjectsSnippetFile)

	prevPanel, prevPanelExists, err := readIfExists(panelPath)
	if err != nil {
		return fmt.Errorf("backup %s: %w", PanelSnippetFile, err)
	}
	prevProjects, prevProjectsExists, err := readIfExists(projectsPath)
	if err != nil {
		return fmt.Errorf("backup %s: %w", ProjectsSnippetFile, err)
	}

	newPanel := []byte(RenderPanelSite(s.Opts))
	newProjects := []byte(RenderProjectsFile(projects, s.Opts))

	// Write with 0640 (not world-readable; readable by root & caddy group).
	if err := writeFileAtomic(panelPath, newPanel, 0o640); err != nil {
		return fmt.Errorf("write %s: %w", PanelSnippetFile, err)
	}
	if err := writeFileAtomic(projectsPath, newProjects, 0o640); err != nil {
		restoreFile(panelPath, prevPanel, prevPanelExists)
		return fmt.Errorf("write %s: %w", ProjectsSnippetFile, err)
	}

	if s.SkipReload {
		return nil
	}

	caddyfileBytes, err := os.ReadFile(s.CaddyfilePath)
	if err != nil {
		restoreFile(panelPath, prevPanel, prevPanelExists)
		restoreFile(projectsPath, prevProjects, prevProjectsExists)
		return fmt.Errorf("read %q: %w", s.CaddyfilePath, err)
	}

	if err := s.Client.LoadCaddyfile(ctx, caddyfileBytes); err != nil {
		// Roll back snippet files on disk so next restart/reload never picks up broken config.
		restoreFile(panelPath, prevPanel, prevPanelExists)
		restoreFile(projectsPath, prevProjects, prevProjectsExists)
		return err
	}

	return nil
}

func readIfExists(path string) ([]byte, bool, error) {
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	return b, true, nil
}

func restoreFile(path string, data []byte, existed bool) {
	if !existed {
		_ = os.Remove(path)
		return
	}
	_ = writeFileAtomic(path, data, 0o640)
}

func writeFileAtomic(path string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, ".aegis-*.tmp")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()
	if err := tmp.Chmod(perm); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpName, path); err != nil {
		return err
	}
	cleanup = false
	return nil
}
