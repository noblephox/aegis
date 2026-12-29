package auth

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"html/template"
	"math"
	"net/http"
	"strings"
	"time"
)

const (
	refusalStyle = `:root{color-scheme:light dark}body{font:1rem/1.5 system-ui,sans-serif;max-width:32rem;margin:20vh auto 0;padding:0 1.5rem;overflow-wrap:anywhere}h1{font-size:1.25rem;line-height:1.3}`

	personInCharge = "the person who runs this server"
)

var (
	// RefusalPolicy is the Content-Security-Policy of a page from RefusalPage.
	RefusalPolicy = func() string {
		sum := sha256.Sum256([]byte(refusalStyle))
		return "default-src 'none'; style-src 'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) +
			"'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
	}()

	refusalTemplate = template.Must(template.New("refusal").Parse(
		`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>{{.Title}}</title><style>` +
			refusalStyle + `</style></head><body><h1>{{.Title}}</h1>{{range .Text}}<p>{{.}}</p>{{end}}</body></html>`))
)

// RefusalPage is the page a person sees in place of a site: what happened,
// and what to do about it.
func RefusalPage(title string, text ...string) string {
	var b bytes.Buffer
	_ = refusalTemplate.Execute(&b, struct {
		Title string
		Text  []string
	}{title, text})
	return b.String()
}

// refuse answers a page load in a browser with a page, and everything else
// with JSON. Headers set before, such as Retry-After, go out with both.
func refuse(w http.ResponseWriter, r *http.Request, status int, detail, title string, text ...string) {
	if !isPageLoad(r) {
		writeJSONError(w, status, detail)
		return
	}
	WriteRefusalPage(w, status, title, text...)
}

// WriteRefusalPage answers with RefusalPage, whoever asks.
func WriteRefusalPage(w http.ResponseWriter, status int, title string, text ...string) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", RefusalPolicy)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	_, _ = w.Write([]byte(RefusalPage(title, text...)))
}

// isPageLoad is stricter than isBrowserNavigation: scripts that ask for HTML
// are not people.
func isPageLoad(r *http.Request) bool {
	mode := r.Header.Get("Sec-Fetch-Mode")
	return isBrowserNavigation(r) && (mode == "" || strings.EqualFold(mode, "navigate")) &&
		strings.Contains(strings.ToLower(r.Header.Get("Accept")), "text/html")
}

// WaitText says how long to wait, in minutes from 90 seconds up.
func WaitText(wait time.Duration) string {
	n, unit := waitSeconds(wait), "second"
	if n >= 90 {
		n, unit = (n+59)/60, "minute"
	}
	if n != 1 {
		unit += "s"
	}
	return fmt.Sprintf("Wait %d %s before trying again.", n, unit)
}

func waitSeconds(wait time.Duration) int {
	return max(1, int(math.Ceil(wait.Seconds())))
}

func writeJSONError(w http.ResponseWriter, status int, detail string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"detail": detail})
}
