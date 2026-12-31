package cli

import (
	"cmp"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/spf13/cobra"
	_ "modernc.org/sqlite"

	"github.com/noblephox/aegis/internal/daemon"
	"github.com/noblephox/aegis/internal/store"
)

// Setup is three independent steps, each safe to run again:
//
//	aegis init            the server itself: domain, database, CA, daemon
//	aegis init webpanel   the optional web panel (its own service)
//	aegis init sso        the optional SSO portal (its own service)
//
// The panel and the portal don't depend on each other.

const (
	defaultPanelEnv = "/opt/aegis-frontend/.env"
	defaultSSOEnv   = "/opt/aegis-sso/.env"
)

func newInitCmd(f *appFlags) *cobra.Command {
	var opts daemon.Options
	var noStart bool
	cmd := &cobra.Command{
		Use:   "init",
		Short: "Set up this server: domain, database, CA",
		Long: `Sets up Aegis on this server: stores the base domain, creates the database
and the server's certificate authority, and starts aegis.service. Safe to run
again; an existing setup is kept.

The optional parts are set up separately, in any order:
  aegis modules install panel   the web panel, for managing Aegis in a browser
  aegis modules install sso     the SSO portal, for projects that use --auth sso
(aegis init webpanel and aegis init sso only register them, for running the
containers yourself.)`,
		Example: `  sudo aegis init
  sudo aegis init --domain example.com`,
		Annotations: map[string]string{annoNoDaemon: "1"},
		RunE: func(cmd *cobra.Command, _ []string) error {
			existing := existingDomain(opts.DataDir)
			if opts.Domain == "" && existing != "" {
				opts.Domain = existing
			}
			if opts.Domain == "" {
				d, err := ask(cmd, "Base domain (projects live under it, e.g. example.com)", "", "--domain")
				if err != nil {
					return err
				}
				opts.Domain = d
			}
			if existing != "" && !strings.EqualFold(existing, opts.Domain) {
				return fmt.Errorf("already set up for %[1]s, and the domain can't be changed later. A new domain needs a fresh setup, with a new CA: stop aegis.service, move %[2]s away, then run this again. A backup brings the old domain back", existing, opts.DataDir)
			}
			opts.Version = f.version
			opts.Running = existing != "" && inUse(cmd.Context(), opts.DataDir)
			st, _, _, err := daemon.Bootstrap(cmd.Context(), opts)
			if err != nil {
				return err
			}
			active, _ := st.GetActiveCA(cmd.Context())
			_ = st.Close()

			ownedBy, err := handToServiceUser(opts.DataDir)
			if err != nil {
				return err
			}
			started := false
			if !noStart {
				if started, err = startAegis(cmd.Context()); err != nil {
					return fmt.Errorf("Aegis is set up for %s, but %w", opts.Domain, err)
				}
			}

			if f.asJSON {
				return printJSON(map[string]any{"domain": opts.Domain, "data_dir": opts.DataDir, "ca": active, "started": started})
			}
			if existing != "" {
				fmt.Printf("Aegis is set up for %s\n", opts.Domain)
			} else {
				fmt.Printf("Set up Aegis for %s\n", opts.Domain)
			}
			if active != nil {
				fmt.Printf("  CA fingerprint: %s\n", active.Fingerprint)
				fmt.Printf("  CA expires:     %s\n", fmtDate(active.NotAfter))
			}
			if ownedBy != "" {
				fmt.Printf("  Data:           %s (owned by %s)\n", opts.DataDir, ownedBy)
			}
			if started {
				fmt.Println("  Service:        aegis.service running")
			}
			fmt.Println("\nNext, any of:")
			fmt.Println("  sudo aegis users new              add a user")
			fmt.Println("  sudo aegis modules install panel  manage Aegis in a browser")
			fmt.Println("  sudo aegis modules install sso    SSO portal for your apps")
			return nil
		},
	}
	cmd.Flags().StringVar(&opts.Domain, "domain", "", "Base domain (e.g. example.com)")
	cmd.Flags().StringVar(&opts.DataDir, "data-dir", envOr("AEGIS_DATA_DIR", daemon.DefaultDataDir), "Data directory (database and CA key)")
	cmd.Flags().BoolVar(&noStart, "no-start", false, "Don't start aegis.service")

	cmd.AddCommand(newInitWebpanelCmd(f), newInitSSOCmd(f))
	return cmd
}

