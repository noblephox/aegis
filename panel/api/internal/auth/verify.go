package auth

import (
	"context"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/noblephox/aegis/panel/api/internal/caddy"
	"github.com/noblephox/aegis/panel/api/internal/store"
)

const (
	InternalSecretHeader = "X-Aegis-Internal-Secret"
	TokenHeader          = "Aegis-Token"
)

// Verifier implements Caddy's `forward_auth` endpoint (`/internal/verify`).
type Verifier struct {
	Store          *store.Store
	InternalSecret string
	Cache          *VerifiedCache
	Limiter        *FailureLimiter
	ScopeFunc      func() string
	NowFunc        func() time.Time

	touchMu     sync.Mutex
	lastTouched map[string]time.Time
}

func NewVerifier(st *store.Store, internalSecret, cacheHMACKeyHex string, scopeFunc func() string) *Verifier {
	return &Verifier{
		Store:          st,
		InternalSecret: internalSecret,
		Cache:          NewVerifiedCache(cacheHMACKeyHex, 60*time.Second),
		Limiter:        NewFailureLimiter(10, time.Minute),
		ScopeFunc:      scopeFunc,
		NowFunc:        time.Now,
		lastTouched:    make(map[string]time.Time),
	}
}

func (v *Verifier) now() time.Time {
	if v.NowFunc != nil {
		return v.NowFunc().UTC()
	}
	return time.Now().UTC()
}

func (v *Verifier) scope() string {
	if v.ScopeFunc != nil {
		return v.ScopeFunc()
	}
	return ""
}

// ServeHTTP evaluates access for a single forwarded request from Caddy.
func (v *Verifier) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// Always fail closed if internal secret does not match Caddy's configured secret.
	if !ConstantTimeEqual(r.Header.Get(InternalSecretHeader), v.InternalSecret) {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}

	ctx := r.Context()
	var (
		proj store.Project
		err  error
	)
	if pid := strings.TrimSpace(r.URL.Query().Get("project")); pid != "" {
		proj, err = v.Store.GetProject(ctx, pid)
	} else if host := extractForwardedHost(r); host != "" {
		proj, err = v.Store.GetProjectByDomain(ctx, host)
	} else {
		http.Error(w, "project not specified", http.StatusForbidden)
		return
	}

	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			http.Error(w, "aegis: project not found", http.StatusForbidden)
			return
		}
		http.Error(w, "aegis: internal error", http.StatusServiceUnavailable)
		return
	}

	if !proj.Enabled {
		http.Error(w, "aegis: project disabled", http.StatusServiceUnavailable)
		return
	}

	// Public project: allow immediately without setting identity headers.
	if proj.AuthMode == "public" {
		w.WriteHeader(http.StatusOK)
		return
	}

	now := v.now()

	// 1. Check mTLS identity (already verified & spoof-stripped by `aegis { mode optional }`).
	if proj.MTLSEnabled {
		if ok, user, groups, scope, serial := checkMTLS(r, proj); ok {
			writeAllowed(w, "mtls", user, groups, scope, serial)
			return
		}
	}

	// 2. Check Token auth (`Aegis-Token: <tok>` or `Authorization: Bearer <tok>`).
	if proj.TokensEnabled {
		if rawTok := extractToken(r); rawTok != "" {
			if tok, ok := v.checkToken(ctx, proj.ID, rawTok, now); ok {
				v.touchTokenThrottled(tok.ID, now)
				writeAllowed(w, "token", "token:"+tok.Name, "", v.scope(), "")
				return
			}
		}
	}

	// 3. Check Plain HTTP Basic Auth (`Authorization: Basic ...`).
	if proj.UsersEnabled {
		if login, password, ok := extractBasicAuth(r); ok {
			ipKey := "ip:" + clientIP(r)
			loginKey := "login:" + proj.ID + ":" + login
			if v.Limiter.IsLimited(ipKey, now) || v.Limiter.IsLimited(loginKey, now) {
				w.Header().Set("Retry-After", "60")
				http.Error(w, "aegis: too many failed authentication attempts", http.StatusTooManyRequests)
				return
			}
			if user, ok := v.checkBasicUser(ctx, proj.ID, login, password, now); ok {
				v.Limiter.Reset(loginKey)
				v.touchUserThrottled(user.ID, now)
				writeAllowed(w, "basic", user.Login, "", v.scope(), "")
				return
			}
			v.Limiter.RecordFailure(ipKey, now)
			v.Limiter.RecordFailure(loginKey, now)
		}
	}

	// Access denied — emit appropriate HTTP challenge header.
	w.Header().Set("Cache-Control", "no-store")
	if proj.UsersEnabled {
		w.Header().Set("WWW-Authenticate", `Basic realm="Aegis", charset="UTF-8"`)
		http.Error(w, "aegis: authentication required", http.StatusUnauthorized)
		return
	}
	if proj.TokensEnabled {
		w.Header().Set("WWW-Authenticate", `Bearer realm="Aegis"`)
		http.Error(w, "aegis: authentication required", http.StatusUnauthorized)
		return
	}
	http.Error(w, "aegis: access denied", http.StatusForbidden)
}

