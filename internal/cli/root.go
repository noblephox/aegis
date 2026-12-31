package cli

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strconv"
	"strings"
	"text/tabwriter"
	"time"
	"unicode"

	"github.com/spf13/cobra"

	"github.com/noblephox/aegis/internal/ca"
	"github.com/noblephox/aegis/internal/caddy"
	"github.com/noblephox/aegis/internal/daemon"
	"github.com/noblephox/aegis/internal/store"
)

type appFlags struct {
	socket  string
	asJSON  bool
	version string
}

func defaultSocket() string { return daemon.DefaultSocketPath }

// NewRootCmd constructs the complete `aegis` CLI (daemon + root CLI commands).
func NewRootCmd(version string) *cobra.Command {
	root, _ := newRoot(version)
	return root
}

func newRoot(version string) (*cobra.Command, *appFlags) {
	flags := &appFlags{socket: defaultSocket(), version: version}

	root := &cobra.Command{
		Use:   "aegis",
		Short: "Certificate authority, SSO portal and access control for one Caddy server",
		Long: `Aegis manages who can reach the sites behind this server's Caddy: users and
their credentials (client certificate, API token, SSO password), the sites
themselves, and the server's own certificate authority.

Set up, in this order; the last two are optional and independent:
  aegis init                    the server: domain, database, CA
  aegis modules install panel   a web panel offering everything the CLI does
  aegis modules install sso     an SSO portal for projects using --auth sso

Run it with sudo. In a terminal, 'sudo aegis' opens the full-screen app, and
most commands that are missing a name or a value ask for it.`,
		Example: `  sudo aegis                                  # full-screen app
  sudo aegis init
  sudo aegis users new
  sudo aegis users alice --auth sso
  sudo aegis projects add grafana --domains grafana.example.com --upstream 127.0.0.1:3000 --auth sso`,
		Args: func(cmd *cobra.Command, args []string) error {
			if len(args) > 0 {
				return groupRunE(cmd, args)
			}
			return nil
		},
		RunE: func(cmd *cobra.Command, _ []string) error {
			if canMenu(flags) {
				if ui := findUI(); ui != "" && !wantsPlain() {
					if err := openUI(flags, ui); err != nil {
						fmt.Fprintf(os.Stderr, "%s does not start (%v), so here are the plain menus.\n", ui, err)
					}
				}
				err := mainMenu(cmd, flags)
				if err == nil {
					return nil
				}
				_ = cmd.Help()
				fmt.Fprintf(os.Stderr, "\nNo menu: %s\n", errorText(err))
				return nil
			}
			return cmd.Help()
		},
		SilenceUsage:  true,
		SilenceErrors: true,
		Version:       version,
	}
	root.CompletionOptions.HiddenDefaultCmd = true

	root.AddCommand(
		newServeCmd(flags),
		newInitCmd(flags),
		newStatusCmd(flags),
		newCACmd(flags),
		newSSOCmd(flags),
		newWebpanelCmd(flags),
		newDomainsCmd(flags),
		newAddressesCmd(flags),
		newServersCmd(flags),
		newAgentCmd(flags),
		newTunnelCmd(),
		newModulesCmd(flags),
		newMenuCmd(flags),
		newProjectsCmd(flags),
		newUsersCmd(flags),
		newGroupsCmd(flags),
		newAuditCmd(flags),
		newLogsCmd(flags),
		newBackupCmd(flags),
		newRestoreCmd(flags),
	)
	root.SetFlagErrorFunc(func(cmd *cobra.Command, err error) error {
		if strings.Contains(err.Error(), "needs an argument: --auth") {
			valid := "public, or any of mtls,sso,token"
			if cmd.Name() == "users" {
				valid = "sso, token or mtls"
			}
			return fmt.Errorf("--auth needs a value: %s; or leave it out and choose from a list", valid)
		}
		return err
	})
	finalizeTree(root, flags)
	return root, flags
}

func envOr(k, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(k)); v != "" {
		return v
	}
	return fallback
}

func yesNo(v any) string {
	if b, ok := v.(bool); ok && b {
		return "yes"
	}
	return "no"
}