// existingDomain returns the domain of an existing setup, or "".
// Opened read-only so invoking `aegis init` as root never creates root-owned
// WAL/SHM files before handToServiceUser runs (e.g. if validation fails).
func existingDomain(dataDir string) string {
	dbPath := filepath.Join(dataDir, "aegis.db")
	if _, err := os.Stat(dbPath); err != nil {
		return ""
	}
	db, err := sql.Open("sqlite", fmt.Sprintf("file:%s?mode=ro&_pragma=busy_timeout(2000)", dbPath))
	if err != nil {
		return ""
	}
	defer db.Close()
	var d string
	_ = db.QueryRow(`SELECT value FROM settings WHERE key = ?`, store.SettingDomain).Scan(&d)
	return d
}

// handToServiceUser makes the data directory belong to the `aegis` system
// user when init runs as root, so the daemon (which never runs as root) can
// read its database and key. ca.pem is also readable by the caddy group.
func handToServiceUser(dataDir string) (string, error) {
	if os.Geteuid() != 0 {
		return "", nil
	}
	u, err := user.Lookup("aegis")
	if err != nil {
		return "", nil // no service user (development machine): leave as is
	}
	uid, _ := strconv.Atoi(u.Uid)
	gid, _ := strconv.Atoi(u.Gid)
	err = filepath.Walk(dataDir, func(path string, _ os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		return os.Lchown(path, uid, gid)
	})
	if err != nil {
		return "", fmt.Errorf("hand %s to the aegis user: %w", dataDir, err)
	}
	if g, err := user.LookupGroup("caddy"); err == nil {
		cgid, _ := strconv.Atoi(g.Gid)
		_ = os.Lchown(dataDir, uid, cgid)
		_ = os.Chmod(dataDir, 0o710)
		caPem := filepath.Join(dataDir, "ca.pem")
		if _, statErr := os.Stat(caPem); statErr == nil {
			_ = os.Lchown(caPem, uid, cgid)
			_ = os.Chmod(caPem, 0o644)
		}
	}
	return "aegis", nil
}

// startAegis enables and (re)starts aegis.service and waits until the daemon
// answers, so the next command works. It returns false without an error where
// there is no such service (a development machine, a container).
func startAegis(ctx context.Context) (bool, error) {
	const unit = "aegis.service"
	if os.Geteuid() != 0 {
		return false, nil
	}
	if _, err := exec.LookPath("systemctl"); err != nil {
		return false, nil
	}
	if _, err := os.Stat(filepath.Join("/etc/systemd/system", unit)); err != nil {
		return false, nil
	}
	for _, verb := range []string{"enable", "restart"} {
		if out, err := exec.Command("systemctl", verb, unit).CombinedOutput(); err != nil {
			return false, fmt.Errorf("systemctl %s %s failed: %s", verb, unit, strings.TrimSpace(string(out)))
		}
	}
	// Starting takes as long as Caddy needs to load the config.
	c := NewClient(defaultSocket())
	for end := time.Now().Add(20 * time.Second); time.Now().Before(end); time.Sleep(50 * time.Millisecond) {
		if c.DoJSON(ctx, http.MethodGet, "/api/v1/status", nil, nil) == nil {
			return true, nil
		}
	}
	return false, fmt.Errorf("%s does not answer; see: sudo journalctl -u aegis -n 50", unit)
}

// serverDomain asks the daemon for the base domain.
func serverDomain(cmd *cobra.Command, f *appFlags) (string, error) {
	var resp map[string]any
	if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, "/api/v1/status", nil, &resp); err != nil {
		return "", err
	}
	d, _ := resp["domain"].(string)
	if d == "" {
		return "", errors.New("no domain set yet: run `sudo aegis init` first")
	}
	return d, nil
}

// hostFor turns a subdomain ("auth") or a full host into the full host.
func hostFor(subOrHost, domain string) string {
	s := strings.ToLower(strings.TrimSpace(subOrHost))
	if strings.Contains(s, ".") {
		return s
	}
	return s + "." + domain
}