func checkMTLS(r *http.Request, proj store.Project) (ok bool, user, groupsCSV, scope, serial string) {
	user = strings.TrimSpace(r.Header.Get("X-Aegis-User"))
	if user == "" {
		return false, "", "", "", ""
	}
	groupsCSV = strings.TrimSpace(r.Header.Get("X-Aegis-Groups"))
	scope = strings.TrimSpace(r.Header.Get("X-Aegis-Scope"))
	serial = strings.TrimSpace(r.Header.Get("X-Aegis-Serial"))

	if len(proj.MTLSGroups) == 0 {
		return true, user, groupsCSV, scope, serial
	}

	certSet := make(map[string]struct{})
	for _, g := range strings.Split(groupsCSV, ",") {
		g = strings.TrimSpace(g)
		if g != "" {
			certSet[g] = struct{}{}
		}
	}

	if proj.MTLSMatch == "all" {
		for _, req := range proj.MTLSGroups {
			if _, exists := certSet[req]; !exists {
				return false, "", "", "", ""
			}
		}
		return true, user, groupsCSV, scope, serial
	}

	for _, req := range proj.MTLSGroups {
		if _, exists := certSet[req]; exists {
			return true, user, groupsCSV, scope, serial
		}
	}
	return false, "", "", "", ""
}

func (v *Verifier) checkToken(ctx context.Context, projectID, rawTok string, now time.Time) (store.Token, bool) {
	assigned, err := v.Store.ListAssignedTokensForProject(ctx, projectID)
	if err != nil || len(assigned) == 0 {
		return store.Token{}, false
	}
	candidateHash := []byte(HashToken(rawTok))
	var matched *store.Token
	for i := range assigned {
		tok := &assigned[i]
		if len(tok.TokenHash) != len(candidateHash) {
			continue
		}
		if subtle.ConstantTimeCompare([]byte(tok.TokenHash), candidateHash) == 1 {
			if tok.ExpiresAt != nil && *tok.ExpiresAt != "" {
				exp, err := time.Parse(time.RFC3339, *tok.ExpiresAt)
				if err != nil || now.After(exp) {
					continue
				}
			}
			matched = tok
		}
	}
	if matched == nil {
		return store.Token{}, false
	}
	return *matched, true
}

func (v *Verifier) checkBasicUser(ctx context.Context, projectID, login, password string, now time.Time) (store.User, bool) {
	if login == "" || password == "" || len(password) > MaxPasswordLen {
		return store.User{}, false
	}
	user, err := v.Store.GetAssignedUserByLogin(ctx, projectID, login)
	if err != nil {
		return store.User{}, false
	}
	if v.Cache.Has(projectID, user.ID, user.PasswordHash, password, now) {
		return user, true
	}
	if !VerifyPassword(password, user.PasswordHash) {
		return store.User{}, false
	}
	v.Cache.Put(projectID, user.ID, user.PasswordHash, password, now)
	return user, true
}

func extractToken(r *http.Request) string {
	if tok := strings.TrimSpace(r.Header.Get(TokenHeader)); tok != "" {
		return tok
	}
	authz := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(authz) > 7 && strings.EqualFold(authz[:7], "Bearer ") {
		return strings.TrimSpace(authz[7:])
	}
	return ""
}

func extractBasicAuth(r *http.Request) (login, password string, ok bool) {
	authz := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(authz) <= 6 || !strings.EqualFold(authz[:6], "Basic ") {
		return "", "", false
	}
	decoded, err := base64.StdEncoding.DecodeString(strings.TrimSpace(authz[6:]))
	if err != nil {
		return "", "", false
	}
	s := string(decoded)
	idx := strings.IndexByte(s, ':')
	if idx <= 0 {
		return "", "", false
	}
	return s[:idx], s[idx+1:], true
}

func extractForwardedHost(r *http.Request) string {
	raw := strings.TrimSpace(r.Header.Get("X-Forwarded-Host"))
	if raw == "" {
		raw = strings.TrimSpace(r.Host)
	}
	if idx := strings.IndexByte(raw, ','); idx >= 0 {
		raw = strings.TrimSpace(raw[:idx])
	}
	if h, _, err := net.SplitHostPort(raw); err == nil {
		raw = h
	}
	return caddy.NormalizeDomain(raw)
}

func clientIP(r *http.Request) string {
	if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
		if idx := strings.IndexByte(xff, ','); idx >= 0 {
			xff = strings.TrimSpace(xff[:idx])
		}
		if xff != "" {
			return xff
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err == nil && host != "" {
		return host
	}
	return r.RemoteAddr
}

func writeAllowed(w http.ResponseWriter, method, user, groups, scope, serial string) {
	w.Header().Set("X-Aegis-Auth-Method", method)
	w.Header().Set("X-Aegis-User", user)
	w.Header().Set("X-Aegis-Groups", groups)
	w.Header().Set("X-Aegis-Scope", scope)
	w.Header().Set("X-Aegis-Serial", serial)
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
}

func (v *Verifier) shouldTouch(key string, now time.Time) bool {
	v.touchMu.Lock()
	defer v.touchMu.Unlock()
	if prev, ok := v.lastTouched[key]; ok && now.Sub(prev) < time.Minute {
		return false
	}
	if len(v.lastTouched) > 4096 {
		v.lastTouched = make(map[string]time.Time)
	}
	v.lastTouched[key] = now
	return true
}

func (v *Verifier) touchUserThrottled(id string, now time.Time) {
	if v.shouldTouch("u:"+id, now) {
		v.Store.TouchUserAuth(context.Background(), id)
	}
}

func (v *Verifier) touchTokenThrottled(id string, now time.Time) {
	if v.shouldTouch("t:"+id, now) {
		v.Store.TouchTokenUsed(context.Background(), id)
	}
}
