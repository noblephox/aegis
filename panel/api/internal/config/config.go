package config

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	"github.com/noblephox/aegis/panel/api/internal/caddy"
)

var (
	secretTokenRe = regexp.MustCompile(`^[A-Za-z0-9_-]{32,256}$`)
	hexKey64Re    = regexp.MustCompile(`^[0-9a-fA-F]{64}$`)
)

// Config holds runtime configuration for panel-api.
type Config struct {
	Domain          string
	PanelSubdomain  string
	PanelDomain     string
	PanelGroups     []string
	PanelPort       int
	AuthPort        int
	ListenAddr      string
	APIListenAddr   string // Optional dedicated bind address for /api/* (e.g. ":8082" internal-only in Docker). Empty = serve both on ListenAddr.
	TLSMode         string // "" (default Caddy auto HTTPS) or "internal" (for local/dev testing)
	DataDir         string
	SharedDir       string
	CaddyAdminSock  string
	CaddyfilePath   string
	CaddyPanelDir   string
	SkipCaddySync   bool // true only for unit tests or dry-run without Caddy
	Secrets         Secrets
}

// Secrets are auto-generated once on first boot and persisted to <DataDir>/secrets.json (0600).
type Secrets struct {
	ProxySecret        string `json:"proxy_secret"`
	BackendToken       string `json:"backend_token"`
	InternalAuthSecret string `json:"internal_auth_secret"`
	CacheHMACKeyHex    string `json:"cache_hmac_key_hex"`
	VaultKeyHex        string `json:"vault_key_hex"`
}

// Load reads environment variables and loads or initializes persisted secrets.
func Load() (*Config, error) {
	rawDomain := strings.TrimSpace(os.Getenv("DOMAIN"))
	if rawDomain == "" {
		return nil, fmt.Errorf("DOMAIN environment variable is required")
	}
	domain, err := caddy.ValidateDomain(rawDomain)
	if err != nil {
		return nil, fmt.Errorf("DOMAIN: %w", err)
	}

	rawSub := strings.TrimSpace(os.Getenv("AEGIS_PANEL_SUBDOMAIN"))
	if rawSub == "" {
		rawSub = "aegis"
	}
	sub, err := caddy.ValidateSubdomain(rawSub)
	if err != nil {
		return nil, fmt.Errorf("AEGIS_PANEL_SUBDOMAIN: %w", err)
	}
	panelDomain, err := caddy.ValidateDomain(sub + "." + domain)
	if err != nil {
		return nil, fmt.Errorf("panel domain: %w", err)
	}

	var panelGroups []string
	if rawGroups := strings.TrimSpace(os.Getenv("AEGIS_PANEL_GROUPS")); rawGroups != "" {
		parts := strings.Split(rawGroups, ",")
		for _, p := range parts {
			g := strings.TrimSpace(p)
			if g == "" {
				return nil, fmt.Errorf("AEGIS_PANEL_GROUPS contains an empty group segment")
			}
			if err := caddy.ValidateGroup(g); err != nil {
				return nil, fmt.Errorf("AEGIS_PANEL_GROUPS: %w", err)
			}
			panelGroups = append(panelGroups, g)
		}
		panelGroups, err = caddy.NormalizeGroups(panelGroups)
		if err != nil {
			return nil, err
		}
	}

	panelPort := envInt("AEGIS_PANEL_PORT", 18080)
	if panelPort < 1 || panelPort > 65535 {
		return nil, fmt.Errorf("AEGIS_PANEL_PORT out of range: %d", panelPort)
	}
	authPort := envInt("AEGIS_AUTH_PORT", 18081)
	if authPort < 1 || authPort > 65535 {
		return nil, fmt.Errorf("AEGIS_AUTH_PORT out of range: %d", authPort)
	}

	tlsMode := strings.ToLower(strings.TrimSpace(os.Getenv("AEGIS_TLS_MODE")))
	if tlsMode != "" && tlsMode != "internal" {
		return nil, fmt.Errorf("AEGIS_TLS_MODE must be empty or \"internal\", got %q", tlsMode)
	}

	cfg := &Config{
		Domain:         domain,
		PanelSubdomain: sub,
		PanelDomain:    panelDomain,
		PanelGroups:    panelGroups,
		PanelPort:      panelPort,
		AuthPort:       authPort,
		ListenAddr:     envString("LISTEN_ADDR", "127.0.0.1:8081"),
		APIListenAddr:  strings.TrimSpace(os.Getenv("API_LISTEN_ADDR")),
		TLSMode:        tlsMode,
		DataDir:        envString("DATA_DIR", "/data"),
		SharedDir:      envString("SHARED_DIR", "/shared"),
		CaddyAdminSock: envString("CADDY_ADMIN_SOCK", "/run/caddy/admin.sock"),
		CaddyfilePath:  envString("CADDYFILE_PATH", "/etc/caddy/Caddyfile"),
		CaddyPanelDir:  envString("CADDY_PANEL_DIR", "/etc/caddy/aegis-panel"),
		SkipCaddySync:  os.Getenv("AEGIS_SKIP_CADDY_SYNC") == "1",
	}

	if err := os.MkdirAll(cfg.DataDir, 0o700); err != nil {
		return nil, fmt.Errorf("create DATA_DIR %q: %w", cfg.DataDir, err)
	}
	_ = os.Chmod(cfg.DataDir, 0o700)
	externalVaultKey := strings.TrimSpace(os.Getenv("AEGIS_VAULT_KEY"))
	secrets, err := loadOrInitSecrets(filepath.Join(cfg.DataDir, "secrets.json"), externalVaultKey != "")
	if err != nil {
		return nil, err
	}
	// Allow explicit overrides from environment (useful for external secret injection or dev/CI).
	if v := strings.TrimSpace(os.Getenv("PROXY_SECRET")); v != "" {
		secrets.ProxySecret = v
	}
	if v := strings.TrimSpace(os.Getenv("BACKEND_TOKEN")); v != "" {
		secrets.BackendToken = v
	}
	if externalVaultKey != "" {
		secrets.VaultKeyHex = externalVaultKey
	}
	if err := validateSecrets(secrets); err != nil {
		return nil, fmt.Errorf("invalid secrets: %w", err)
	}
	cfg.Secrets = secrets

	if cfg.SharedDir != "" {
		if err := writeSharedWebEnv(cfg.SharedDir, cfg.Secrets.ProxySecret, cfg.Secrets.BackendToken); err != nil {
			return nil, fmt.Errorf("write shared web env: %w", err)
		}
	}

	return cfg, nil
}