// ---------- serve & init ----------

func newServeCmd(f *appFlags) *cobra.Command {
	var opts daemon.Options
	cmd := &cobra.Command{
		Use:         "serve",
		Short:       "Run the aegis daemon (started by aegis.service)",
		Annotations: map[string]string{annoNoJSON: "1"},
		RunE: func(cmd *cobra.Command, _ []string) error {
			opts.Version = f.version
			opts.SocketPath = f.socket
			return daemon.Run(cmd.Context(), opts)
		},
	}
	cmd.Flags().StringVar(&f.socket, "socket", envOr("AEGIS_SOCKET", defaultSocket()), "Unix socket to serve the CLI on")
	cmd.Flags().StringVar(&opts.DataDir, "data-dir", envOr("AEGIS_DATA_DIR", daemon.DefaultDataDir), "Data directory (database and CA key)")
	cmd.Flags().StringVar(&opts.LogDir, "log-dir", envOr("AEGIS_LOG_DIR", daemon.DefaultLogDir), "Log directory for daemon/auth and Caddy access logs")
	cmd.Flags().StringVar(&opts.ListenAddr, "listen", envOr("AEGIS_LISTEN", daemon.DefaultListenAddr), "Loopback HTTP address for Caddy and the web panel")
	cmd.Flags().StringVar(&opts.CaddyfilePath, "caddyfile", envOr("AEGIS_CADDYFILE", daemon.DefaultCaddyfilePath), "Root Caddyfile")
	cmd.Flags().StringVar(&opts.CaddyManaged, "caddy-dir", envOr("AEGIS_CADDY_DIR", daemon.DefaultCaddyManaged), "Directory for the Caddy snippets Aegis writes")
	cmd.Flags().StringVar(&opts.CaddyAdminSock, "caddy-admin-sock", envOr("AEGIS_CADDY_ADMIN_SOCK", daemon.DefaultCaddyAdminSock), "Caddy admin API socket")
	cmd.Flags().StringVar(&opts.TunnelDir, "tunnel-dir", envOr("AEGIS_TUNNEL_DIR", daemon.DefaultTunnelDir), "Runtime directory of aegis-tunnel")
	cmd.Flags().StringVar(&opts.Domain, "domain", envOr("AEGIS_DOMAIN", ""), "Server base domain (e.g. example.com)")
	cmd.Flags().BoolVar(&opts.SkipCaddy, "skip-caddy", false, "Don't reload Caddy (local development)")
	cmd.Annotations[annoNoDaemon] = "1"
	return cmd
}

// ---------- status ----------

