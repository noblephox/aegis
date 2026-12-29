package caddy

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/noblephox/aegis/internal/ca"
	"github.com/noblephox/aegis/internal/store"
)

// Whether Caddy runs what the database asks for.
const (
	StateInStep  = "in_step"
	StateWaiting = "waiting"
)

// SyncState is told in /api/v1/status.
type SyncState struct {
	State  string     `json:"state"`            // "in_step" | "waiting"
	Reason string     `json:"reason,omitempty"` // why it waits
	Since  *time.Time `json:"since,omitempty"`  // since when it waits
}

// Want is what the database asks of Caddy.
type Want struct {
	Projects []store.Project
	Params   RenderParams
	CAPem    []byte // content of Params.CAPemPath; nil leaves that file alone
	Close    bool   // close all open WebSockets, whatever else changes

	// Later are the projects with names that Caddy gets only later, or nil.
	// It is asked now whether it will take them.
	Later []store.Project
}

// Syncer writes the files Aegis manages for Caddy and makes Caddy load them.
type Syncer struct {
	mu            sync.Mutex
	caddyfilePath string // e.g. /etc/caddy/Caddyfile
	managedDir    string // e.g. /etc/caddy/aegis
	client        *Client
	skipReload    bool // for tests without a live Caddy daemon
	hung          bool // the last load got no answer in time

	stateMu sync.Mutex
	state   SyncState
}

func NewSyncer(caddyfilePath, managedDir string, client *Client, skipReload bool) *Syncer {
	s := &Syncer{
		caddyfilePath: caddyfilePath,
		managedDir:    managedDir,
		client:        client,
		skipReload:    skipReload || client == nil,
	}
	if s.skipReload {
		s.setState(nil)
	} else {
		s.setState(errors.New("Aegis has just started"))
	}
	return s
}

// State tells whether Caddy has the present files.
func (s *Syncer) State() SyncState {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	return s.state
}

func (s *Syncer) waiting() bool { return s.State().State == StateWaiting }

func (s *Syncer) setState(err error) {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	if err == nil {
		s.state = SyncState{State: StateInStep}
		return
	}
	since := s.state.Since
	if since == nil {
		now := time.Now().UTC().Truncate(time.Second)
		since = &now
	}
	reason := err.Error()
	var refused *RefusedError
	var unreachable *url.Error
	var fault *faultError
	switch {
	case errors.As(err, &fault):
		reason = fault.advice
	case errors.As(err, &refused):
		reason = "Caddy refuses its config: " + refused.Msg
	case timedOut(err):
		reason = "Caddy hangs: it runs, but does not answer. Restart it: sudo systemctl restart caddy"
	case errors.As(err, &unreachable):
		reason = "Caddy cannot be reached: " + unreachable.Err.Error()
	}
	s.state = SyncState{State: StateWaiting, Reason: reason, Since: since}
}

// managedFile is one file on its way in: the new content waits in next, the
// former one is kept in prev, so putting either in place needs no disk space.
type managedFile struct {
	path    string
	mode    os.FileMode
	data    []byte
	old     []byte
	existed bool
	swapped bool
}

func (f *managedFile) sibling(kind string) string {
	return filepath.Join(filepath.Dir(f.path), "."+filepath.Base(f.path)+"."+kind)
}

func (f *managedFile) clean() {
	_ = os.Remove(f.sibling("next"))
	_ = os.Remove(f.sibling("prev"))
}

type fileSet []*managedFile

