package api

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"syscall"
	"time"

	"github.com/noblephox/aegis/internal/auth"
	"github.com/noblephox/aegis/internal/caddy"
	"github.com/noblephox/aegis/internal/logging"
	"github.com/noblephox/aegis/internal/store"
)

// apiError is an answer other than 500; extra goes next to "detail".
type apiError struct {
	status int
	detail string
	extra  map[string]any
}

func (e *apiError) Error() string { return e.detail }

func badRequest(err error) error {
	return &apiError{status: http.StatusBadRequest, detail: err.Error()}
}

func (s *Server) writeFailure(w http.ResponseWriter, err error) {
	var api *apiError
	var refused *caddy.RefusedError
	switch {
	case errors.As(err, &api):
		body := map[string]any{"detail": api.detail}
		for k, v := range api.extra {
			body[k] = v
		}
		writeJSON(w, api.status, body)
	case errors.As(err, &refused):
		writeErr(w, http.StatusBadGateway, err.Error())
	case errors.Is(err, store.ErrGroupNotFound):
		writeErr(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, store.ErrAmbiguous):
		writeErr(w, http.StatusConflict, err.Error())
	case diskFull(err):
		writeErr(w, http.StatusInsufficientStorage, "The disk is full, so nothing was changed. Make room and try again.")
	default:
		writeErr(w, http.StatusInternalServerError, err.Error())
	}
}

func diskFull(err error) bool {
	return errors.Is(err, syscall.ENOSPC) || errors.Is(err, syscall.EDQUOT) ||
		strings.Contains(err.Error(), "disk is full")
}

// mutate runs fn, a change that Caddy need not know of, in one transaction.
func (s *Server) mutate(w http.ResponseWriter, r *http.Request, fn func(t *store.Store) error) bool {
	if err := s.store.InTx(r.Context(), true, fn); err != nil {
		s.writeFailure(w, err)
		return false
	}
	return true
}

// change is mutate for what Caddy's files depend on; the caller holds syncMu.
// The header X-Aegis-Caddy: waiting says that Caddy does not have it yet.
func (s *Server) change(w http.ResponseWriter, r *http.Request, fn func(t *store.Store) error) bool {
	if err := s.apply(r.Context(), fn); err != nil {
		s.writeFailure(w, err)
		return false
	}
	if s.syncer.State().State == caddy.StateWaiting {
		w.Header().Set("X-Aegis-Caddy", caddy.StateWaiting)
	}
	return true
}

// apply runs fn twice: first undone again, to see what Caddy would get, then
// for good once Caddy has it. The database stays free for access checks while
// Caddy loads, and if Caddy refuses there is nothing in it to undo.
func (s *Server) apply(ctx context.Context, fn func(t *store.Store) error) error {
	free, err := reserveSpace(s.cfg.DataDir)
	if err != nil {
		return err
	}
	defer free()

	var want caddy.Want
	if err := s.store.InTx(ctx, false, func(t *store.Store) error {
		if err := fn(t); err != nil {
			return err
		}
		want, err = s.want(ctx, t)
		return err
	}); err != nil {
		return err
	}
	applied, err := s.syncer.Apply(ctx, want)
	defer func() {
		if s.syncer.State().State == caddy.StateWaiting {
			s.syncSoon()
		}
	}()
	if err != nil {
		return err
	}
	free()
	if err := s.store.InTx(ctx, true, fn); err != nil {
		if undoErr := applied.Undo(ctx); undoErr != nil {
			return fmt.Errorf("%w. Nothing was changed, but Caddy could not be told yet (%v). Aegis keeps trying; see its status", err, undoErr)
		}
		return err
	}
	applied.Done()
	return nil
}

// reserveSpace keeps room for the database's own write, so that a full disk
// shows before anything is changed.
func reserveSpace(dir string) (free func(), err error) {
	path := filepath.Join(dir, ".reserve")
	free = func() { _ = os.Remove(path) }
	f, err := os.OpenFile(path, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return nil, err
	}
	_, err = f.Write(make([]byte, 256<<10))
	if err = errors.Join(err, f.Sync(), f.Close()); err != nil {
		free()
		return nil, err
	}
	return free, nil
}

// want reads from t what Caddy should run.
func (s *Server) want(ctx context.Context, t *store.Store) (caddy.Want, error) {
	projects, err := t.ListProjects(ctx)
	if err != nil {
		return caddy.Want{}, err
	}
	params, err := s.renderParams(ctx, t)
	if err != nil {
		return caddy.Want{}, err
	}
	keys, err := t.ListCAKeys(ctx)
	if err != nil {
		return caddy.Want{}, err
	}
	return caddy.Want{Projects: projects, Params: params, CAPem: store.CABundle(keys)}, nil
}

// ---------- Keeping Caddy in step ----------

const (
	syncSettle   = 300 * time.Millisecond // several changes in a row share one reload
	syncSpacing  = 3 * time.Second        // between two reloads that were asked for
	syncMaxPause = time.Minute
)

// syncSoon asks RunSync to make Caddy load its files anew. Use it when Caddy
// is behind, and to close open connections (WebSockets) after somebody lost
// access: Caddy checks access only when a connection is opened.
func (s *Server) syncSoon() {
	select {
	case s.syncAsked <- struct{}{}:
	default:
	}
}