func newStatusCmd(f *appFlags) *cobra.Command {
	return &cobra.Command{
		Use:   "status",
		Short: "Show the server's CA, Caddy, SSO portal and counts",
		RunE: func(cmd *cobra.Command, _ []string) error {
			var raw json.RawMessage
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, "/api/v1/status", nil, &raw); err != nil {
				return err
			}
			var resp map[string]any
			if err := json.Unmarshal(raw, &resp); err != nil {
				return err
			}
			if f.asJSON {
				return printJSON(resp)
			}
			var status struct {
				SSO   store.SSOConfig `json:"sso"`
				Caddy caddy.SyncState `json:"caddy_sync"`
			}
			if err := json.Unmarshal(raw, &status); err != nil {
				return err
			}
			fmt.Printf("Aegis %v for %v\n", resp["version"], resp["domain"])
			fmt.Printf("  Caddy reachable: %s\n", yesNo(resp["caddy_reachable"]))
			if status.Caddy.State == "waiting" {
				since := ""
				if status.Caddy.Since != nil {
					since = " since " + fmtTime(*status.Caddy.Since)
				}
				fmt.Printf("  Caddy in step:   no%s; sites follow older settings, and Aegis keeps trying\n                   Reason: %s\n", since, caddyAdvice(status.Caddy.Reason))
			}
			if panel, _ := resp["panel_domain"].(string); panel != "" {
				panelEnabled, _ := resp["panel_enabled"].(bool)
				panelAuth, _ := resp["panel_auth"].(string)
				panelGroup, _ := resp["panel_group"].(string)
				var detail string
				if !panelEnabled {
					detail = "disabled"
				} else if panelAuth == store.AuthModePublic {
					detail = "public"
				} else {
					if panelAuth == "" {
						panelAuth = "protected"
					}
					if panelGroup == "" {
						detail = fmt.Sprintf("%s, no groups (all users denied)", panelAuth)
					} else {
						detail = fmt.Sprintf("%s, groups: %s", panelAuth, panelGroup)
					}
				}
				fmt.Printf("  Web panel:       https://%s (%s)\n", panel, detail)
			} else {
				fmt.Printf("  Web panel:       not set up (aegis modules install panel)\n")
			}
			fmt.Printf("  SSO portal:      %s\n", portalLine(status.SSO))
			if counts, ok := resp["counts"].(map[string]any); ok {
				fmt.Printf("  Users:           %v (credentials: %v mTLS, %v token, %v SSO; %v sessions)\n",
					counts["users"], counts["active_certs"], counts["active_tokens"], counts["active_sso_users"], counts["active_sessions"])
				fmt.Printf("  Groups:          %v\n", counts["groups"])
				fmt.Printf("  Projects:        %v (%v protected, %v public; %v external sites)\n",
					counts["projects"], counts["protected_projects"], counts["public_projects"], counts["external_sites"])
			}
			return nil
		},
	}
}

// ---------- ca ----------

