package caddy

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"sort"
	"strings"
	"time"
)

// DiscoveredSite represents a live hostname observed in Caddy's running HTTP config.
type DiscoveredSite struct {
	Domain    string   `json:"domain"`
	Upstreams []string `json:"upstreams"`
}

// Client communicates with stock Caddy's Admin API over a Unix domain socket.
type Client struct {
	sockPath   string
	httpClient *http.Client
}

func NewClient(sockPath string) *Client {
	transport := &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			var d net.Dialer
			return d.DialContext(ctx, "unix", sockPath)
		},
	}
	return &Client{
		sockPath: sockPath,
		httpClient: &http.Client{
			Transport: transport,
			Timeout:   15 * time.Second,
		},
	}
}

// Ping checks whether Caddy's Admin API is reachable.
func (c *Client) Ping(ctx context.Context) bool {
	return c != nil && c.sockPath != "" && c.ping(ctx) == nil
}

// ping gives up soon: a Caddy that hangs must not hold up everybody who asks.
func (c *Client) ping(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://unix/config/", nil)
	if err != nil {
		return err
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("connect to caddy admin socket %q: %w", c.sockPath, err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return &RefusedError{Status: resp.StatusCode, Msg: resp.Status}
	}
	return nil
}

// LoadCaddyfile sends a complete Caddyfile to Caddy's `/load` endpoint for validation and zero-downtime reload.
func (c *Client) LoadCaddyfile(ctx context.Context, caddyfile []byte) error {
	return c.loadCaddyfile(ctx, caddyfile, false)
}

// ReloadCaddyfile forces Caddy to re-provision the config even when the adapted
// JSON is unchanged (required after updating external files such as ca.pem).
func (c *Client) ReloadCaddyfile(ctx context.Context, caddyfile []byte) error {
	return c.loadCaddyfile(ctx, caddyfile, true)
}

func (c *Client) loadCaddyfile(ctx context.Context, caddyfile []byte, force bool) error {
	return c.post(ctx, "/load", caddyfile, force)
}

// Adapt has Caddy read a Caddyfile, with what it imports, and change nothing.
func (c *Client) Adapt(ctx context.Context, caddyfile []byte) error {
	return c.post(ctx, "/adapt", caddyfile, false)
}

func (c *Client) post(ctx context.Context, path string, caddyfile []byte, force bool) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "http://unix"+path, bytes.NewReader(caddyfile))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "text/caddyfile")
	if force {
		req.Header.Set("Cache-Control", "must-revalidate")
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("connect to caddy admin socket %q: %w", c.sockPath, err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 16*1024))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg := strings.TrimSpace(string(body))
		if msg == "" {
			msg = resp.Status
		}
		return &RefusedError{Status: resp.StatusCode, Msg: msg}
	}
	return nil
}

// RefusedError means Caddy answered and did not take the config: it goes on
// with the one it has. Any other error means Caddy could not be reached.
type RefusedError struct {
	Status int
	Msg    string
}

func (e *RefusedError) Error() string {
	return fmt.Sprintf("caddy reload failed (%d): %s", e.Status, e.Msg)
}

// DiscoverSites queries Caddy's running HTTP servers and returns all configured hostnames and upstreams.
func (c *Client) DiscoverSites(ctx context.Context) ([]DiscoveredSite, error) {
	if c == nil || c.sockPath == "" {
		return []DiscoveredSite{}, nil
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://unix/config/apps/http/servers", nil)
	if err != nil {
		return nil, err
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("query caddy servers: %w", err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4*1024*1024))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode == http.StatusNotFound || len(bytes.TrimSpace(body)) == 0 || string(bytes.TrimSpace(body)) == "null" {
		return []DiscoveredSite{}, nil
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("caddy config query failed (%d): %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}

	var servers map[string]struct {
		Routes []caddyRoute `json:"routes"`
	}
	if err := json.Unmarshal(body, &servers); err != nil {
		return nil, fmt.Errorf("parse caddy servers config: %w", err)
	}

	siteMap := make(map[string]*DiscoveredSite)
	for _, srv := range servers {
		walkRoutes(srv.Routes, nil, siteMap)
	}

	out := make([]DiscoveredSite, 0, len(siteMap))
	for _, s := range siteMap {
		sort.Strings(s.Upstreams)
		out = append(out, *s)
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].Domain < out[j].Domain
	})
	return out, nil
}

type caddyRoute struct {
	Match  []map[string]json.RawMessage `json:"match"`
	Handle []map[string]json.RawMessage `json:"handle"`
}

func walkRoutes(routes []caddyRoute, inheritedHosts []string, acc map[string]*DiscoveredSite) {
	for _, rt := range routes {
		hosts := extractHosts(rt.Match)
		if len(hosts) == 0 {
			hosts = inheritedHosts
		}
		var upstreams []string
		for _, h := range rt.Handle {
			var hName string
			if raw, ok := h["handler"]; ok {
				_ = json.Unmarshal(raw, &hName)
			}
			switch hName {
			case "reverse_proxy":
				if rawUp, ok := h["upstreams"]; ok {
					var ups []struct {
						Dial string `json:"dial"`
					}
					if err := json.Unmarshal(rawUp, &ups); err == nil {
						for _, u := range ups {
							if u.Dial != "" {
								upstreams = append(upstreams, u.Dial)
							}
						}
					}
				}
			case "subroute":
				if rawSub, ok := h["routes"]; ok {
					var sub []caddyRoute
					if err := json.Unmarshal(rawSub, &sub); err == nil {
						walkRoutes(sub, hosts, acc)
					}
				}
			}
		}
		for _, host := range hosts {
			d := NormalizeDomain(host)
			if d == "" {
				continue
			}
			entry, ok := acc[d]
			if !ok {
				entry = &DiscoveredSite{Domain: d, Upstreams: []string{}}
				acc[d] = entry
			}
			for _, u := range upstreams {
				if !containsStr(entry.Upstreams, u) {
					entry.Upstreams = append(entry.Upstreams, u)
				}
			}
		}
	}
}

func extractHosts(matchers []map[string]json.RawMessage) []string {
	var hosts []string
	for _, m := range matchers {
		raw, ok := m["host"]
		if !ok {
			continue
		}
		var h []string
		if err := json.Unmarshal(raw, &h); err == nil {
			hosts = append(hosts, h...)
		}
	}
	return hosts
}

func containsStr(list []string, target string) bool {
	for _, s := range list {
		if s == target {
			return true
		}
	}
	return false
}