// stage prepares the files that differ from what is on disk. After an error
// nothing has changed.
func (s *Syncer) stage(w Want) (fileSet, error) {
	if err := os.MkdirAll(s.managedDir, 0o750); err != nil {
		return nil, fmt.Errorf("create managed caddy dir: %w", err)
	}
	// The portal's site is there while the portal is still waited for, so it
	// can be opened and tried; everything else goes on as without one.
	sso := w.Params
	sso.SSO.Enabled = sso.SSO.Enabled || sso.SSO.State == store.SSOWaiting
	all := fileSet{
		{path: filepath.Join(s.managedDir, "00-sso.caddy"), mode: 0o640, data: []byte(RenderSSOCaddy(sso))},
		{path: filepath.Join(s.managedDir, "10-projects.caddy"), mode: 0o640, data: []byte(RenderProjectsCaddy(w.Projects, w.Params))},
	}
	if w.CAPem != nil {
		all = append(all, &managedFile{path: w.Params.CAPemPath, mode: 0o644, data: w.CAPem})
	}
	var changed fileSet
	for _, f := range all {
		f.clean()
		old, err := os.ReadFile(f.path)
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			changed.clean()
			return nil, err
		}
		f.old, f.existed = old, err == nil
		if f.existed && bytes.Equal(old, f.data) {
			continue
		}
		changed = append(changed, f)
		err = ca.WriteFileAtomic(f.sibling("next"), f.data, f.mode)
		if err == nil && f.existed {
			err = ca.WriteFileAtomic(f.sibling("prev"), old, f.mode)
		}
		if err != nil {
			changed.clean()
			return nil, fmt.Errorf("write %s: %w", filepath.Base(f.path), err)
		}
	}
	return changed, nil
}

func (fs fileSet) clean() {
	for _, f := range fs {
		f.clean()
	}
}

func (fs fileSet) swapIn() error {
	for _, f := range fs {
		if err := os.Rename(f.sibling("next"), f.path); err != nil {
			return errors.Join(err, fs.swapBack())
		}
		f.swapped = true
	}
	return nil
}

func (fs fileSet) swapBack() error {
	var errs []error
	for _, f := range fs {
		if !f.swapped {
			continue
		}
		var err error
		if f.existed {
			err = os.Rename(f.sibling("prev"), f.path)
		} else {
			err = os.Remove(f.path)
		}
		if err != nil {
			errs = append(errs, err)
			continue
		}
		f.swapped = false
	}
	return errors.Join(errs...)
}

// changes reports whether path is one of the changed files. Caddy looks into
// ca.pem only when it is forced to load a config whose text is the same.
func (fs fileSet) changes(path string) bool {
	for _, f := range fs {
		if f.path == path {
			return true
		}
	}
	return false
}

// Applied is a change that Caddy has, or will get as soon as it answers.
type Applied struct {
	s     *Syncer
	files fileSet
}

// Done forgets the former files.
func (a *Applied) Done() { a.files.clean() }

// Undo puts the former files back and makes Caddy load them.
func (a *Applied) Undo(ctx context.Context) error {
	a.s.mu.Lock()
	defer a.s.mu.Unlock()
	err := a.files.swapBack()
	a.files.clean()
	if err == nil {
		err = a.s.load(ctx, true)
	}
	a.s.setState(err)
	return err
}

// loadWait is how long a change waits for Caddy. Clients give up after 30 s,
// and before that they must hear whether it was saved.
var loadWait = 10 * time.Second