func newCACmd(f *appFlags) *cobra.Command {
	caCmd := &cobra.Command{Use: "ca", Short: "Inspect, export or rotate the server's certificate authority"}

	caCmd.AddCommand(&cobra.Command{
		Use:   "info",
		Short: "Show the active CA (and the retiring one during a rotation)",
		RunE: func(cmd *cobra.Command, _ []string) error {
			var resp struct {
				CAKeys []store.CAKey `json:"ca_keys"`
			}
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, "/api/v1/ca", nil, &resp); err != nil {
				return err
			}
			if f.asJSON {
				return printJSON(resp)
			}
			if len(resp.CAKeys) == 0 {
				printEmpty("CA keys")
				return nil
			}
			tw := tabwriter.NewWriter(os.Stdout, 0, 2, 2, ' ', 0)
			fmt.Fprintln(tw, "ROLE\tSERIAL\tFINGERPRINT\tEXPIRES")
			for _, k := range resp.CAKeys {
				fmt.Fprintf(tw, "%s\t%s\t%s…\t%s\n", k.Role, short(k.Serial, 16), short(k.Fingerprint, 24), fmtDate(k.NotAfter))
			}
			return tw.Flush()
		},
	})

	var outPath string
	exportCmd := &cobra.Command{
		Use:   "export",
		Short: "Export the public CA certificate (ca.pem)",
		Example: `  sudo aegis ca export -o ca.pem
  sudo aegis ca export > ca.pem`,
		RunE: func(cmd *cobra.Command, _ []string) error {
			raw, err := NewClient(f.socket).DoRaw(cmd.Context(), http.MethodGet, "/api/v1/ca/cert", nil)
			if err != nil {
				return err
			}
			toStdout := outPath == "" || outPath == "-"
			if !toStdout {
				if err := checkTarget(outPath); err != nil {
					return err
				}
				if err := ca.WriteFileAtomic(outPath, raw, 0o644); err != nil {
					return err
				}
			}
			switch {
			case f.asJSON && toStdout:
				return printJSON(map[string]any{"ca_pem": string(raw)})
			case f.asJSON:
				return printJSON(map[string]any{"output": outPath})
			case toStdout:
				_, err = os.Stdout.Write(raw)
				return err
			}
			fmt.Printf("Wrote the CA certificate to %s\n", outPath)
			return nil
		},
	}
	exportCmd.Flags().StringVarP(&outPath, "output", "o", "", "File to write (default: stdout)")
	caCmd.AddCommand(exportCmd)

	var immediate, finish, force, yes bool
	var caDays int
	rotateCmd := &cobra.Command{
		Use:   "rotate",
		Short: "Replace the CA: gradually by default, or at once with --immediate",
		Long: `A normal rotation creates a new CA and keeps trusting the old one, so existing
client certificates keep working while you reissue them. Finish it with
--finish, which stops trusting the old CA and revokes certificates it signed.
Until then another rotation is refused, because the server keeps one old CA
only; --force drops that one, and with it the certificates it signed.

--immediate is for a compromised CA: it replaces the CA at once and revokes
every client certificate and SSO session.`,
		Example: `  sudo aegis ca rotate
  sudo aegis ca rotate --finish
  sudo aegis ca rotate --immediate`,
		RunE: func(cmd *cobra.Command, _ []string) error {
			if immediate && finish {
				return fmt.Errorf("cannot combine --immediate and --finish")
			}
			if force && (immediate || finish) {
				return fmt.Errorf("--force goes with a normal rotation only")
			}
			c := NewClient(f.socket)
			var now struct {
				CAKeys   []store.CAKey `json:"ca_keys"`
				Retiring []string      `json:"retiring_users"` // with certificates of the old CA
			}
			if err := c.DoJSON(cmd.Context(), http.MethodGet, "/api/v1/ca", nil, &now); err != nil {
				return err
			}
			open := false
			for _, k := range now.CAKeys {
				open = open || k.Role == store.CARoleRetiring
			}
			stops := "Nobody uses a certificate signed by it any more."
			if len(now.Retiring) > 0 {
				stops = "These users' certificates stop working at once: " + strings.Join(now.Retiring, ", ") + "."
			}
			mode, question := "grace", ""
			switch {
			case immediate:
				mode, question = "immediate", "Replace the CA now and revoke every client certificate and SSO session?"
			case finish:
				mode = "finish"
				if open {
					question = "Stop trusting the old CA? " + stops
				}
			case force && open:
				question = "Drop the CA that is still retiring and start another rotation? " + stops
			}
			if question != "" {
				if err := confirm(yes, question); err != nil {
					return err
				}
			}
			var resp map[string]any
			if err := c.DoJSON(cmd.Context(), http.MethodPost, "/api/v1/ca/rotate", map[string]any{
				"mode": mode, "ca_days": caDays, "force": force && open,
			}, &resp); err != nil {
				var refused *apiError
				if errors.As(err, &refused) && refused.Code == "rotation_open" {
					return fmt.Errorf("%w Finish it: sudo aegis ca rotate --finish. To start another one all the same: --force", err)
				}
				return err
			}
			if f.asJSON {
				return printJSON(resp)
			}
			switch mode {
			case "grace":
				fmt.Println("Started CA rotation: both CAs are trusted for now.")
				fmt.Println("Reissue client certificates, then run: sudo aegis ca rotate --finish")
			case "finish":
				fmt.Println("Finished CA rotation: the old CA is no longer trusted.")
			case "immediate":
				fmt.Println("Replaced the CA. All previous client certificates and SSO sessions were revoked.")
			}
			if stopped, _ := resp["stopped_users"].([]any); len(stopped) > 0 {
				names := make([]string, len(stopped))
				for i, u := range stopped {
					names[i] = fmt.Sprint(u)
				}
				fmt.Printf("These users need a new certificate: %s\n", strings.Join(names, ", "))
			}
			return nil
		},
	}
	rotateCmd.Flags().BoolVar(&immediate, "immediate", false, "Replace at once and revoke all certificates and sessions")
	rotateCmd.Flags().BoolVar(&finish, "finish", false, "Finish a rotation: stop trusting the old CA")
	rotateCmd.Flags().BoolVar(&force, "force", false, "Start another rotation while one is open; asks, naming who loses access")
	rotateCmd.Flags().IntVar(&caDays, "days", ca.DefaultCADays, "New CA validity in days")
	addYesFlag(rotateCmd, &yes)
	caCmd.AddCommand(rotateCmd)

	return caCmd
}