// envTarget picks the .env file to write: the flag, else the default path
// when its directory exists, else none (the lines are printed instead).
func envTarget(cmd *cobra.Command, flagVal, def string) string {
	if cmd.Flags().Changed("env") {
		return flagVal
	}
	if _, err := os.Stat(filepath.Dir(def)); err == nil {
		return def
	}
	return ""
}

func writeEnvOrPrint(path string, lines []string, keys []string, service string) error {
	if path == "" {
		fmt.Printf("\nAdd these lines to the %s's .env:\n%s\n", service, strings.Join(lines, "\n"))
		return nil
	}
	updates := map[string]string{}
	for _, l := range lines {
		if k, v, ok := strings.Cut(l, "="); ok {
			updates[k] = v
		}
	}
	if err := upsertEnvFile(path, updates, keys); err != nil {
		return fmt.Errorf("write %s: %w", path, err)
	}
	fmt.Printf("  Secrets:      written to %s (mode 0600)\n", path)
	return nil
}

// currentPanel returns the panel's project, or nil when it has not been set up.
func currentPanel(cmd *cobra.Command, f *appFlags) (*projectItemResp, error) {
	s, err := fetchStatus(cmd, f)
	if err != nil || s.PanelID == 0 {
		return nil, err
	}
	projects, err := fetchProjects(cmd, f)
	if err != nil {
		return nil, err
	}
	for i := range projects {
		if projects[i].ID == s.PanelID {
			return &projects[i], nil
		}
	}
	return nil, nil
}

// upstreamPort reads the port of 127.0.0.1:3100 or http://127.0.0.1:3100/x.
func upstreamPort(upstream string, def int) int {
	if !strings.Contains(upstream, "://") {
		upstream = "http://" + upstream
	}
	if u, err := url.Parse(upstream); err == nil {
		if n, err := strconv.Atoi(u.Port()); err == nil {
			return n
		}
	}
	return def
}

func newInitWebpanelCmd(f *appFlags) *cobra.Command { return newSetupPanelCmd(f, nil) }

