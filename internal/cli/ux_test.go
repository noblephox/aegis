package cli

import (
	"strings"
	"testing"
	"time"

	"github.com/noblephox/aegis/internal/store"
)

func TestExpiredCredentialsAreCalledExpired(t *testing.T) {
	past, future := time.Now().Add(-time.Hour), time.Now().Add(time.Hour)
	u := store.User{Enabled: true, Groups: []string{"ops"},
		MTLS: &store.UserMTLS{NotAfter: past}, Token: &store.UserToken{ExpiresAt: &past}}
	if got := strings.Join(credentialNames(u), ","); got != "mtls (expired),token (expired)" {
		t.Fatalf("list: %s", got)
	}
	p := store.Project{Groups: []string{"ops"}, MTLSEnabled: true, TokenEnabled: true}
	if anyoneCanSignIn(p, []store.User{u}) {
		t.Fatal("expired credentials count as a way in")
	}
	u.Token.ExpiresAt = &future
	if !anyoneCanSignIn(p, []store.User{u}) || activeWord(&future) != "active" || activeWord(nil) != "active" || activeWord(&past) != "expired" {
		t.Fatal("valid credentials misread")
	}
}

func TestPortalLineTellsTheThreeStates(t *testing.T) {
	cfg := store.SSOConfig{Host: "auth.example.com", CookieDomain: ".example.com"}
	if s := portalLine(ssoState{SSOConfig: cfg, State: "waiting"}); !strings.Contains(s, "does not answer yet") || !strings.Contains(s, "docker compose up -d") {
		t.Fatalf("waiting: %s", s)
	}
	cfg.Enabled = true
	// An older daemon sends no state.
	for _, state := range []string{"", "active"} {
		if s := portalLine(ssoState{SSOConfig: cfg, State: state}); s != "https://auth.example.com (cookie scope .example.com)" {
			t.Fatalf("active: %s", s)
		}
	}
	if s := portalLine(ssoState{}); !strings.HasPrefix(s, "not set up") {
		t.Fatalf("off: %s", s)
	}
}
