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
	HasAegis  bool     `json:"has_aegis"`
}

// Client communicates with Caddy's Admin API over a Unix domain socket.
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

// LoadCaddyfile sends a complete Caddyfile to Caddy's `/load` endpoint for validation and zero-downtime reload.
func (c *Client) LoadCaddyfile(ctx context.Context, caddyfile []byte) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "http://unix/load", bytes.NewReader(caddyfile))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "text/caddyfile")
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
		return fmt.Errorf("caddy reload failed (%d): %s", resp.StatusCode, msg)
	}
	return nil
}

// AegisAppConfig represents relevant fields read from Caddy's `/config/apps/aegis`.
type AegisAppConfig struct {
	Scope        string `json:"scope"`
	HeaderPrefix string `json:"header_prefix"`
}

// GetAegisAppConfig queries Caddy's Admin API for the configured Aegis scope and header prefix.
func (c *Client) GetAegisAppConfig(ctx context.Context) (cfg AegisAppConfig, reachable bool) {
	cfg.HeaderPrefix = "X-Aegis"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://unix/config/apps/aegis", nil)
	if err != nil {
		return cfg, false
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return cfg, false
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
	if resp.StatusCode == http.StatusNotFound {
		return cfg, true
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return cfg, false
	}
	var parsed AegisAppConfig
	if err := json.Unmarshal(body, &parsed); err == nil {
		cfg.Scope = parsed.Scope
		if strings.TrimSpace(parsed.HeaderPrefix) != "" {
			cfg.HeaderPrefix = strings.TrimSpace(parsed.HeaderPrefix)
		}
	}
	return cfg, true
}

// GetAegisScope checks whether Caddy's Admin API is reachable and returns the configured Aegis scope (if any).
func (c *Client) GetAegisScope(ctx context.Context) (scope string, reachable bool) {
	cfg, ok := c.GetAegisAppConfig(ctx)
	return cfg.Scope, ok
}

// DiscoverSites queries Caddy's running HTTP servers and returns all configured hostnames,
// their detected reverse_proxy upstreams, and whether an aegis handler is present.
func (c *Client) DiscoverSites(ctx context.Context) ([]DiscoveredSite, error) {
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
		hasAegis := false
		for _, h := range rt.Handle {
			var hName string
			if raw, ok := h["handler"]; ok {
				_ = json.Unmarshal(raw, &hName)
			}
			switch hName {
			case "aegis":
				hasAegis = true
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
				entry = &DiscoveredSite{Domain: d}
				acc[d] = entry
			}
			if hasAegis {
				entry.HasAegis = true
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
