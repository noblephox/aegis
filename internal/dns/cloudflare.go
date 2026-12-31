// Package dns points names at this server: it checks where a name leads, and
// keeps the records of domains that are managed at Cloudflare.
package dns

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
)

// A variable, so that a build for trying things out can have another one:
// go build -ldflags "-X github.com/noblephox/aegis/internal/dns.cloudflareAPI=http://127.0.0.1:8053".
var cloudflareAPI = "https://api.cloudflare.com/client/v4"

// Cloudflare is one API token.
type Cloudflare struct {
	Token string
	Base  string // for tests
}

// Record is a DNS record at Cloudflare.
type Record struct {
	ID      string `json:"id,omitempty"`
	Type    string `json:"type"`
	Name    string `json:"name"`
	Content string `json:"content"`
	Proxied bool   `json:"proxied"`
	TTL     int    `json:"ttl"`
	Comment string `json:"comment"`
	// Of MX records and the like.
	Priority *int `json:"priority,omitempty"`
}

// Zone is a domain as Cloudflare has it.
type Zone struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Status      string   `json:"status"` // "active" once its name servers are Cloudflare's
	Permissions []string `json:"permissions"`
	NameServers []string `json:"name_servers"`
	Account     struct {
		ID string `json:"id"`
	} `json:"account"`
}

// refusal is an answer that stays the same until somebody changes the token.
type refusal struct{ msg string }

func (e refusal) Error() string { return e.msg }

var client = &http.Client{Timeout: 15 * time.Second}

func (c Cloudflare) call(ctx context.Context, method, path string, query url.Values, body, result any) (pages int, err error) {
	base := c.Base
	if base == "" {
		base = cloudflareAPI
	}
	if len(query) > 0 {
		path += "?" + query.Encode()
	}
	var rd io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return 0, err
		}
		rd = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, base+path, rd)
	if err != nil {
		return 0, err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		var ue *url.Error
		if errors.As(err, &ue) {
			err = ue.Err
		}
		return 0, fmt.Errorf("Cloudflare cannot be reached: %w", err)
	}
	defer resp.Body.Close()
	var out struct {
		Success bool `json:"success"`
		Errors  []struct {
			Message string `json:"message"`
		} `json:"errors"`
		Result     json.RawMessage `json:"result"`
		ResultInfo struct {
			TotalPages int `json:"total_pages"`
		} `json:"result_info"`
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return 0, err
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return 0, fmt.Errorf("Cloudflare answered with HTTP %d", resp.StatusCode)
	}
	if !out.Success {
		if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden || resp.StatusCode == http.StatusBadRequest && strings.HasPrefix(path, "/zones?") {
			return 0, refusal{"Cloudflare does not accept the token. It needs the permission Zone / DNS / Edit for this domain"}
		}
		msg := fmt.Sprintf("HTTP %d", resp.StatusCode)
		if len(out.Errors) > 0 {
			msg = out.Errors[0].Message
		}
		return 0, errors.New("Cloudflare refused: " + msg)
	}
	if result != nil {
		return out.ResultInfo.TotalPages, json.Unmarshal(out.Result, result)
	}
	return out.ResultInfo.TotalPages, nil
}

// FindZone returns the zone that holds domain: its own, or one above it.
func (c Cloudflare) FindZone(ctx context.Context, domain string) (Zone, error) {
	for name := domain; strings.Contains(name, "."); _, name, _ = strings.Cut(name, ".") {
		var zones []Zone
		if _, err := c.call(ctx, http.MethodGet, "/zones", url.Values{"name": {name}}, nil, &zones); err != nil {
			return Zone{}, err
		}
		for _, z := range zones {
			if z.Name == name {
				return z, nil
			}
		}
	}
	return Zone{}, refusal{fmt.Sprintf("this token does not see %s at Cloudflare. Add the domain there first, or give the token access to it", domain)}
}

// CanEdit reports whether the token may change the records. Cloudflare says
// what it may do; without a word about it, trying is the only way to know.
func (z Zone) CanEdit() bool {
	return len(z.Permissions) == 0 || slices.Contains(z.Permissions, "#dns_records:edit")
}

// AllRecords lists the records of a zone, of every type.
func (c Cloudflare) AllRecords(ctx context.Context, zone string, filter url.Values) ([]Record, error) {
	var all []Record
	for page := 1; ; page++ {
		q := url.Values{"per_page": {"1000"}, "page": {fmt.Sprint(page)}}
		for k, v := range filter {
			q[k] = v
		}
		var part []Record
		pages, err := c.call(ctx, http.MethodGet, "/zones/"+zone+"/dns_records", q, nil, &part)
		if err != nil {
			return nil, err
		}
		all = append(all, part...)
		if page >= pages {
			return all, nil
		}
	}
}

// Records lists the address records of a zone: those of one name, or all
// that Aegis made with this mark.
func (c Cloudflare) Records(ctx context.Context, zone string, filter url.Values) ([]Record, error) {
	all, err := c.AllRecords(ctx, zone, filter)
	return slices.DeleteFunc(all, func(r Record) bool { return r.Type != "A" && r.Type != "AAAA" && r.Type != "CNAME" }), err
}

func (c Cloudflare) Save(ctx context.Context, zone string, r Record) error {
	method, path := http.MethodPost, "/zones/"+zone+"/dns_records"
	if r.ID != "" {
		method, path = http.MethodPut, path+"/"+r.ID
	}
	_, err := c.call(ctx, method, path, nil, r, nil)
	return err
}

func (c Cloudflare) Delete(ctx context.Context, zone, id string) error {
	_, err := c.call(ctx, http.MethodDelete, "/zones/"+zone+"/dns_records/"+id, nil, nil, nil)
	return err
}

// ---------- Proofs for certificates ----------

const proofPrefix = "_acme-challenge."

// AddProof makes the TXT record that shows a certificate authority who has
// the domain.
func (c Cloudflare) AddProof(ctx context.Context, zone, name, value, mark string) error {
	_, err := c.call(ctx, http.MethodPost, "/zones/"+zone+"/dns_records", nil,
		map[string]any{"type": "TXT", "name": name, "content": `"` + value + `"`, "ttl": proofTTL, "comment": markWord + mark}, nil)
	return err
}

const proofTTL = 60 // the shortest that Cloudflare takes

// ClearProofs deletes the TXT records that AddProof made for a domain, also
// those of a daemon that died before it could.
func (c Cloudflare) ClearProofs(ctx context.Context, zone, domain, mark string) error {
	all, err := c.AllRecords(ctx, zone, url.Values{"type": {"TXT"}})
	if err != nil {
		return err
	}
	return c.deleteOwn(ctx, zone, domain, mark, all, func(r Record) bool { return r.Type == "TXT" && strings.HasPrefix(r.Name, proofPrefix) })
}