func envString(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func envInt(key string, fallback int) int {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback
	}
	n, err := strconv.Atoi(raw)
	if err != nil {
		return -1
	}
	return n
}

func randomHex(nBytes int) (string, error) {
	buf := make([]byte, nBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

func loadOrInitSecrets(path string, hasExternalVaultKey bool) (Secrets, error) {
	raw, err := os.ReadFile(path)
	if err == nil {
		var s Secrets
		if err := json.Unmarshal(raw, &s); err != nil {
			return Secrets{}, fmt.Errorf("parse %q: %w", path, err)
		}
		changed := false
		if s.ProxySecret == "" {
			if s.ProxySecret, err = randomHex(32); err != nil {
				return Secrets{}, err
			}
			changed = true
		}
		if s.BackendToken == "" {
			if s.BackendToken, err = randomHex(32); err != nil {
				return Secrets{}, err
			}
			changed = true
		}
		if s.InternalAuthSecret == "" {
			if s.InternalAuthSecret, err = randomHex(32); err != nil {
				return Secrets{}, err
			}
			changed = true
		}
		if s.CacheHMACKeyHex == "" {
			if s.CacheHMACKeyHex, err = randomHex(32); err != nil {
				return Secrets{}, err
			}
			changed = true
		}
		if !hasExternalVaultKey && s.VaultKeyHex == "" {
			if s.VaultKeyHex, err = randomHex(32); err != nil {
				return Secrets{}, err
			}
			changed = true
		}
		if changed {
			if err := writeAtomic(path, s, 0o600); err != nil {
				return Secrets{}, err
			}
		}
		return s, nil
	}
	if !errors.Is(err, os.ErrNotExist) {
		return Secrets{}, fmt.Errorf("read %q: %w", path, err)
	}

	var s Secrets
	if s.ProxySecret, err = randomHex(32); err != nil {
		return Secrets{}, err
	}
	if s.BackendToken, err = randomHex(32); err != nil {
		return Secrets{}, err
	}
	if s.InternalAuthSecret, err = randomHex(32); err != nil {
		return Secrets{}, err
	}
	if s.CacheHMACKeyHex, err = randomHex(32); err != nil {
		return Secrets{}, err
	}
	if !hasExternalVaultKey {
		if s.VaultKeyHex, err = randomHex(32); err != nil {
			return Secrets{}, err
		}
	}
	if err := writeAtomic(path, s, 0o600); err != nil {
		return Secrets{}, err
	}
	return s, nil
}

func writeAtomic(path string, v any, perm os.FileMode) error {
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	return writeBytesAtomic(path, data, perm)
}

func validateSecrets(s Secrets) error {
	if !secretTokenRe.MatchString(s.ProxySecret) {
		return fmt.Errorf("PROXY_SECRET must match ^[A-Za-z0-9_-]{32,256}$")
	}
	if !secretTokenRe.MatchString(s.BackendToken) {
		return fmt.Errorf("BACKEND_TOKEN must match ^[A-Za-z0-9_-]{32,256}$")
	}
	if !secretTokenRe.MatchString(s.InternalAuthSecret) {
		return fmt.Errorf("internal_auth_secret must match ^[A-Za-z0-9_-]{32,256}$")
	}
	if !hexKey64Re.MatchString(s.CacheHMACKeyHex) {
		return fmt.Errorf("cache_hmac_key_hex must be 64 hex characters")
	}
	if !hexKey64Re.MatchString(s.VaultKeyHex) {
		return fmt.Errorf("vault_key_hex must be 64 hex characters")
	}
	return nil
}

func writeSharedWebEnv(dir, proxySecret, backendToken string) error {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	content := fmt.Sprintf("PROXY_SECRET=%s\nBACKEND_TOKEN=%s\n", proxySecret, backendToken)
	// Mode 0644 inside a dedicated Docker named volume mounted :ro only by panel-web (uid 65534).
	return writeBytesAtomic(filepath.Join(dir, "web.env"), []byte(content), 0o644)
}

func writeBytesAtomic(path string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, ".tmp-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()
	if err := tmp.Chmod(perm); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpName, path); err != nil {
		return err
	}
	cleanup = false
	return nil
}