// Apply gives Caddy the files of a change. If Caddy refuses them or they
// cannot be written, the former ones are back and nothing has changed. If
// Caddy cannot be reached the new files stay, State says so, and the caller
// has to try again with Sync. Only a new site is not taken then, with
// UncheckedSiteError: a name that the server's own Caddyfile has too would
// keep Caddy from starting, and every site with it.
func (s *Syncer) Apply(ctx context.Context, w Want) (*Applied, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if !s.skipReload {
		if _, err := os.ReadFile(s.caddyfilePath); err != nil {
			return nil, fmt.Errorf("read %s: %w", s.caddyfilePath, err)
		}
	}
	if w.Later != nil && !s.skipReload {
		if err := s.checkLater(ctx, w); err != nil {
			return nil, err
		}
	}
	files, err := s.stage(w)
	if err != nil {
		return nil, err
	}
	if err := files.swapIn(); err != nil {
		for _, f := range files {
			if f.swapped { // could not be put back
				s.setState(err)
			}
		}
		files.clean()
		return nil, err
	}
	force := w.Close || files.changes(w.Params.CAPemPath) || s.waiting()
	loadCtx, cancel := context.WithTimeout(ctx, loadWait)
	defer cancel()
	err = s.load(loadCtx, force)
	var refused *RefusedError
	if sites := files.newSites(); err != nil && !errors.As(err, &refused) && len(sites) > 0 {
		backErr := files.swapBack()
		files.clean()
		s.setState(errors.Join(backErr, err)) // it may still load what it was sent
		return nil, &UncheckedSiteError{Sites: sites, Hangs: s.hung}
	}
	if refused != nil {
		if backErr := files.swapBack(); backErr != nil {
			s.setState(fmt.Errorf("the files of a refused change could not be put back: %w", backErr))
			err = fmt.Errorf("%w (and the former files could not be put back yet: %v; Aegis keeps trying)", err, backErr)
		}
		files.clean()
		return nil, err
	}
	s.setState(err)
	return &Applied{s: s, files: files}, nil
}

// checkLater has Caddy read the files with w.Later in them, without running
// them, and puts the former ones back.
func (s *Syncer) checkLater(ctx context.Context, w Want) error {
	w.Projects = w.Later
	w.CAPem = nil
	files, err := s.stage(w)
	if err != nil {
		return err
	}
	defer files.clean()
	sites := files.newSites()
	if err = files.swapIn(); err == nil {
		var caddyfile []byte
		if caddyfile, err = os.ReadFile(s.caddyfilePath); err == nil {
			adaptCtx, cancel := context.WithTimeout(ctx, loadWait)
			defer cancel()
			err = s.client.Adapt(adaptCtx, caddyfile)
		}
	}
	if backErr := files.swapBack(); backErr != nil {
		s.setState(fmt.Errorf("the files of a check could not be put back: %w", backErr))
		return errors.Join(err, backErr)
	}
	var refused *RefusedError
	var unreachable *url.Error
	if !errors.As(err, &refused) && errors.As(err, &unreachable) {
		return &UncheckedSiteError{Sites: sites, Hangs: timedOut(err)}
	}
	return err
}

// Sync writes the files the database asks for and makes Caddy load them anew,
// which also closes every open WebSocket. Files that Caddy refuses stay: the
// former ones could let in more people than the database says.
func (s *Syncer) Sync(ctx context.Context, w Want) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	files, err := s.stage(w)
	if err == nil {
		err = files.swapIn()
		files.clean()
	}
	if err == nil {
		err = s.explain(ctx, w, s.load(ctx, true))
	}
	s.setState(err)
	return err
}

// Failed notes that the files could not even be made.
func (s *Syncer) Failed(err error) { s.setState(err) }

// Reload reloads Caddy without rewriting any file.
func (s *Syncer) Reload(ctx context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.load(ctx, true)
}

func (s *Syncer) load(ctx context.Context, force bool) error {
	if s.skipReload {
		return nil
	}
	rootCaddyfile, err := os.ReadFile(s.caddyfilePath)
	if err != nil {
		return fmt.Errorf("read %s: %w", s.caddyfilePath, err)
	}
	if s.hung { // ask before waiting for long again
		if err := s.client.ping(ctx); err != nil {
			s.hung = timedOut(err)
			return err
		}
	}
	if force {
		err = s.client.ReloadCaddyfile(ctx, rootCaddyfile)
	} else {
		err = s.client.LoadCaddyfile(ctx, rootCaddyfile)
	}
	s.hung = timedOut(err)
	return err
}

func timedOut(err error) bool {
	var e *url.Error
	return errors.As(err, &e) && e.Timeout()
}

// UncheckedSiteError: a change was not made because it needs Caddy's check.
type UncheckedSiteError struct {
	Sites []string
	Hangs bool
}

