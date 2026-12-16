package auth

import (
	"context"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"net"
	"net/http"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/noblephox/aegis/panel/api/internal/caddy"
	"github.com/noblephox/aegis/panel/api/internal/store"
)

const (
	InternalSecretHeader = "X-Aegis-Internal-Secret"
	ClientIPHeader       = "X-Aegis-Client-IP"
	StripAuthHeader      = "X-Aegis-Strip-Auth"
	TokenHeader          = "Aegis-Token"
)

// Precomputed valid PHC Argon2id hash (64 MiB, t=3, p=1) used to equalize timing
// when an unknown/unassigned username is supplied via HTTP Basic Auth.
const dummyArgon2Hash = "$argon2id$v=19$m=65536,t=3,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"

type touchEvent struct {
	isToken bool
	id      string
}

// Verifier implements Caddy's `forward_auth` endpoint (`/internal/verify`).
type Verifier struct {
	Store            *store.Store
	InternalSecret   string
	Cache            *VerifiedCache
	Limiter          *FailureLimiter
	AcctLimiter      *FailureLimiter
	ScopeFunc        func() string
	HeaderPrefixFunc func() string
	NowFunc          func() time.Time

	argonSem    chan struct{}
	touchCh     chan touchEvent
	touchWg     sync.WaitGroup
	touchClose  sync.Once
	touchClosed bool
	touchMu     sync.Mutex
	lastTouched map[string]time.Time
}

func NewVerifier(st *store.Store, internalSecret, cacheHMACKeyHex string, scopeFunc func() string, headerPrefixFunc func() string) *Verifier {
	conc := runtime.NumCPU()
	if conc < 2 {
		conc = 2
	}
	if conc > 4 {
		conc = 4
	}
	v := &Verifier{
		Store:            st,
		InternalSecret:   internalSecret,
		Cache:            NewVerifiedCache(cacheHMACKeyHex, 60*time.Second),
		Limiter:          NewFailureLimiter(10, time.Minute),
		AcctLimiter:      NewFailureLimiter(30, time.Minute),
		ScopeFunc:        scopeFunc,
		HeaderPrefixFunc: headerPrefixFunc,
		NowFunc:          time.Now,
		argonSem:         make(chan struct{}, conc),
		touchCh:          make(chan touchEvent, 256),
		lastTouched:      make(map[string]time.Time),
	}
	v.touchWg.Add(1)
	go v.touchWorker()
	return v
}

// Close stops accepting new last-used updates and waits for the background
// touchWorker goroutine to drain cleanly before the database is closed.
func (v *Verifier) Close() {
	v.touchClose.Do(func() {
		v.touchMu.Lock()
		v.touchClosed = true
		close(v.touchCh)
		v.touchMu.Unlock()
	})
	v.touchWg.Wait()
}