// RunSync gives Caddy what the database asks for: once at the start, whenever
// syncSoon asks, and with growing pauses for as long as Caddy does not take it.
func (s *Server) RunSync(ctx context.Context) {
	timer := time.NewTimer(0)
	defer timer.Stop()
	var last time.Time
	pause := time.Second
	for {
		select {
		case <-ctx.Done():
			return
		case <-s.syncAsked:
			timer.Reset(max(syncSettle, time.Until(last.Add(syncSpacing))))
			pause = time.Second
		case <-timer.C:
			// Asked for before now: this reload covers it.
			select {
			case <-s.syncAsked:
			default:
			}
			err := s.syncNow(ctx)
			last = time.Now()
			if err != nil {
				s.logger.Write(logging.Event{Level: "warn", Component: "caddy", Event: "sync.waiting", Detail: err.Error()})
				timer.Reset(pause)
				pause = min(2*pause, syncMaxPause)
				continue
			}
			pause = time.Second
		}
	}
}

func (s *Server) syncNow(ctx context.Context) error {
	s.syncMu.Lock()
	defer s.syncMu.Unlock()
	want, err := s.want(ctx, s.store)
	if err != nil {
		s.syncer.Failed(err)
		return err
	}
	return s.syncer.Sync(ctx, want)
}

// ---------- Waiting for a new SSO portal ----------

const (
	portalEvery = 3 * time.Second
	// auditDaemon is what the daemon does by itself; no username has capitals.
	auditDaemon = "Aegis"
	// HeaderPortal is how /healthz tells the portal from any other program.
	HeaderPortal = "X-Aegis-Portal"
)

// PortalProof is what the portal's /healthz has to send in HeaderPortal: it
// shows that this is the portal and that it has the right PROXY_SECRET,
// without giving the secret away.
func PortalProof(secret string) string {
	sum := sha256.Sum256([]byte("aegis-portal:" + secret))
	return hex.EncodeToString(sum[:])
}

// RunPortalWatch asks for a portal that was set up and has not answered yet,
// and lets the SSO projects use it as soon as it does.
func (s *Server) RunPortalWatch(ctx context.Context) {
	ticker := time.NewTicker(portalEvery)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			cfg, err := s.store.GetSSOConfig(ctx)
			if err != nil || cfg.State != store.SSOWaiting {
				continue
			}
			err = askPortal(ctx, cfg)
			if err == nil {
				err = s.activatePortal(ctx, cfg)
			}
			reason := ""
			if err != nil {
				reason = err.Error()
			}
			s.portalReason.Store(&reason)
		}
	}
}

func askPortal(ctx context.Context, cfg store.SSOConfig) error {
	addr := fmt.Sprintf("127.0.0.1:%d", cfg.PortalPort)
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://"+addr+"/healthz", nil)
	if err != nil {
		return err
	}
	resp, err := http.DefaultTransport.RoundTrip(req) // follows no redirect
	if err != nil {
		return fmt.Errorf("Nothing answers at %s yet.", addr)
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	proof := resp.Header.Get(HeaderPortal)
	switch {
	case proof == "":
		return fmt.Errorf("Something answers at %s, but it does not say that it is the portal.", addr)
	case !auth.ConstantTimeEqual(proof, PortalProof(cfg.PortalSecret)):
		return fmt.Errorf("The portal at %s has another PROXY_SECRET than Aegis.", addr)
	case resp.StatusCode != http.StatusOK:
		return fmt.Errorf("The portal at %s answers with an error (%d).", addr, resp.StatusCode)
	}
	return nil
}

// activatePortal switches from the password prompt to the portal, provided
// Caddy can follow at once and seen is still what is set up.
func (s *Server) activatePortal(ctx context.Context, seen store.SSOConfig) error {
	s.syncMu.Lock()
	defer s.syncMu.Unlock()
	if st := s.syncer.State(); st.State == caddy.StateWaiting || s.caddy != nil && !s.caddy.Ping(ctx) {
		return errors.New("The portal answers, but Caddy cannot be reached.")
	}
	return s.apply(context.WithoutCancel(ctx), func(t *store.Store) error {
		cfg, err := t.GetSSOConfig(ctx)
		if err != nil || cfg != seen {
			return err
		}
		cfg.Enabled, cfg.State = true, store.SSOActive
		if err := t.SetSSOConfig(ctx, cfg); err != nil {
			return err
		}
		return t.RecordAudit(ctx, auditDaemon, "sso.active", "sso", cfg.Host, diff(field{"state", store.SSOWaiting, store.SSOActive}))
	})
}

// ssoConfig is the stored config plus why the portal is still waited for.
func (s *Server) ssoConfig(ctx context.Context) (store.SSOConfig, error) {
	cfg, err := s.store.GetSSOConfig(ctx)
	if cfg.State == store.SSOWaiting {
		cfg.Reason = "The portal has not been asked yet."
		if reason := s.portalReason.Load(); reason != nil && *reason != "" {
			cfg.Reason = *reason
		}
	}
	return cfg, err
}

// ---------- Audit details ----------

type field struct {
	name     string
	from, to any
}

type fromTo struct {
	From any `json:"from"`
	To   any `json:"to"`
}

// diff keeps the fields whose value changes: {"note":{"from":"a","to":"b"}}.
func diff(fields ...field) map[string]any {
	out := map[string]any{}
	for _, f := range fields {
		if !reflect.DeepEqual(f.from, f.to) {
			out[f.name] = fromTo{f.from, f.to}
		}
	}
	return out
}

// lost reports whether something in before is missing in after.
func lost(before, after []string) bool {
	have := map[string]bool{}
	for _, v := range after {
		have[v] = true
	}
	for _, v := range before {
		if !have[v] {
			return true
		}
	}
	return false
}
