package auth

import (
	"context"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/noblephox/aegis/internal/logging"
	"github.com/noblephox/aegis/internal/store"
)

const testPassword = "grün-straße1"

func newPasswordFixture(t *testing.T) (*store.Store, map[string]*store.User) {
	t.Helper()
	ctx := context.Background()
	st, err := store.Open(filepath.Join(t.TempDir(), "aegis.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	_ = st.SetSetting(ctx, store.SettingDomain, "example.com")
	if _, err := st.CreateGroup(ctx, "ops", ""); err != nil {
		t.Fatal(err)
	}
	hash, _ := HashPassword(testPassword)
	users := map[string]*store.User{}
	for _, name := range []string{"alice", "carol"} {
		u, err := st.CreateUser(ctx, name, []string{"ops"}, true, "")
		if err != nil {
			t.Fatal(err)
		}
		if err := st.SetUserSSO(ctx, u.ID, hash); err != nil {
			t.Fatal(err)
		}
		users[name] = u
	}
	return st, users
}

func check(c *PasswordChecker, name, password, ip string) PasswordStatus {
	return c.Check(context.Background(), name, password, ip, func(PasswordResult) {}).Status
}

func TestPasswordLimits(t *testing.T) {
	st, users := newPasswordFixture(t)
	c := NewPasswordChecker(st)
	const office, stranger, phone = "192.0.2.1", "203.0.113.9", "198.51.100.7"

	want := func(what string, got, want PasswordStatus) {
		t.Helper()
		if got != want {
			t.Fatalf("%s: got %d, want %d", what, got, want)
		}
	}
	want("first sign-in", check(c, "alice", testPassword, office), PasswordOK)

	// A stranger who knows the name keeps out only himself.
	for i := range pairFailures {
		want("wrong password", check(c, "alice", fmt.Sprint("wrong-", i), stranger), PasswordWrong)
	}
	want("stranger at his limit", check(c, "alice", testPassword, stranger), PasswordLimited)
	want("same name, other address", check(c, "alice", testPassword, phone), PasswordOK)

	// A program that repeats one old password does not use up the tries.
	for range addressFailures + 1 {
		want("same wrong password again", check(c, "alice", "old-password", "192.0.2.77"), PasswordWrong)
	}
	want("right one beside it", check(c, "alice", testPassword, "192.0.2.77"), PasswordOK)

	// A colleague's failures close the address for new sign-ins only.
	for range addressFailures {
		c.byAddress.RecordFailure(office, c.nowFunc())
		c.byPair.RecordFailure("alice\x00"+office, c.nowFunc())
	}
	want("new sign-in from the office", check(c, "carol", testPassword, office), PasswordLimited)
	want("remembered password in the office", check(c, "alice", testPassword, office), PasswordOK)

	// An unrelated change does not forget it; a disabled user is out at once.
	if _, err := st.CreateGroup(context.Background(), "unrelated", ""); err != nil {
		t.Fatal(err)
	}
	want("after an unrelated change", check(c, "alice", testPassword, office), PasswordOK)
	if _, err := st.UpdateUser(context.Background(), "alice", []string{"ops"}, false, ""); err != nil {
		t.Fatal(err)
	}
	if got := check(c, "alice", testPassword, office); got == PasswordOK {
		t.Fatal("disabled user got in")
	}
	if _, err := st.UpdateUser(context.Background(), "alice", []string{"ops"}, true, ""); err != nil {
		t.Fatal(err)
	}

	// Guessing at a remembered password from its own address has an end, but
	// repeating one wrong password does not count as guessing.
	for range refusedGuesses + 1 {
		want("old password again", check(c, "alice", "old-password", office), PasswordLimited)
	}
	want("after an old password", check(c, "alice", testPassword, office), PasswordOK)
	for i := range refusedGuesses {
		want("guess", check(c, "alice", fmt.Sprint("guess-", i), office), PasswordLimited)
	}
	want("while someone guesses", check(c, "alice", testPassword, office), PasswordLimited)

	// Many addresses against one name: only known addresses go on.
	c = NewPasswordChecker(st)
	want("sign-in", check(c, "alice", testPassword, phone), PasswordOK)
	for range nameFailures {
		c.byName.RecordFailure("alice", c.nowFunc())
	}
	later := time.Now().Add(rememberFor + time.Minute)
	c.nowFunc = func() time.Time { return later }
	for range nameFailures {
		c.byName.RecordFailure("alice", later)
	}
	want("known address, password no longer remembered", check(c, "alice", testPassword, phone), PasswordOK)
	want("new address", check(c, "alice", testPassword, stranger), PasswordLimited)

	// A new password counts at once.
	hash, _ := HashPassword("another-password")
	if err := st.SetUserSSO(context.Background(), users["alice"].ID, hash); err != nil {
		t.Fatal(err)
	}
	want("old password", check(c, "alice", testPassword, phone), PasswordWrong)
	want("new password", check(c, "alice", "another-password", phone), PasswordOK)
}

func TestPasswordMemoryIsBounded(t *testing.T) {
	c := NewPasswordChecker(nil)
	now := time.Now()
	for i := range 3 * maxLimiterBuckets {
		key := fmt.Sprint(i)
		c.byPair.RecordFailure(key, now)
		c.remember(key, [32]byte{}, "h", now.Add(time.Duration(i)))
	}
	for range 1000 {
		c.byName.RecordFailure("alice", now)
	}
	if len(c.byPair.buckets) > maxLimiterBuckets || len(c.signIns) > maxSignIns || len(c.byName.buckets["alice"]) > nameFailures+spareFailures {
		t.Fatalf("grew to %d, %d, %d", len(c.byPair.buckets), len(c.signIns), len(c.byName.buckets["alice"]))
	}
	if !c.knownAddress(fmt.Sprint(3*maxLimiterBuckets-1), now) {
		t.Fatal("the newest sign-in is gone")
	}
}

// startCheck runs a check and returns once Argon2id is running.
func startCheck(c *PasswordChecker, ctx context.Context, password string) chan PasswordStatus {
	out := make(chan PasswordStatus, 1)
	go func() {
		out <- c.Check(ctx, "alice", password, "192.0.2.1", func(PasswordResult) {}).Status
	}()
	for len(c.slots) == 0 {
		time.Sleep(time.Millisecond)
	}
	time.Sleep(5 * time.Millisecond)
	return out
}

func TestUserChangedDuringCheck(t *testing.T) {
	ctx := context.Background()
	st, users := newPasswordFixture(t)
	newHash, _ := HashPassword("another-password")

	c := NewPasswordChecker(st)
	res := startCheck(c, ctx, testPassword)
	_ = st.SetUserSSO(ctx, users["alice"].ID, newHash)
	if got := <-res; got != PasswordWrong {
		t.Fatalf("password replaced during the check: got %d", got)
	}
	oldHash, _ := HashPassword(testPassword)
	_ = st.SetUserSSO(ctx, users["alice"].ID, oldHash)
	res = startCheck(c, ctx, "another-password")
	_ = st.SetUserSSO(ctx, users["alice"].ID, newHash)
	if got := <-res; got != PasswordOK {
		t.Fatalf("password became right during the check: got %d", got)
	}
	c = NewPasswordChecker(st)
	res = startCheck(c, ctx, "another-password")
	_, _ = st.UpdateUser(ctx, "alice", []string{"ops"}, false, "")
	if got := <-res; got != PasswordWrong {
		t.Fatalf("user disabled during the check: got %d", got)
	}
}

func TestCancelledCheckDoesNotFailOthers(t *testing.T) {
	st, _ := newPasswordFixture(t)
	c := NewPasswordChecker(st)
	for range cap(c.slots) {
		c.slots <- struct{}{}
	}
	ctx, cancel := context.WithCancel(context.Background())
	first, second := make(chan PasswordStatus, 1), make(chan PasswordStatus, 1)
	go func() {
		first <- c.Check(ctx, "alice", testPassword, "192.0.2.1", func(PasswordResult) {}).Status
	}()
	for {
		c.mu.Lock()
		n := len(c.inflight)
		c.mu.Unlock()
		if n == 1 {
			break
		}
		time.Sleep(time.Millisecond)
	}
	go func() { second <- check(c, "alice", testPassword, "192.0.2.1") }()
	time.Sleep(20 * time.Millisecond)
	cancel()
	<-first
	<-c.slots
	if got := <-second; got != PasswordOK {
		t.Fatalf("second request got %d", got)
	}
}

func TestAddressKey(t *testing.T) {
	for in, want := range map[string]string{
		"192.0.2.1": "192.0.2.1", "::ffff:192.0.2.1": "192.0.2.1",
		"2001:db8:1:2:3::4": "2001:db8:1:2::/64", "2001:db8:1:2:ffff::9": "2001:db8:1:2::/64", "fe80::1%eth0": "fe80::/64",
	} {
		if got := addressKey(in); got != want {
			t.Errorf("addressKey(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestWaitText(t *testing.T) {
	for wait, want := range map[time.Duration]string{
		0: "Wait 1 second ", 89 * time.Second: "Wait 89 seconds ", 90 * time.Second: "Wait 2 minutes ", 299 * time.Second: "Wait 5 minutes ",
	} {
		if got := WaitText(wait); !strings.HasPrefix(got, want) {
			t.Errorf("WaitText(%v) = %q", wait, got)
		}
	}
}

func TestVerifyRefusalsAndPasswordPrompt(t *testing.T) {
	ctx := context.Background()
	st, users := newPasswordFixture(t)
	const secret = "s"
	v := NewVerifier(st, secret)
	logDir := t.TempDir()
	logger, err := logging.Open(logDir, logging.Policy{MaxSizeMB: 1, MaxTotalMB: 1, TTLDays: 1})
	if err != nil {
		t.Fatal(err)
	}
	v.SetLogger(logger)
	if _, err := st.CreateGroup(ctx, "secret", ""); err != nil {
		t.Fatal(err)
	}
	for name, group := range map[string]string{"wiki": "ops", "vault": "secret"} {
		if _, err := st.CreateProject(ctx, store.ProjectInput{
			Name: name, Domains: []string{name + ".example.com"}, Upstream: "127.0.0.1:3000", Enabled: true,
			AuthMode: store.AuthModeProtected, SSOEnabled: true, Groups: []string{group}, GroupsMatch: store.MatchAny,
		}); err != nil {
			t.Fatal(err)
		}
	}
	basic := func(name, password string) string {
		return "Basic " + base64.StdEncoding.EncodeToString([]byte(name+":"+password))
	}
	do := func(host, uri string, headers ...string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, "/internal/verify", nil)
		r.Header.Set("X-Aegis-Internal-Secret", secret)
		r.Header.Set("X-Forwarded-Host", host+".example.com")
		r.Header.Set("X-Forwarded-Uri", uri)
		r.Header.Set("X-Forwarded-Method", http.MethodGet)
		r.Header.Set("X-Forwarded-For", "192.0.2.1")
		for i := 0; i < len(headers); i += 2 {
			r.Header.Set(headers[i], headers[i+1])
		}
		w := httptest.NewRecorder()
		v.HandleVerify(w, r)
		return w
	}
	alice := basic("alice", testPassword)

	// WebKit's Latin-1 passwords work.
	if w := do("wiki", "/", "Authorization", basic("alice", "gr\xfcn-stra\xdfe1")); w.Code != http.StatusOK {
		t.Fatalf("Latin-1 password: %d", w.Code)
	}

	// Changes sent by other sites are refused, everything else goes on.
	for _, tc := range []struct {
		headers []string
		want    int
	}{
		{[]string{"X-Forwarded-Method", "POST", "Sec-Fetch-Site", "cross-site"}, 403},
		{[]string{"X-Forwarded-Method", "POST", "Sec-Fetch-Site", "same-site"}, 200},
		{[]string{"X-Forwarded-Method", "POST"}, 200},
		{[]string{"X-Forwarded-Method", "POST", "Origin", "https://evil.test"}, 403},
		{[]string{"X-Forwarded-Method", "POST", "Origin", "https://example.com.evil.test"}, 403},
		{[]string{"X-Forwarded-Method", "POST", "Origin", "null"}, 403},
		{[]string{"X-Forwarded-Method", "POST", "Origin", "https://vault.example.com"}, 200},
		{[]string{"Upgrade", "websocket", "Origin", "https://evil.test"}, 403},
		{[]string{"Upgrade", "websocket", "Origin", "https://wiki.example.com"}, 200},
		{[]string{"X-Forwarded-Method", "CONNECT", "Sec-WebSocket-Version", "13", "Origin", "https://evil.test"}, 403},
		{[]string{"Sec-Fetch-Site", "cross-site"}, 200},
	} {
		if w := do("wiki", "/", append(tc.headers, "Authorization", alice)...); w.Code != tc.want {
			t.Errorf("%v: got %d, want %d", tc.headers, w.Code, tc.want)
		}
	}

	// People get a page, programs JSON, with the same status and headers.
	html := []string{"Accept", "text/html,*/*", "Sec-Fetch-Mode", "navigate"}
	w := do("wiki", "/", html...)
	if w.Code != 401 || !strings.Contains(w.Header().Get("WWW-Authenticate"), "Basic") || !strings.Contains(w.Body.String(), "You are not signed in") ||
		w.Header().Get("Content-Security-Policy") != RefusalPolicy {
		t.Fatalf("401 page: %d %v %s", w.Code, w.Header(), w.Body)
	}
	for _, headers := range [][]string{{"Accept", "*/*"}, {"Accept", "text/html", "Sec-Fetch-Mode", "cors"}} {
		if w := do("wiki", "/", headers...); w.Body.String() != "{\"detail\":\"Authentication required.\"}\n" {
			t.Fatalf("%v: %s", headers, w.Body)
		}
	}
	if w := do("wiki", "/api/x", html...); !strings.HasPrefix(w.Body.String(), "{") {
		t.Fatalf("/api/: %s", w.Body)
	}
	if w := do("vault", "/", append(html, "Authorization", alice)...); w.Code != 403 || !strings.Contains(w.Body.String(), "signed in as alice") {
		t.Fatalf("403 page: %d %s", w.Code, w.Body)
	}

	// A name that matches no user is not logged.
	do("wiki", "/", "Authorization", basic("my-secret-typed-here", "x"))
	raw, err := os.ReadFile(filepath.Join(logDir, "aegis.log"))
	if err != nil {
		t.Fatal(err)
	}
	if text := string(raw); strings.Contains(text, "typed-here") || !strings.Contains(text, `"unknown"`) || !strings.Contains(text, `"alice"`) {
		t.Fatalf("log: %s", text)
	}

	// With the portal: signed in there without access goes to its page.
	_ = st.SetSSOConfig(ctx, store.SSOConfig{Enabled: true, Host: "auth.example.com", SessionTTLSec: 3600})
	token, hash, _ := GenerateSessionToken()
	if _, err := st.CreateSSOSession(ctx, users["alice"].ID, hash, "", "", time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	cookie := SessionCookieName + "=" + token
	w = do("vault", "/a?b=1", append(html, "Cookie", cookie)...)
	if w.Code != 302 || w.Header().Get("Location") != "https://auth.example.com/denied?next=https%3A%2F%2Fvault.example.com%2Fa%3Fb%3D1" {
		t.Fatalf("denied: %d %s", w.Code, w.Header().Get("Location"))
	}
	if w := do("vault", "/", "Cookie", cookie); w.Code != 403 || w.Body.String() != "{\"detail\":\"Insufficient permissions.\"}\n" {
		t.Fatalf("denied program: %d %s", w.Code, w.Body)
	}
}

// One way in is enough, for every pair of methods and in both directions, and
// two people without access do not add up to one with it.
func TestVerifyTriesEveryMethod(t *testing.T) {
	ctx := context.Background()
	st, users := newPasswordFixture(t) // alice gets access, carol does not
	if _, err := st.CreateGroup(ctx, "guests", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := st.UpdateUser(ctx, "carol", []string{"guests"}, true, ""); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	key, err := st.InsertCAKey(ctx, store.CARoleActive, "CERT", "/ca.key", "fp", "01", now.Add(-time.Hour), now.Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	credentials := map[string]map[string][2]string{"mtls": {}, "sso": {}, "token": {}, "basic": {}}
	for name, u := range users {
		if err := st.SetUserMTLS(ctx, u.ID, key.ID, name, "fp-"+name, "PEM", now.Add(-time.Hour), now.Add(time.Hour), false); err != nil {
			t.Fatal(err)
		}
		session, hash, _ := GenerateSessionToken()
		if _, err := st.CreateSSOSession(ctx, u.ID, hash, "", "", now.Add(time.Hour)); err != nil {
			t.Fatal(err)
		}
		token, prefix, tokenHash, _ := GenerateToken()
		if err := st.SetUserToken(ctx, u.ID, prefix, tokenHash, nil, false); err != nil {
			t.Fatal(err)
		}
		credentials["mtls"][name] = [2]string{"X-Aegis-Client-Fingerprint", "fp-" + name}
		credentials["sso"][name] = [2]string{"Cookie", SessionCookieName + "=" + session}
		credentials["token"][name] = [2]string{"Aegis-Token", token}
		credentials["basic"][name] = [2]string{"Authorization", "Basic " + base64.StdEncoding.EncodeToString([]byte(name+":"+testPassword))}
	}
	for _, p := range []struct {
		domain string
		match  string
		groups []string
	}{{"any.example.com", store.MatchAny, []string{"ops"}}, {"all.example.com", store.MatchAll, []string{"ops", "guests"}}} {
		if _, err := st.CreateProject(ctx, store.ProjectInput{
			Name: p.domain, Domains: []string{p.domain}, Upstream: "127.0.0.1:3000", Enabled: true, AuthMode: store.AuthModeProtected,
			MTLSEnabled: true, SSOEnabled: true, TokenEnabled: true, Groups: p.groups, GroupsMatch: p.match,
		}); err != nil {
			t.Fatal(err)
		}
	}
	v := NewVerifier(st, "s")
	do := func(host string, page bool, headers ...[2]string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, "/internal/verify", nil)
		r.Header.Set("X-Aegis-Internal-Secret", "s")
		r.Header.Set("X-Forwarded-Host", host)
		r.Header.Set("X-Forwarded-Method", http.MethodGet)
		if page {
			r.Header.Set("Accept", "text/html")
		}
		for _, h := range headers {
			r.Header.Set(h[0], h[1])
		}
		w := httptest.NewRecorder()
		v.HandleVerify(w, r)
		return w
	}

	for _, portal := range []bool{true, false} {
		methods := []string{"mtls", "sso", "token"}
		if !portal {
			methods[1] = "basic"
		}
		if err := st.SetSSOConfig(ctx, store.SSOConfig{Enabled: portal, Host: "auth.example.com", SessionTTLSec: 3600}); err != nil {
			t.Fatal(err)
		}
		for _, no := range methods {
			w := do("any.example.com", true, credentials[no]["carol"])
			if no == "sso" {
				if w.Code != 302 || !strings.HasPrefix(w.Header().Get("Location"), "https://auth.example.com/denied?") {
					t.Errorf("sso alone: %d %s", w.Code, w.Header().Get("Location"))
				}
			} else if w.Code != 403 || !strings.Contains(w.Body.String(), "signed in as carol") {
				t.Errorf("%s alone: %d %s", no, w.Code, w.Body)
			}
			for _, yes := range methods {
				if yes == no {
					continue
				}
				w := do("any.example.com", false, credentials[no]["carol"], credentials[yes]["alice"])
				if w.Code != 200 || w.Header().Get(store.HeaderUser) != "alice" || w.Header().Get(store.HeaderAuthMethod) != yes || w.Header().Get(store.HeaderGroups) != "ops" {
					t.Errorf("%s refused, %s allowed: %d %v", no, yes, w.Code, w.Header())
				}
				if w := do("any.example.com", false, credentials[no]["carol"], credentials[yes]["carol"]); w.Code != 403 {
					t.Errorf("%s and %s refused: %d", no, yes, w.Code)
				}
				if w := do("all.example.com", false, credentials[no]["carol"], credentials[yes]["alice"]); w.Code != 403 {
					t.Errorf("%s and %s with half the groups each: %d", no, yes, w.Code)
				}
			}
		}
	}

	// A refused token sent as Basic Auth is not a wrong password.
	token := [2]string{"Authorization", "Basic " + base64.StdEncoding.EncodeToString([]byte("carol:"+credentials["token"]["carol"][1]))}
	for range pairFailures + 1 {
		if w := do("any.example.com", false, token); w.Code != 403 {
			t.Fatalf("refused token as Basic: %d", w.Code)
		}
	}

	// Another site can make a browser send a certificate, and a token or
	// password it remembered from its prompt. Those open nothing for a change;
	// a session (its cookie is not sent then) and a token a program sets do.
	change := [][2]string{{"X-Forwarded-Method", "POST"}, {"Sec-Fetch-Site", "cross-site"}}
	remembered := [2]string{"Authorization", "Basic " + base64.StdEncoding.EncodeToString([]byte("alice:"+credentials["token"]["alice"][1]))}
	for name, tc := range map[string]struct {
		credential [2]string
		want       int
	}{
		"mtls": {credentials["mtls"]["alice"], 403}, "basic": {credentials["basic"]["alice"], 403},
		"token as Basic": {remembered, 403}, "token": {credentials["token"]["alice"], 200},
	} {
		if w := do("any.example.com", false, append(change, tc.credential)...); w.Code != tc.want {
			t.Errorf("%s, change from another site: got %d, want %d", name, w.Code, tc.want)
		}
		if w := do("any.example.com", false, change[0], tc.credential); w.Code != 200 {
			t.Errorf("%s, own change: %d", name, w.Code)
		}
	}
}

func TestPasswordLengthCountsCharacters(t *testing.T) {
	if _, err := HashPassword("пароль"); err == nil { // 6 characters, 12 bytes
		t.Error("a password of 6 characters was taken")
	}
	long := strings.Repeat("ж", MaxPasswordLen)
	hash, err := HashPassword(long)
	if err != nil || !VerifyPassword(long, hash) {
		t.Errorf("a password of %d characters: %v", MaxPasswordLen, err)
	}
	if _, err := HashPassword(long + "ж"); err == nil {
		t.Error("a longer one was taken")
	}
}