func (v *Verifier) touchWorker() {
	defer v.touchWg.Done()
	for ev := range v.touchCh {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		if ev.isToken {
			v.Store.TouchTokenUsed(ctx, ev.id)
		} else {
			v.Store.TouchUserAuth(ctx, ev.id)
		}
		cancel()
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

func (v *Verifier) headerPrefix() string {
	if v.HeaderPrefixFunc != nil {
		if p := strings.TrimSpace(v.HeaderPrefixFunc()); p != "" {
			return p
		}
	}
	return "X-Aegis"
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
	prefix := v.headerPrefix()
	ip := clientIP(r)

	// 1. Check mTLS identity (explicitly overwritten by Caddy from `{http.aegis.*}` placeholders).
	if proj.MTLSEnabled {
		if ok, user, groups, scope, serial := checkMTLS(r, proj); ok {
			writeAllowed(w, prefix, "mtls", user, groups, scope, serial, false)
			return
		}
	}

	// 2. Check Token auth (`Aegis-Token: <tok>` or `Authorization: Bearer <tok>`).
	if proj.TokensEnabled {
		if rawTok, fromAuthz := extractToken(r); rawTok != "" {
			tokIPKey := "tok-ip:" + ip
			if v.Limiter.IsLimited(tokIPKey, now) {
				w.Header().Set("Retry-After", "60")
				http.Error(w, "aegis: too many failed authentication attempts", http.StatusTooManyRequests)
				return
			}
			if tok, ok := v.checkToken(ctx, proj.ID, rawTok, now); ok {
				v.touchTokenThrottled(tok.ID, now)
				writeAllowed(w, prefix, "token", "token:"+tok.Name, "", v.scope(), "", fromAuthz)
				return
			}
			v.Limiter.RecordFailure(tokIPKey, now)
		}
	}

	// 3. Check Plain HTTP Basic Auth (`Authorization: Basic ...`).
	if proj.UsersEnabled {
		if login, password, ok := extractBasicAuth(r); ok {
			ipKey := "ip:" + ip
			// Cross-IP per-account limit prevents distributed brute force on one login,
			// while checking VerifiedCache first ensures valid cached credentials behind
			// a shared corporate NAT are not locked out by another client's bad guesses.
			acctKey := "acct:" + proj.ID + ":" + login
			user, verified, busy, limited := v.checkBasicUser(ctx, proj.ID, login, password, ipKey, acctKey, now)
			if limited {
				w.Header().Set("Retry-After", "60")
				http.Error(w, "aegis: too many failed authentication attempts", http.StatusTooManyRequests)
				return
			}
			if busy {
				w.Header().Set("Retry-After", "1")
				http.Error(w, "aegis: authentication service busy", http.StatusServiceUnavailable)
				return
			}
			if verified {
				v.touchUserThrottled(user.ID, now)
				writeAllowed(w, prefix, "basic", "basic:"+user.Login, "", v.scope(), "", true)
				return
			}
			v.Limiter.RecordFailure(ipKey, now)
			v.AcctLimiter.RecordFailure(acctKey, now)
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

func (v *Verifier) acquireArgonSlot(ctx context.Context) bool {
	timer := time.NewTimer(250 * time.Millisecond)
	defer timer.Stop()
	select {
	case v.argonSem <- struct{}{}:
		return true
	case <-timer.C:
		return false
	case <-ctx.Done():
		return false
	}
}

func (v *Verifier) checkBasicUser(ctx context.Context, projectID, login, password, ipKey, acctKey string, now time.Time) (user store.User, ok bool, busy bool, limited bool) {
	if login == "" || password == "" || len(password) > MaxPasswordLen {
		return store.User{}, false, false, false
	}
	user, err := v.Store.GetAssignedUserByLogin(ctx, projectID, login)
	if err == nil && v.Cache.Has(projectID, user.ID, user.PasswordHash, password, now) {
		return user, true, false, false
	}
	if v.Limiter.IsLimited(ipKey, now) || v.AcctLimiter.IsLimited(acctKey, now) {
		return store.User{}, false, false, true
	}
	if err != nil {
		// Equalize timing for unknown/unassigned users only when an Argon2id slot is
		// immediately idle so rotating-IP floods of bogus usernames cannot starve valid logins.
		select {
		case v.argonSem <- struct{}{}:
			_ = VerifyPassword(password, dummyArgon2Hash)
			<-v.argonSem
		default:
		}
		return store.User{}, false, false, false
	}
	if !v.acquireArgonSlot(ctx) {
		return store.User{}, false, true, false
	}
	defer func() { <-v.argonSem }()
	if !VerifyPassword(password, user.PasswordHash) {
		return store.User{}, false, false, false
	}
	v.Cache.Put(projectID, user.ID, user.PasswordHash, password, now)
	return user, true, false, false
}

func extractToken(r *http.Request) (tok string, fromAuthorizationHeader bool) {
	if t := strings.TrimSpace(r.Header.Get(TokenHeader)); t != "" {
		return t, false
	}
	authz := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(authz) > 7 && strings.EqualFold(authz[:7], "Bearer ") {
		return strings.TrimSpace(authz[7:]), true
	}
	return "", false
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
	// Trust Caddy's `{client_ip}` header (which respects Caddy's `trusted_proxies`) rather than leftmost X-Forwarded-For.
	if ip := strings.TrimSpace(r.Header.Get(ClientIPHeader)); ip != "" {
		if parsed := net.ParseIP(ip); parsed != nil {
			return parsed.String()
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err == nil && host != "" {
		return host
	}
	return r.RemoteAddr
}

func writeAllowed(w http.ResponseWriter, prefix, method, user, groups, scope, serial string, stripAuthorization bool) {
	w.Header().Set(prefix+"-Auth-Method", method)
	w.Header().Set(prefix+"-User", user)
	w.Header().Set(prefix+"-Groups", groups)
	w.Header().Set(prefix+"-Scope", scope)
	w.Header().Set(prefix+"-Serial", serial)
	if stripAuthorization {
		w.Header().Set(StripAuthHeader, "1")
	} else {
		w.Header().Set(StripAuthHeader, "")
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
}

func (v *Verifier) enqueueTouch(key string, ev touchEvent, now time.Time) {
	v.touchMu.Lock()
	defer v.touchMu.Unlock()
	if v.touchClosed {
		return
	}
	if prev, ok := v.lastTouched[key]; ok && now.Sub(prev) < time.Minute {
		return
	}
	if len(v.lastTouched) > 4096 {
		v.lastTouched = make(map[string]time.Time)
	}
	v.lastTouched[key] = now
	select {
	case v.touchCh <- ev:
	default:
	}
}

func (v *Verifier) touchUserThrottled(id string, now time.Time) {
	v.enqueueTouch("u:"+id, touchEvent{isToken: false, id: id}, now)
}

func (v *Verifier) touchTokenThrottled(id string, now time.Time) {
	v.enqueueTouch("t:"+id, touchEvent{isToken: true, id: id}, now)
}