// newSetupPanelCmd registers the panel; with an installer it also gets and
// starts it (`aegis modules install panel`).
func newSetupPanelCmd(f *appFlags, in *installer) *cobra.Command {
	var sub, group, envPath string
	var port int
	cmd := &cobra.Command{
		Use:   "webpanel",
		Short: "Set up the optional web panel (its own service)",
		Long: `Creates the panel access group (default sudo, or --group override), registers
the web panel as a normal Caddy project, and writes its secrets into the
panel's .env. Once created, you can edit the panel project like any other
project (e.g. add SSO, change groups, or make it public). Run again to change
the subdomain, port or group, or to write the .env again: what you don't name
stays as it is. --group then replaces all of the panel's groups.`,
		Example: `  sudo aegis init webpanel
  sudo aegis init webpanel --subdomain aegis --port 3100 --group sudo
  cd /opt/aegis-frontend && sudo docker compose up -d`,
		RunE: func(cmd *cobra.Command, _ []string) error {
			domain, err := serverDomain(cmd, f)
			if err != nil {
				return err
			}
			target := envTarget(cmd, envPath, defaultPanelEnv)
			if in != nil {
				target = in.envFile()
				if err := in.check(cmd.Context()); err != nil {
					return err
				}
			}
			if err := checkTarget(target); err != nil {
				return err
			}
			// Running it again starts from what there is.
			cur, err := currentPanel(cmd, f)
			if err != nil {
				return err
			}
			defSub, defPort := "aegis", 3100
			if cur != nil {
				defSub, defPort = cmp.Or(cur.Domain, defSub), upstreamPort(cur.Upstream, defPort)
			}
			if sub, err = askIfUnset(cmd, "subdomain", sub, "Panel subdomain", defSub); err != nil {
				return err
			}
			if port, err = askIntIfUnset(cmd, "port", port, "Panel port on 127.0.0.1", defPort); err != nil {
				return err
			}
			if cur == nil {
				if group, err = askIfUnset(cmd, "group", group, "Group allowed to use the panel", store.ReservedSudoGroup); err != nil {
					return err
				}
			}
			if in != nil {
				if err := in.fetch(cmd.Context()); err != nil {
					return err
				}
			}
			var resp struct {
				Project      projectItemResp `json:"project"`
				Host         string          `json:"host"`
				Port         int             `json:"port"`
				Group        string          `json:"group"`
				BackendURL   string          `json:"backend_url"`
				BackendToken string          `json:"backend_token"`
				ProxySecret  string          `json:"proxy_secret"`
				AuthMode     string          `json:"auth_mode"`
			}
			// The daemon keeps what is not named here.
			set := map[string]any{"host": hostFor(sub, domain)}
			if cur == nil || port != defPort {
				set["port"] = port
			}
			if group != "" {
				set["group"] = group
			}
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodPost, "/api/v1/frontend", set, &resp); err != nil {
				return err
			}
			lines := []string{
				fmt.Sprintf("PORT=%d", resp.Port),
				"AUTH_MODE=" + resp.AuthMode,
				"BACKEND_URL=" + resp.BackendURL,
				"BACKEND_TOKEN=" + resp.BackendToken,
				"PROXY_SECRET=" + resp.ProxySecret,
			}
			if in != nil { // it needs its .env to start
				if err := upsertEnvFile(target, envMap(lines), panelEnvKeys); err != nil {
					return err
				}
				if err := in.start(cmd.Context(), resp.Port); err != nil {
					return err
				}
			}
			if f.asJSON {
				if target != "" {
					if err := upsertEnvFile(target, envMap(lines), panelEnvKeys); err != nil {
						return err
					}
				}
				return printJSON(resp)
			}
			fmt.Printf("Web panel at https://%s\n", resp.Host)
			p := resp.Project
			fmt.Printf("  Upstream:     %s\n", p.Upstream)
			switch {
			case p.AuthMode == store.AuthModePublic:
				fmt.Printf("  Access:       public\n")
			case len(p.Groups) == 0:
				fmt.Printf("  Access:       %s, no groups (nobody gets in)\n", describeAuth(p.Project))
			case len(p.Groups) == 1:
				fmt.Printf("  Access:       %s + group %s\n", describeAuth(p.Project), p.Groups[0])
			default:
				fmt.Printf("  Access:       %s + any of the groups %s\n", describeAuth(p.Project), strings.Join(p.Groups, ", "))
			}
			if !p.Enabled {
				fmt.Printf("  Status:       disabled, as before (turn on: sudo aegis projects enable %s)\n", shellArg(p.Name))
			}
			if err := writeEnvOrPrint(target, lines, panelEnvKeys, "panel"); err != nil {
				return err
			}
			if in == nil {
				fmt.Println("\nStart it: cd /opt/aegis-frontend && sudo docker compose up -d")
			}
			warnNotServed(cmd, p.Project, p.NewDomains...)
			return nil
		},
	}
	cmd.Flags().StringVar(&sub, "subdomain", "", "Subdomain or full host (default aegis)")
	cmd.Flags().IntVar(&port, "port", 0, "Local port the panel listens on (default 3100)")
	cmd.Flags().StringVar(&group, "group", "", "Group allowed to use the panel (default sudo)")
	if in == nil {
		cmd.Flags().StringVar(&envPath, "env", defaultPanelEnv, "The panel's .env file to write the secrets into")
	}
	return cmd
}

func newInitSSOCmd(f *appFlags) *cobra.Command { return newSetupSSOCmd(f, nil) }