// fmtDuration prints whole days or hours ("7d", "24h") where it can.
func fmtDuration(d time.Duration) string {
	switch {
	case d%(24*time.Hour) == 0:
		return fmt.Sprintf("%dd", int(d/(24*time.Hour)))
	case d%time.Hour == 0:
		return fmt.Sprintf("%dh", int(d/time.Hour))
	}
	return d.String()
}

// ---------- audit ----------

func newAuditCmd(f *appFlags) *cobra.Command {
	var actor string
	var limit int
	var before int64
	cmd := &cobra.Command{
		Use:   "audit",
		Short: "Show the audit log of CLI (root) and web panel actions",
		Example: `  sudo aegis audit --actor alice --limit 20
  sudo aegis audit --before 1200      # older ones`,
		RunE: func(cmd *cobra.Command, _ []string) error {
			if limit < 1 {
				return fmt.Errorf("--limit must be at least 1")
			}
			entries, more, err := readAudit(cmd.Context(), NewClient(f.socket), actor, before, limit)
			if err != nil {
				return err
			}
			if more {
				next := fmt.Sprintf("sudo aegis audit --before %d --limit %d", entries[len(entries)-1].ID, limit)
				if actor != "" {
					next += " --actor " + actor
				}
				defer fmt.Fprintf(os.Stderr, "There are older entries. Show them with: %s\n", next)
			}
			if f.asJSON {
				return printJSON(map[string]any{"entries": entries})
			}
			if len(entries) == 0 {
				printEmpty("audit entries")
				return nil
			}
			tw := tabwriter.NewWriter(os.Stdout, 0, 2, 2, ' ', 0)
			fmt.Fprintln(tw, "TIME\tACTOR\tACTION\tTARGET\tDETAILS")
			for _, e := range entries {
				fmt.Fprintf(tw, "%s\t%s\t%s\t%s:%s\t%s\n", fmtTime(e.Timestamp), e.Actor, e.Action, e.TargetType, e.TargetID, auditDetails(e.DetailsJSON))
			}
			return tw.Flush()
		},
	}
	cmd.Flags().StringVar(&actor, "actor", "", "Only show actions by this actor (root or a username)")
	cmd.Flags().IntVar(&limit, "limit", 50, "Maximum number of entries")
	cmd.Flags().Int64Var(&before, "before", 0, "Only show entries older than the one with this number")
	return cmd
}

// readAudit reads up to limit entries, page by page, and tells whether there
// are older ones.
func readAudit(ctx context.Context, c *Client, actor string, before int64, limit int) (entries []store.AuditEntry, more bool, err error) {
	entries = []store.AuditEntry{}
	for len(entries) <= limit {
		want := min(limit+1-len(entries), 500) // the most the daemon gives at once
		q := url.Values{"limit": {strconv.Itoa(want)}}
		if actor != "" {
			q.Set("actor", actor)
		}
		if before > 0 {
			q.Set("before", strconv.FormatInt(before, 10))
		}
		var page struct {
			Entries []store.AuditEntry `json:"entries"`
		}
		if err := c.DoJSON(ctx, http.MethodGet, "/api/v1/audit?"+q.Encode(), nil, &page); err != nil {
			return nil, false, err
		}
		entries = append(entries, page.Entries...)
		if len(page.Entries) < want {
			return entries, false, nil
		}
		before = entries[len(entries)-1].ID
	}
	return entries[:limit], true, nil
}

// auditDetails puts an entry's details on one line: what an edit changed as
// "upstream: 127.0.0.1:3000 -> 127.0.0.1:3001", other facts as "port: 3100".
func auditDetails(raw string) string {
	var details map[string]any
	if json.Unmarshal([]byte(raw), &details) != nil {
		return ""
	}
	names := make([]string, 0, len(details))
	for name := range details {
		names = append(names, name)
	}
	sort.Strings(names)
	var out []string
	for _, name := range names {
		label := strings.ReplaceAll(name, "_", " ")
		if edit, ok := details[name].(map[string]any); ok {
			from, hasFrom := edit["from"]
			to, hasTo := edit["to"]
			if hasFrom && hasTo {
				out = append(out, fmt.Sprintf("%s: %s -> %s", label, auditValue(from), auditValue(to)))
				continue
			}
		}
		if v := auditValue(details[name]); v != "none" {
			out = append(out, label+": "+v)
		}
	}
	return strings.Join(out, "; ")
}

