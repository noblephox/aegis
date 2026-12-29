package auth

import (
	"context"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/noblephox/aegis/internal/store"
)

// rules is a server with one project for each method, all for the group ops,
// and alice, who can open every one of them.
type rules struct {
	*testing.T
	st                 *store.Store
	v                  *Verifier
	now                time.Time
	alice              *store.User
	token, sess, other string // other is a session for wiki.example.org alone
}

func newRules(t *testing.T) *rules {
	t.Helper()
	ctx := context.Background()
	st, err := store.Open(filepath.Join(t.TempDir(), "aegis.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	r := &rules{T: t, st: st, now: time.Now().UTC().Truncate(time.Second)}
	r.v = NewVerifier(st, "secret")
	r.v.nowFunc = func() time.Time { return r.now }
	r.must(st.SetSetting(ctx, store.SettingDomain, "example.com"))
	r.must(st.SaveDomain(ctx, store.Domain{Name: "example.org", DNS: store.DNSManual}))
	r.must(st.SetSSOConfig(ctx, store.SSOConfig{Enabled: true, Host: "auth.example.com", SessionTTLSec: 3600}))
	_, err = st.CreateGroup(ctx, "ops", "")
	r.must(err)
	for host, in := range map[string]store.ProjectInput{
		"cert.example.com":  {MTLSEnabled: true},
		"api.example.com":   {TokenEnabled: true},
		"sso.example.com":   {SSOEnabled: true},
		"wiki.example.org":  {SSOEnabled: true},
		"empty.example.com": {MTLSEnabled: true, TokenEnabled: true, SSOEnabled: true},
	} {
		in.Name, in.Domains, in.Upstream, in.Enabled, in.AuthMode = host, []string{host}, "127.0.0.1:1", true, store.AuthModeProtected
		if host != "empty.example.com" {
			in.Groups = []string{"ops"}
		}
		_, err := st.CreateProject(ctx, in)
		r.must(err)
	}
	r.alice, err = st.CreateUser(ctx, "alice", []string{"ops"}, true, "")
	r.must(err)
	ca, err := st.InsertCAKey(ctx, store.CARoleActive, "CERT", "/k", "cafp", "01", r.now.Add(-time.Hour), r.now.Add(1000*time.Hour))
	r.must(err)
	r.must(st.SetUserMTLS(ctx, r.alice.ID, ca.ID, "01", "fp", "PEM", r.now.Add(-time.Hour), r.now.Add(time.Hour), false))
	raw, prefix, hash, _ := GenerateToken()
	at := r.now.Add(time.Hour)
	r.must(st.SetUserToken(ctx, r.alice.ID, prefix, hash, &at, false))
	r.token = raw
	r.must(st.SetUserSSO(ctx, r.alice.ID, "hash"))
	raw, hash, _ = GenerateSessionToken()
	parent, err := st.CreateSSOSession(ctx, r.alice.ID, hash, "", "", r.now.Add(time.Hour))
	r.must(err)
	r.sess = raw
	raw, hash, _ = GenerateSessionToken()
	r.must(st.CreateLinkedSSOSession(ctx, parent, "wiki.example.org", hash, "", ""))
	r.other = raw
	return r
}

func (r *rules) must(err error) {
	r.Helper()
	if err != nil {
		r.Fatal(err)
	}
}

// open asks for host with everything that alice has.
func (r *rules) open(host string) int {
	q := httptest.NewRequest(http.MethodGet, "/internal/verify", nil)
	for k, v := range map[string]string{"X-Aegis-Internal-Secret": "secret", "X-Forwarded-Host": host, "X-Forwarded-Proto": "https",
		"X-Forwarded-Uri": "/api/x", "X-Aegis-Client-Fingerprint": "fp", "Aegis-Token": r.token} {
		q.Header.Set(k, v)
	}
	q.AddCookie(&http.Cookie{Name: SessionCookieName, Value: r.sess})
	q.AddCookie(&http.Cookie{Name: HostSessionCookieName, Value: r.other})
	w := httptest.NewRecorder()
	r.v.HandleVerify(w, q)
	if ok := w.Code == http.StatusOK; ok != (w.Header().Get("X-Forwarded-User") == "alice") {
		r.Fatalf("%s: %d with user %q", host, w.Code, w.Header().Get("X-Forwarded-User"))
	}
	return w.Code
}

var ruled = []string{"cert.example.com", "api.example.com", "sso.example.com", "wiki.example.org"}

func (r *rules) all(want int, when string) {
	r.Helper()
	for _, h := range ruled {
		if got := r.open(h); got != want {
			r.Errorf("%s, %s: %d, want %d", when, h, got, want)
		}
	}
}

func TestCredentialsEnd(t *testing.T) {
	ctx := context.Background()

	r := newRules(t)
	r.all(200, "at first")
	r.now = r.now.Add(time.Hour) // the cache knows them all
	r.all(401, "expired and cached")
	r.v.InvalidateCache()
	r.all(401, "expired")

	r = newRules(t)
	r.now = r.now.Add(-2 * time.Hour)
	if got := r.open("cert.example.com"); got != 401 {
		t.Errorf("a certificate that is not valid yet: %d", got)
	}

	for name, change := range map[string]func(r *rules) error{
		"disabled": func(r *rules) error {
			_, err := r.st.UpdateUser(ctx, "alice", []string{"ops"}, false, "")
			return err
		},
		"without the group": func(r *rules) error {
			_, err := r.st.UpdateUser(ctx, "alice", nil, true, "")
			return err
		},
		"deleted": func(r *rules) error { return r.st.DeleteUser(ctx, "alice") },
	} {
		r := newRules(t)
		r.all(200, "before "+name)
		r.must(change(r))
		for _, h := range ruled {
			if got := r.open(h); got == 200 {
				t.Errorf("%s still opens %s", name, h)
			}
		}
	}

	r = newRules(t)
	r.all(200, "before replacing")
	raw, prefix, hash, _ := GenerateToken()
	r.must(r.st.SetUserToken(ctx, r.alice.ID, prefix, hash, nil, true))
	if got := r.open("api.example.com"); got != 401 {
		t.Errorf("the token that was replaced: %d", got)
	}
	r.token = raw
	if got := r.open("api.example.com"); got != 200 {
		t.Errorf("the new token: %d", got)
	}
	r.must(r.st.DeleteUserToken(ctx, r.alice.ID))
	if got := r.open("api.example.com"); got != 401 {
		t.Errorf("a revoked token: %d", got)
	}
	r.must(r.st.SetUserSSO(ctx, r.alice.ID, "another"))
	for _, h := range []string{"sso.example.com", "wiki.example.org"} {
		if got := r.open(h); got != 401 {
			t.Errorf("a session from before the new password, %s: %d", h, got)
		}
	}
}

func TestProjectsThatOpenForNobody(t *testing.T) {
	r := newRules(t)
	ctx := context.Background()
	if got := r.open("empty.example.com"); got != 403 {
		t.Errorf("a project without groups: %d", got)
	}
	if got := r.open("unknown.example.com"); got != 403 {
		t.Errorf("an unknown host: %d", got)
	}
	p, err := r.st.GetProjectByDomain(ctx, "cert.example.com")
	r.must(err)
	_, err = r.st.UpdateProject(ctx, p.ID, store.ProjectInput{Name: p.Name, Domains: p.Domains, Upstream: p.Upstream, AuthMode: p.AuthMode,
		MTLSEnabled: true, Groups: p.Groups, GroupsMatch: p.GroupsMatch, ProxySecret: p.ProxySecret})
	r.must(err)
	if got := r.open("cert.example.com"); got != 403 {
		t.Errorf("a disabled project: %d", got)
	}
}

func TestErrorsRefuse(t *testing.T) {
	r := newRules(t)
	for _, h := range ruled { // the projects are known, the credentials are not
		if _, err := r.v.getProject(context.Background(), h); err != nil {
			t.Fatal(err)
		}
	}
	_ = r.st.Close()
	for _, h := range append([]string{"new.example.com"}, ruled...) {
		if got := r.open(h); got == 200 {
			t.Errorf("%s opens without a database", h)
		}
	}
}

func TestInternalSecretIsNeeded(t *testing.T) {
	r := newRules(t)
	for _, secret := range []string{"", "wrong"} {
		for path, handler := range map[string]http.HandlerFunc{"/internal/verify": r.v.HandleVerify, "/internal/session": r.v.HandleSession} {
			q := httptest.NewRequest(http.MethodGet, path, nil)
			q.Header.Set("X-Aegis-Internal-Secret", secret)
			q.Header.Set("X-Forwarded-Host", "cert.example.com")
			q.Header.Set("X-Aegis-Client-Fingerprint", "fp")
			q.AddCookie(&http.Cookie{Name: SessionCookieName, Value: r.sess})
			w := httptest.NewRecorder()
			handler(w, q)
			if w.Code != 403 || w.Header().Get("X-Forwarded-User") != "" {
				t.Errorf("%s with secret %q: %d", path, secret, w.Code)
			}
		}
	}
}

// Each session is taken only under the name and at the place it is made for.
func TestSessionCookiesKeepToTheirPlace(t *testing.T) {
	r := newRules(t)
	try := func(host, name, value string) int {
		q := httptest.NewRequest(http.MethodGet, "/internal/verify", nil)
		q.Header.Set("X-Aegis-Internal-Secret", "secret")
		q.Header.Set("X-Forwarded-Host", host)
		q.Header.Set("X-Forwarded-Uri", "/api/x")
		q.AddCookie(&http.Cookie{Name: name, Value: value})
		w := httptest.NewRecorder()
		r.v.HandleVerify(w, q)
		return w.Code
	}
	for _, c := range []struct {
		host, name, value string
		want              int
	}{
		{"sso.example.com", SessionCookieName, r.sess, 200},
		{"wiki.example.org", HostSessionCookieName, r.other, 200},
		{"wiki.example.org", SessionCookieName, r.other, 401},
		{"wiki.example.org", SessionCookieName, r.sess, 401},
		{"wiki.example.org", HostSessionCookieName, r.sess, 401},
		{"sso.example.com", SessionCookieName, r.other, 401},
		{"sso.example.com", HostSessionCookieName, r.sess, 401},
	} {
		if got := try(c.host, c.name, c.value); got != c.want {
			t.Errorf("%s with %s: %d, want %d", c.host, c.name, got, c.want)
		}
	}
	q := httptest.NewRequest(http.MethodGet, "/", nil)
	for range 20 {
		q.AddCookie(&http.Cookie{Name: SessionCookieName, Value: strings.Repeat("x", 43)})
	}
	q.AddCookie(&http.Cookie{Name: SessionCookieName, Value: "short"})
	cfg, _ := r.st.GetSSOConfig(context.Background())
	if few, all := SessionCookies(q, cfg, "sso.example.com"), AllSessionCookies(q, cfg, "sso.example.com"); len(few) != 5 || len(all) != 20 {
		t.Errorf("%d and %d cookies", len(few), len(all))
	}
}

func TestTokens(t *testing.T) {
	a, prefix, hash, err := GenerateToken()
	b, _, _, _ := GenerateToken()
	if err != nil || a == b || !strings.HasPrefix(a, "aeg_") || len(a) < 36 || prefix != a[:12] || hash != HashToken(a) {
		t.Fatalf("%q %q %q %v", a, prefix, hash, err)
	}
	for raw, ok := range map[string]bool{
		strings.Repeat("a", MinCustomTokenLen): true, strings.Repeat("a", MaxCustomTokenLen): true,
		strings.Repeat("a", MinCustomTokenLen-1): false, strings.Repeat("a", MaxCustomTokenLen+1): false,
		strings.Repeat("a", 24) + " b": false, strings.Repeat("a", 24) + "é": false, strings.Repeat("a", 24) + "\x01b": false,
	} {
		_, shown, hash, err := ValidateCustomToken(raw)
		if (err == nil) != ok {
			t.Errorf("%q: %v", raw, err)
		}
		if ok && (shown != store.CustomTokenPrefix || hash != HashToken(raw)) {
			t.Errorf("%q is shown as %q", raw, shown)
		}
	}
	if _, shown, _, _ := ValidateCustomToken("aeg_" + strings.Repeat("s", 30)); shown != store.CustomTokenPrefix {
		t.Errorf("shown as %q", shown)
	}
}

// If the dummy were not a hash like the real ones, unknown names would be
// refused sooner than known ones.
func TestDummyHashCostsAsMuch(t *testing.T) {
	real, err := HashPassword("some password")
	if err != nil {
		t.Fatal(err)
	}
	a, b := strings.Split(real, "$"), strings.Split(DummyHash, "$")
	if len(a) != 6 || len(b) != 6 || strings.Join(a[:4], "$") != strings.Join(b[:4], "$") || len(a[4]) != len(b[4]) || len(a[5]) != len(b[5]) {
		t.Fatalf("%s is not like %s", DummyHash, real)
	}
	if a[3] != "m=65536,t=3,p=1" || VerifyPassword("", DummyHash) || VerifyPassword("some password", DummyHash) {
		t.Fatal(a[3])
	}
}

// Checks that run at the same time do not all pass as the last one allowed.
func TestParallelGuessesCount(t *testing.T) {
	st, _ := newPasswordFixture(t)
	c := NewPasswordChecker(st)
	now := time.Now()
	for range pairFailures - 1 {
		c.byPair.RecordFailure("alice\x00192.0.2.1", now)
	}
	var wg sync.WaitGroup
	var mu sync.Mutex
	got := map[PasswordStatus]int{}
	for i := range 4 {
		wg.Go(func() {
			s := check(c, "alice", "a wrong password "+string(rune('a'+i)), "192.0.2.1")
			mu.Lock()
			got[s]++
			mu.Unlock()
		})
	}
	wg.Wait()
	if got[PasswordWrong] != 1 || got[PasswordLimited] != 3 {
		t.Fatalf("%v", got)
	}

	// A right password uses up nothing.
	c = NewPasswordChecker(st)
	for i := range 3 {
		if s := check(c, "alice", testPassword, "192.0.2."+string(rune('1'+i))); s != PasswordOK {
			t.Fatal(s)
		}
	}
	if n := len(c.byName.buckets["alice"]) + len(c.byAddress.buckets["192.0.2.1"]); n != 0 {
		t.Fatalf("%d failures from right passwords", n)
	}
}