// newSetupSSOCmd registers the portal; with an installer it also gets and
// starts it (`aegis modules install sso`).
func newSetupSSOCmd(f *appFlags, in *installer) *cobra.Command {
	var sub, envPath string
	var port int
	var ttl time.Duration
	var noWait bool
	cmd := &cobra.Command{
		Use:   "sso",
		Short: "Set up the optional SSO portal (its own service)",
		Long: `Registers the optional SSO portal's site in Caddy (auth.<domain> by default)
and writes its secrets into the portal's .env. With the portal running, projects
using --auth sso share one cookie session across *.<domain>; without it, they
use the browser's password prompt. Run again to change the subdomain, port or
session lifetime, or to write the .env again: what you don't name stays.

A new portal is used from the moment it answers; until then people keep the
password prompt, so nobody is locked out before it runs.`,
		Example: `  sudo aegis init sso
  sudo aegis init sso --subdomain auth --port 3200 --ttl 24h
  cd /opt/aegis-sso && sudo docker compose up -d`,
		RunE: func(cmd *cobra.Command, _ []string) error {
			domain, err := serverDomain(cmd, f)
			if err != nil {
				return err
			}
			target := envTarget(cmd, envPath, defaultSSOEnv)
			if in != nil {
				target = in.envFile()
				if err := in.check(cmd.Context()); err != nil {
					return err
				}
			}
			if err := checkTarget(target); err != nil {
				return err
			}
			// Running it again starts from the current settings, or the last ones.
			var cur store.SSOConfig
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, "/api/v1/sso", nil, &cur); err != nil {
				return err
			}
			defSub, defPort := "auth", store.DefaultSSOPortalPort
			if cur.Host != "" {
				defSub, defPort = cur.Host, cur.PortalPort
				if !cmd.Flags().Changed("ttl") {
					ttl = time.Duration(cur.SessionTTLSec) * time.Second
				}
			}
			if sub, err = askIfUnset(cmd, "subdomain", sub, "Portal subdomain", defSub); err != nil {
				return err
			}
			if port, err = askIntIfUnset(cmd, "port", port, "Portal port on 127.0.0.1", defPort); err != nil {
				return err
			}
			if in != nil {
				if err := in.fetch(cmd.Context()); err != nil {
					return err
				}
			}
			var resp struct {
				Host          string   `json:"host"`
				CookieDomain  string   `json:"cookie_domain"`
				SessionTTLSec int      `json:"session_ttl_sec"`
				PortalPort    int      `json:"portal_port"`
				State         string   `json:"state,omitempty"`
				Reason        string   `json:"reason,omitempty"`
				Env           []string `json:"env"`
			}
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodPut, "/api/v1/sso", map[string]any{
				"host": hostFor(sub, domain), "portal_port": port, "session_ttl_sec": int(ttl.Seconds()), "activate": noWait,
			}, &resp); err != nil {
				return err
			}
			if in != nil { // it needs its .env to start
				if err := upsertEnvFile(target, envMap(resp.Env), ssoEnvKeys); err != nil {
					return err
				}
				if err := in.start(cmd.Context(), resp.PortalPort); err != nil {
					return err
				}
			}
			if f.asJSON {
				if target != "" {
					if err := upsertEnvFile(target, envMap(resp.Env), ssoEnvKeys); err != nil {
						return err
					}
				}
				return printJSON(resp)
			}
			fmt.Printf("SSO portal at https://%s\n", resp.Host)
			fmt.Printf("  Upstream:     127.0.0.1:%d\n", resp.PortalPort)
			fmt.Printf("  Sessions:     valid on *%s for %s\n", resp.CookieDomain, fmtDuration(time.Duration(resp.SessionTTLSec)*time.Second))
			if err := writeEnvOrPrint(target, resp.Env, ssoEnvKeys, "portal"); err != nil {
				return err
			}
			if in == nil {
				if resp.State == store.SSOWaiting {
					fmt.Println("  Status:       waiting for the portal to answer")
				}
				fmt.Println("\nStart it: cd /opt/aegis-sso && sudo docker compose up -d")
				if resp.State == store.SSOWaiting {
					fmt.Println("Until it answers, people sign in at the browser's password prompt. The portal then takes over by itself.")
				}
			}
			fmt.Println("Then give users a password: sudo aegis users <name> --auth sso")
			warnNotServed(cmd, store.Project{Name: "the SSO portal", Domains: []string{resp.Host}, Enabled: true})
			return nil
		},
	}
	cmd.Flags().StringVar(&sub, "subdomain", "", "Subdomain or full host (default auth)")
	cmd.Flags().IntVar(&port, "port", 0, "Local port the portal listens on (default 3200)")
	cmd.Flags().DurationVar(&ttl, "ttl", time.Duration(store.DefaultSSOSessionTTL)*time.Second, "Session lifetime (5m to 2160h)")
	cmd.Flags().BoolVar(&noWait, "no-wait", false, "Use the portal at once, without waiting for its answer (for a portal of your own that does not send X-Aegis-Portal)")
	if in == nil {
		cmd.Flags().StringVar(&envPath, "env", defaultSSOEnv, "The portal's .env file to write the secrets into")
	}
	return cmd
}