func auditValue(v any) string {
	switch v := v.(type) {
	case nil:
		return "none"
	case bool:
		return yesNo(v)
	case string:
		if v == "" {
			return "none"
		}
		// A note may hold line breaks or control characters.
		return strings.Join(strings.FieldsFunc(v, func(r rune) bool { return unicode.IsControl(r) || r == ' ' }), " ")
	case []any:
		items := make([]string, len(v))
		for i := range v {
			items[i] = auditValue(v[i])
		}
		return listOr(items, "none")
	case float64:
		return strconv.FormatFloat(v, 'f', -1, 64)
	}
	raw, _ := json.Marshal(v)
	return string(raw)
}

// ---------- backup & restore ----------

func newBackupCmd(f *appFlags) *cobra.Command {
	var outPath, passFile string
	cmd := &cobra.Command{
		Use:     "backup",
		Short:   "Write an encrypted backup of the database and CA key",
		Example: "  sudo aegis backup -o aegis-backup.enc",
		RunE: func(cmd *cobra.Command, _ []string) error {
			if outPath == "" {
				return fmt.Errorf("-o is required (e.g. -o aegis-backup.enc)")
			}
			if err := checkTarget(outPath); err != nil {
				return err
			}
			pass, err := readSecret(secretPrompt{label: "Backup passphrase", noun: "passphrases", confirm: true}, passFile)
			if err != nil {
				return err
			}
			raw, err := NewClient(f.socket).DoRaw(cmd.Context(), http.MethodPost, "/api/v1/backup", map[string]string{
				"passphrase": pass,
			})
			if err != nil {
				return err
			}
			if err := ca.WriteFileAtomic(outPath, raw, 0o600); err != nil {
				return err
			}
			if f.asJSON {
				return printJSON(map[string]any{"output": outPath, "bytes": len(raw)})
			}
			fmt.Printf("Wrote an encrypted backup to %s (%d bytes)\n", outPath, len(raw))
			return nil
		},
	}
	cmd.Flags().StringVarP(&outPath, "output", "o", "", "Backup file to write")
	cmd.Flags().StringVar(&passFile, "passphrase-file", "", "Read the passphrase from this file (use - for stdin)")
	return cmd
}

// upsertEnvFile sets keys in a .env file, keeping its other lines and
// comments; keys not yet in it are appended in the given order.
func upsertEnvFile(path string, updates map[string]string, order []string) error {
	if err := checkTarget(path); err != nil {
		return err
	}
	var lines []string
	if raw, err := os.ReadFile(path); err == nil {
		lines = strings.Split(strings.TrimRight(string(raw), "\n"), "\n")
	}
	seen := make(map[string]bool, len(updates))
	out := make([]string, 0, len(lines)+len(updates))
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			out = append(out, line)
			continue
		}
		if k, _, ok := strings.Cut(trimmed, "="); ok {
			k = strings.TrimSpace(k)
			if val, exists := updates[k]; exists {
				out = append(out, k+"="+val)
				seen[k] = true
				continue
			}
		}
		out = append(out, line)
	}
	for _, k := range order {
		if val, ok := updates[k]; ok && !seen[k] {
			out = append(out, k+"="+val)
		}
	}
	content := strings.Join(out, "\n") + "\n"
	return ca.WriteFileAtomic(path, []byte(content), 0o600)
}

// checkTarget refuses to write over anything but a normal file. Files are
// written by renaming, so -o /dev/null as root would replace the device.
func checkTarget(path string) error {
	if fi, err := os.Stat(path); err == nil && !fi.Mode().IsRegular() {
		return fmt.Errorf("%s is not a normal file; choose another path", path)
	}
	return nil
}

// Execute runs the CLI; kept for callers that print errors themselves.
func Execute(version string) error {
	root, _ := newRoot(version)
	return root.Execute()
}
