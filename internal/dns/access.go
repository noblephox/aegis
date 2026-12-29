package dns

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"
)

// States of a token.
const (
	TokenOK       = "ok"       // it can read and change the records
	TokenRefused  = "refused"  // it can't: another one is needed
	TokenReadOnly = "readonly" // it can only read them
	TokenPending  = "pending"  // it can, but the domain does not use Cloudflare yet
	TokenUnknown  = "unknown"  // Cloudflare did not answer
)

// Access is what a token can do for a domain.
type Access struct {
	State     string     `json:"state"`
	Detail    string     `json:"detail,omitempty"`
	Zone      string     `json:"zone,omitempty"` // the domain itself, or the one above it
	ExpiresOn *time.Time `json:"expires_on,omitempty"`
	CheckedAt time.Time  `json:"checked_at"`
}

// Works reports whether the records can be read with the token.
func (a Access) Works() bool { return a.State != TokenRefused && a.State != TokenUnknown }

// CheckToken asks Cloudflare what the token can do for domain. It changes
// nothing there.
func CheckToken(ctx context.Context, cf Cloudflare, domain string) (Access, Zone) {
	a := Access{State: TokenOK, CheckedAt: time.Now().UTC().Truncate(time.Second)}
	zone, err := cf.FindZone(ctx, domain)
	if err != nil {
		var no refusal
		a.State, a.Detail = TokenUnknown, sentence(err.Error())
		if errors.As(err, &no) {
			a.State = TokenRefused
		}
		return a, zone
	}
	a.Zone, a.ExpiresOn = zone.Name, cf.expiry(ctx, zone.Account.ID)
	switch {
	case !zone.CanEdit():
		a.State, a.Detail = TokenReadOnly, "The token can only read the records. Aegis needs the permission Zone / DNS / Edit."
	case zone.Status != "active" && zone.Status != "":
		a.State, a.Detail = TokenPending, zone.Name+" does not use Cloudflare yet, so its records there have no effect."
		if len(zone.NameServers) > 0 {
			a.Detail += " Set these name servers where you bought it: " + strings.Join(zone.NameServers, ", ") + "."
		}
	}
	return a, zone
}

// expiry is when the token ends, if it does and Cloudflare tells: it knows
// tokens of a person and tokens of an account, each at its own address.
func (c Cloudflare) expiry(ctx context.Context, account string) *time.Time {
	paths := []string{"/user/tokens/verify"}
	if account != "" {
		paths = append(paths, "/accounts/"+account+"/tokens/verify")
	}
	for _, path := range paths {
		var token struct {
			ExpiresOn *time.Time `json:"expires_on"`
		}
		if _, err := c.call(ctx, http.MethodGet, path, nil, nil, &token); err == nil {
			return token.ExpiresOn
		}
	}
	return nil
}

func sentence(s string) string {
	return strings.ToUpper(s[:1]) + s[1:] + "."
}