var (
	panelEnvKeys = []string{"PORT", "AUTH_MODE", "BACKEND_URL", "BACKEND_TOKEN", "PROXY_SECRET"}
	ssoEnvKeys   = []string{"PORT", "AUTH_MODE", "AUTH_SCOPE", "PROXY_SECRET"}
)

func envMap(lines []string) map[string]string {
	m := map[string]string{}
	for _, l := range lines {
		if k, v, ok := strings.Cut(l, "="); ok {
			m[k] = v
		}
	}
	return m
}

// ---------- webpanel / sso: status and removal ----------

func newWebpanelCmd(f *appFlags) *cobra.Command {
	wp := &cobra.Command{Use: "webpanel", Short: "Show or remove the web panel (set it up with: aegis init webpanel)"}
	wp.AddCommand(&cobra.Command{
		Use:   "status",
		Short: "Show where the web panel is and who may use it",
		RunE: func(cmd *cobra.Command, _ []string) error {
			var resp map[string]any
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, "/api/v1/status", nil, &resp); err != nil {
				return err
			}
			panel, _ := resp["panel_domain"].(string)
			group, _ := resp["panel_group"].(string)
			panelEnabled, _ := resp["panel_enabled"].(bool)
			panelAuth, _ := resp["panel_auth"].(string)
			if f.asJSON {
				return printJSON(map[string]any{
					"installed": panel != "",
					"host":      panel,
					"enabled":   panelEnabled,
					"auth":      panelAuth,
					"group":     group,
				})
			}
			if panel == "" {
				fmt.Println("Web panel: not set up (sudo aegis modules install panel)")
				return nil
			}
			statusStr := "enabled"
			if !panelEnabled {
				statusStr = "disabled"
			}
			fmt.Printf("Web panel: https://%s (%s)\n", panel, statusStr)
			if panelAuth == store.AuthModePublic {
				fmt.Println("  Access:  public (no authentication)")
			} else if group == "" {
				fmt.Printf("  Access:  %s (no groups — all users denied)\n", orDash(panelAuth))
			} else {
				fmt.Printf("  Access:  %s (groups: %s)\n", orDash(panelAuth), group)
			}
			return nil
		},
	})
	var yes bool
	rm := &cobra.Command{
		Use:   "remove",
		Short: "Remove the web panel's site from Caddy",
		RunE: func(cmd *cobra.Command, _ []string) error {
			if err := confirm(yes, "Remove the web panel's Caddy site?"); err != nil {
				return err
			}
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodDelete, "/api/v1/frontend", nil, nil); err != nil {
				return err
			}
			if f.asJSON {
				return printDone("webpanel.remove", "panel", nil)
			}
			fmt.Println("Removed the web panel's Caddy site. Stop its container with: docker compose down")
			return nil
		},
	}
	addYesFlag(rm, &yes)
	wp.AddCommand(rm)
	return wp
}

// portalLine is the portal's line in `aegis status`.
func portalLine(s store.SSOConfig) string {
	switch {
	case s.State == store.SSOWaiting:
		return fmt.Sprintf("https://%s does not answer yet, so people sign in at the browser's password prompt\n"+
			"                   (start it: cd /opt/aegis-sso && sudo docker compose up -d; it then takes over by itself)", s.Host)
	case s.Enabled && s.Reason != "":
		return fmt.Sprintf("https://%s does not answer, so nobody can sign in with SSO\n"+
			"                   (start it: sudo aegis modules install sso)", s.Host)
	case s.Enabled:
		return fmt.Sprintf("https://%s (cookie scope %s)", s.Host, s.CookieDomain)
	}
	return "not set up; SSO sites use the browser's password prompt (aegis modules install sso)"
}