func (e *UncheckedSiteError) Error() string {
	why := "Caddy does not run"
	if e.Hangs {
		why = "Caddy does not answer"
	}
	return fmt.Sprintf("%s, so Aegis cannot check the new site %s. Nothing was changed. "+
		"Start Caddy first: sudo systemctl restart caddy. If it does not start, see: sudo journalctl -u caddy -n 50",
		why, strings.Join(e.Sites, ", "))
}

// newSites lists the sites that the former files did not have.
func (fs fileSet) newSites() []string {
	had := map[string]bool{}
	for _, f := range fs {
		for _, site := range siteNames(f.old) {
			had[site] = true
		}
	}
	var out []string
	for _, f := range fs {
		for _, site := range siteNames(f.data) {
			if !had[site] {
				out = append(out, site)
			}
		}
	}
	return out
}

// siteNames reads the names from the "<name>[, <name>] {" lines of a rendered file;
// "(name) {" is a snippet.
func siteNames(file []byte) []string {
	var out []string
	for line := range strings.Lines(string(file)) {
		name, ok := strings.CutSuffix(strings.TrimRight(line, "\n"), " {")
		if ok && !strings.HasPrefix(name, " ") && !strings.ContainsAny(name, "\t#(") {
			out = append(out, strings.Split(name, ", ")...)
		}
	}
	return out
}

// ---------- Why Caddy does not start ----------

// faultError is a load that failed, with what is wrong and what to do.
type faultError struct {
	advice string
	err    error
}

func (e *faultError) Error() string { return e.advice }
func (e *faultError) Unwrap() error { return e.err }

var clashRe = regexp.MustCompile(`ambiguous site definition: ([^\s"]+)`)

// explain finds the real reason why Caddy does not run: it may not start
// because of its files, and then says so only in its own journal.
func (s *Syncer) explain(ctx context.Context, w Want, err error) error {
	var refused *RefusedError
	fault := ""
	switch {
	case err == nil || timedOut(err):
		return err
	case errors.As(err, &refused):
		fault = refused.Msg
	default:
		if fault = s.checkFiles(ctx); fault == "" {
			return err
		}
	}
	if m := clashRe.FindStringSubmatch(fault); m != nil {
		site := m[1]
		remove := "sudo aegis projects edit " + site + " --remove-domain " + site
		if site == w.Params.SSO.Host {
			remove = "sudo aegis sso remove"
		}
		return &faultError{err: err, advice: fmt.Sprintf("The site %s is in Aegis and also in the server's own Caddy files. "+
			"Caddy does not start with both. Take it out of %s, or remove it from Aegis (%s). Then run: sudo systemctl restart caddy",
			site, s.caddyfilePath, remove)}
	}
	if refused != nil {
		return err
	}
	return &faultError{err: err, advice: "Caddy does not run. A check of its files says: " + fault +
		". Repair that, then run: sudo systemctl restart caddy"}
}

// checkFiles has the caddy program read the files, without starting anything,
// and returns what it says about them, or "".
func (s *Syncer) checkFiles(ctx context.Context) string {
	bin, err := exec.LookPath("caddy")
	if err != nil {
		return ""
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	var stderr bytes.Buffer
	cmd := exec.CommandContext(ctx, bin, "adapt", "--adapter", "caddyfile", "--config", s.caddyfilePath)
	cmd.Stderr = &stderr
	if cmd.Run() == nil || ctx.Err() != nil {
		return ""
	}
	for line := range strings.Lines(stderr.String()) {
		// Older versions write "Error: ...", newer ones a log line.
		if msg, ok := strings.CutPrefix(strings.TrimSpace(line), "Error: "); ok {
			return msg
		}
		var entry struct{ Level, Msg string }
		if json.Unmarshal([]byte(line), &entry) == nil && entry.Level == "error" {
			return entry.Msg
		}
	}
	return ""
}