func newSSOCmd(f *appFlags) *cobra.Command {
	ssoCmd := &cobra.Command{Use: "sso", Short: "Show or remove the SSO portal, or print its .env (set it up with: aegis init sso)"}
	ssoCmd.AddCommand(&cobra.Command{
		Use:   "status",
		Short: "Show whether the SSO portal is set up, and where",
		RunE: func(cmd *cobra.Command, _ []string) error {
			var cfg store.SSOConfig
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, "/api/v1/sso", nil, &cfg); err != nil {
				return err
			}
			if f.asJSON {
				return printJSON(cfg)
			}
			if !cfg.Enabled && cfg.State != store.SSOWaiting {
				fmt.Println("SSO portal: not set up (SSO projects use the browser's password prompt; run: sudo aegis modules install sso)")
				return nil
			}
			if cfg.State == store.SSOWaiting {
				answers := strings.HasPrefix(cfg.Reason, "The portal answers")
				if answers {
					fmt.Println("SSO portal: set up, but not in use yet")
				} else {
					fmt.Println("SSO portal: set up, but it does not answer yet")
				}
				if cfg.Reason != "" {
					fmt.Printf("  Reason:           %s\n", cfg.Reason)
				}
				fmt.Println("  Until it does:    people sign in at the browser's password prompt")
				if strings.Contains(cfg.Reason, "does not say that it is the portal") {
					fmt.Println("  Your own portal?  use it without this check: sudo aegis init sso --no-wait")
				}
				if answers {
					fmt.Println("  Next step:        sudo systemctl restart caddy (the portal then takes over by itself)")
				} else {
					fmt.Println("  Next step:        cd /opt/aegis-sso && sudo docker compose up -d (it then takes over by itself)")
				}
			} else {
				fmt.Println("SSO portal: enabled")
				if cfg.Reason != "" {
					fmt.Printf("  Not answering:    %s Nobody can sign in with SSO until it runs.\n", cfg.Reason)
					fmt.Println("  Next step:        sudo aegis modules install sso (starts it again)")
				}
			}
			fmt.Printf("  Host:             https://%s\n", cfg.Host)
			fmt.Printf("  Upstream:         127.0.0.1:%d\n", cfg.PortalPort)
			fmt.Printf("  Cookie scope:     %s\n", cfg.CookieDomain)
			fmt.Printf("  Session lifetime: %s\n", fmtDuration(time.Duration(cfg.SessionTTLSec)*time.Second))
			return nil
		},
	})
	ssoCmd.AddCommand(&cobra.Command{
		Use:   "env",
		Short: "Print the portal's .env lines, including its PROXY_SECRET",
		RunE: func(cmd *cobra.Command, _ []string) error {
			var resp struct {
				Host string   `json:"host"`
				Env  []string `json:"env"`
			}
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, "/api/v1/sso?reveal_secret=1", nil, &resp); err != nil {
				return err
			}
			if len(resp.Env) == 0 {
				return fmt.Errorf("the SSO portal is not set up; run: sudo aegis init sso")
			}
			if f.asJSON {
				return printJSON(resp)
			}
			for _, line := range resp.Env {
				fmt.Println(line)
			}
			return nil
		},
	})
	var yes bool
	rm := &cobra.Command{
		Use:   "remove",
		Short: "Remove the SSO portal from Caddy (SSO projects go back to the browser's password prompt)",
		RunE: func(cmd *cobra.Command, _ []string) error {
			if err := confirm(yes, "Turn off the SSO portal? Existing SSO sessions will be revoked and SSO projects will use the browser's password prompt."); err != nil {
				return err
			}
			var cfg store.SSOConfig
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodDelete, "/api/v1/sso", nil, &cfg); err != nil {
				return err
			}
			if f.asJSON {
				return printDone("sso.remove", cfg.Host, nil)
			}
			fmt.Println("Turned off the SSO portal (SSO projects now use the browser's password prompt). Stop its container with: docker compose down")
			return nil
		},
	}
	addYesFlag(rm, &yes)
	ssoCmd.AddCommand(rm)
	return ssoCmd
}
