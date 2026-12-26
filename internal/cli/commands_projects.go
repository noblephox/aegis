package cli

import (
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strings"
	"text/tabwriter"

	"github.com/spf13/cobra"

	"github.com/noblephox/aegis/internal/caddy"
	"github.com/noblephox/aegis/internal/daemon"
	"github.com/noblephox/aegis/internal/store"
)

type projectItemResp struct {
	store.Project
	CaddyfilePreview string   `json:"caddyfile_preview"`
	Env              []string `json:"env"`
	LoopbackWarning  bool     `json:"loopback_warning"`
}

func newProjectsCmd(f *appFlags) *cobra.Command {
	projCmd := &cobra.Command{
		Use:     "projects <name-or-domain>",
		Aliases: []string{"project"},
		Short:   "Manage the sites Caddy serves and who can reach them",
		Long: `A project is one site (domain) that Caddy proxies to a local upstream.
Its access policy is public, or any of mtls, sso and token; protected projects
only allow users belonging to the project's configured group(s).

In a terminal, 'aegis projects' and 'aegis projects grafana' open a menu.
Projects go by domain, name or first label (grafana for grafana.example.com).`,
		RunE: func(cmd *cobra.Command, args []string) error {
			if len(args) == 0 {
				if canMenu(f) {
					return projectsMenu(cmd, f)
				}
				return cmd.Help()
			}
			if len(cmd.SuggestionsFor(args[0])) > 0 {
				return groupRunE(cmd, args)
			}
			domain, err := resolveProject(cmd, f, args[0])
			if err != nil {
				return err
			}
			if canMenu(f) {
				return projectMenu(cmd, f, domain)
			}
			return showProject(cmd, f, domain)
		},
	}

	projCmd.AddCommand(&cobra.Command{
		Use:   "list",
		Short: "List managed projects and other sites in the Caddyfile",
		RunE: func(cmd *cobra.Command, _ []string) error {
			var resp struct {
				Managed  []projectItemResp      `json:"managed"`
				External []caddy.DiscoveredSite `json:"external"`
			}
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, "/api/v1/projects", nil, &resp); err != nil {
				return err
			}
			if f.asJSON {
				return printJSON(resp)
			}
			if len(resp.Managed) == 0 && len(resp.External) == 0 {
				printEmpty("projects")
				return nil
			}
			tw := tabwriter.NewWriter(os.Stdout, 0, 2, 2, ' ', 0)
			fmt.Fprintln(tw, "DOMAIN\tUPSTREAM\tAUTH\tGROUPS\tSTATUS")
			for _, p := range resp.Managed {
				fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\n", p.Domain, p.Upstream, describeAuth(p.Project), describeGroups(p.Project), enabledWord(p.Enabled))
			}
			for _, ext := range resp.External {
				fmt.Fprintf(tw, "%s\t%s\t-\t-\texternal\n", ext.Domain, orDash(strings.Join(ext.Upstreams, ",")))
			}
			if err := tw.Flush(); err != nil {
				return err
			}
			if len(resp.External) > 0 {
				fmt.Println("\nexternal: written by hand in the Caddyfile; Aegis doesn't manage it.")
			}
			return nil
		},
	})

	projCmd.AddCommand(&cobra.Command{
		Use:   "show <name-or-domain>",
		Short: "Show a project's settings and its generated Caddyfile",
		RunE: func(cmd *cobra.Command, args []string) error {
			return showProject(cmd, f, args[0])
		},
	})

	projCmd.AddCommand(&cobra.Command{
		Use:   "env <name-or-domain>",
		Short: "Print the app's .env lines, including its PROXY_SECRET",
		Long: `Every request Caddy sends to the app carries X-Proxy-Secret with this
project's secret; an app can compare it to PROXY_SECRET to know the request
came through Caddy. Authenticated requests also carry X-Forwarded-User,
X-Forwarded-Groups and X-Auth-Method (mtls, sso, basic or token). AUTH_MODE is for
Ashy apps; other apps can ignore it.`,
		RunE: func(cmd *cobra.Command, args []string) error {
			var resp struct {
				Project projectItemResp `json:"project"`
			}
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, "/api/v1/projects/"+url.PathEscape(args[0])+"?reveal_secret=1", nil, &resp); err != nil {
				return err
			}
			if f.asJSON {
				return printJSON(map[string]any{"domain": resp.Project.Domain, "env": resp.Project.Env})
			}
			for _, line := range resp.Project.Env {
				fmt.Println(line)
			}
			return nil
		},
	})

	// add
	var addHost, addUpstream, addAuth, addNote string
	var addGroups, addPubPaths []string
	addCmd := &cobra.Command{
		Use:     "add [name]",
		Aliases: []string{"new"},
		Short:   "Add a project and reload Caddy (asks for what is not given)",
		Args:    cobra.MaximumNArgs(1),
		Example: `  sudo aegis projects add grafana --host grafana.example.com --upstream 127.0.0.1:3000 --auth sso --groups ops
  sudo aegis projects add status --host status.example.com --upstream 127.0.0.1:5000 --auth public
  sudo aegis projects add console --host ops.example.com --upstream 127.0.0.1:3200 --auth mtls,sso`,
		RunE: func(cmd *cobra.Command, args []string) error {
			name, err := completeNewProject(cmd, f, args, &addHost, &addUpstream, &addAuth, &addGroups)
			if err != nil {
				return err
			}
			authMode, mtls, ssoOn, tok, err := parseAuthSpec(addAuth)
			if err != nil {
				return err
			}
			var resp struct {
				Project projectItemResp `json:"project"`
			}
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodPost, "/api/v1/projects", map[string]any{
				"name":          name,
				"domain":        addHost,
				"upstream":      addUpstream,
				"auth_mode":     authMode,
				"mtls_enabled":  mtls,
				"sso_enabled":   ssoOn,
				"token_enabled": tok,
				"groups":        splitCSV(addGroups),
				"groups_match":  store.MatchAny,
				"public_paths":  splitCSV(addPubPaths),
				"note":          addNote,
			}, &resp); err != nil {
				return err
			}
			if f.asJSON {
				return printJSON(resp)
			}
			p := resp.Project
			fmt.Printf("Added project %s: https://%s -> %s (auth: %s)\n", p.Name, p.Domain, p.Upstream, describeAuth(p.Project))
			warnNotLoopback(p)
			if len(p.Env) > 0 {
				fmt.Println("\nAdd these lines to the app's .env:")
				fmt.Println(strings.Join(p.Env, "\n"))
			}
			warnUnreachable(cmd, f, p.Project)
			warnNotServed(cmd, p.Project)
			return nil
		},
	}
	addCmd.Flags().StringVar(&addHost, "host", "", "Project domain (e.g. grafana.example.com)")
	addCmd.Flags().StringVar(&addUpstream, "upstream", "", "Local address to proxy to (e.g. 127.0.0.1:3000)")
	addCmd.Flags().StringVar(&addAuth, "auth", "mtls", "public, or any of mtls,sso,token (comma-separated)")
	addCmd.Flags().StringSliceVarP(&addGroups, "groups", "g", nil, "Comma-separated groups allowed in (empty denies everyone on protected projects)")
	addCmd.Flags().StringSliceVar(&addPubPaths, "public-path", nil, "Path pattern that skips auth (e.g. /webhook/*); repeatable")
	addCmd.Flags().StringVar(&addNote, "note", "", "Free-text note")
	projCmd.AddCommand(addCmd)

	// edit
	var edName, edHost, edUpstream, edAuth, edNote string
	var edGroups, edPubPaths []string
	editCmd := &cobra.Command{
		Use:   "edit <name-or-domain>",
		Short: "Change a project and reload Caddy",
		Example: `  sudo aegis projects edit grafana.example.com --auth mtls,sso --groups ops,dev
  sudo aegis projects edit grafana --upstream 127.0.0.1:3001
  sudo aegis projects edit grafana            # choose what to change`,
		RunE: func(cmd *cobra.Command, args []string) error {
			ask := cmd.Flags().NFlag() == countGlobalFlags(cmd)
			if ask && !canPrompt(f) {
				return fmt.Errorf("nothing to change: pass at least one of --name, --host, --upstream, --auth, --groups, --public-path, --note")
			}
			c := NewClient(f.socket)
			var cur struct {
				Project projectItemResp `json:"project"`
			}
			if err := c.DoJSON(cmd.Context(), http.MethodGet, "/api/v1/projects/"+url.PathEscape(args[0]), nil, &cur); err != nil {
				return err
			}
			p := cur.Project
			if ask {
				if err := askProjectChange(cmd, f, p.Project); err != nil {
					return err
				}
			}
			payload := projectPayload(p)
			if cmd.Flags().Changed("name") {
				payload["name"] = edName
			}
			if cmd.Flags().Changed("host") {
				payload["domain"] = edHost
			}
			if cmd.Flags().Changed("upstream") {
				payload["upstream"] = edUpstream
			}
			if cmd.Flags().Changed("auth") {
				am, m, s, tk, err := parseAuthSpec(edAuth)
				if err != nil {
					return err
				}
				payload["auth_mode"] = am
				payload["mtls_enabled"] = m
				payload["sso_enabled"] = s
				payload["token_enabled"] = tk
			}
			if cmd.Flags().Changed("groups") {
				payload["groups"] = splitCSV(edGroups)
			}
			if cmd.Flags().Changed("public-path") {
				payload["public_paths"] = splitCSV(edPubPaths)
			}
			if cmd.Flags().Changed("note") {
				payload["note"] = edNote
			}

			var updated struct {
				Project projectItemResp `json:"project"`
			}
			if err := c.DoJSON(cmd.Context(), http.MethodPut, fmt.Sprintf("/api/v1/projects/%d", p.ID), payload, &updated); err != nil {
				return err
			}
			if f.asJSON {
				return printJSON(updated)
			}
			printProjectChange(p.Project, updated.Project.Project)
			warnNotLoopback(updated.Project)
			warnUnreachable(cmd, f, updated.Project.Project)
			warnNotServed(cmd, updated.Project.Project)
			return nil
		},
	}
	editCmd.Flags().StringVar(&edName, "name", "", "Project name")
	editCmd.Flags().StringVar(&edHost, "host", "", "Project domain")
	editCmd.Flags().StringVar(&edUpstream, "upstream", "", "Local address to proxy to (e.g. 127.0.0.1:3000)")
	editCmd.Flags().StringVar(&edAuth, "auth", "", "public, or any of mtls,sso,token (comma-separated)")
	editCmd.Flags().StringSliceVarP(&edGroups, "groups", "g", nil, "Comma-separated groups allowed in; replaces the list")
	editCmd.Flags().StringSliceVar(&edPubPaths, "public-path", nil, "Path pattern that skips auth; replaces the list")
	editCmd.Flags().StringVar(&edNote, "note", "", "Free-text note; replaces the current one")
	projCmd.AddCommand(editCmd)

	for _, action := range []struct {
		name    string
		enabled bool
	}{{"enable", true}, {"disable", false}} {
		act := action
		short := "Serve a disabled project again"
		if !act.enabled {
			short = "Stop serving a project without removing it"
		}
		projCmd.AddCommand(&cobra.Command{
			Use:   act.name + " <name-or-domain>",
			Short: short,
			RunE: func(cmd *cobra.Command, args []string) error {
				c := NewClient(f.socket)
				var cur struct {
					Project projectItemResp `json:"project"`
				}
				if err := c.DoJSON(cmd.Context(), http.MethodGet, "/api/v1/projects/"+url.PathEscape(args[0]), nil, &cur); err != nil {
					return err
				}
				p := cur.Project
				payload := projectPayload(p)
				payload["enabled"] = act.enabled
				var updated struct {
					Project projectItemResp `json:"project"`
				}
				if err := c.DoJSON(cmd.Context(), http.MethodPut, fmt.Sprintf("/api/v1/projects/%d", p.ID), payload, &updated); err != nil {
					return err
				}
				if f.asJSON {
					return printJSON(updated)
				}
				fmt.Printf("%s project %s\n", capitalize(enabledWord(updated.Project.Enabled)), updated.Project.Domain)
				warnNotServed(cmd, updated.Project.Project)
				return nil
			},
		})
	}

	var rmYes bool
	removeCmd := &cobra.Command{
		Use:     "remove <name-or-domain>",
		Aliases: []string{"delete", "rm"},
		Short:   "Remove a project and reload Caddy",
		RunE: func(cmd *cobra.Command, args []string) error {
			if err := confirm(rmYes, fmt.Sprintf("Remove project %s from Caddy?", args[0])); err != nil {
				return err
			}
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodDelete, "/api/v1/projects/"+url.PathEscape(args[0]), nil, nil); err != nil {
				return err
			}
			if f.asJSON {
				return printDone("project.remove", args[0], nil)
			}
			fmt.Printf("Removed project %s\n", args[0])
			return nil
		},
	}
	addYesFlag(removeCmd, &rmYes)
	projCmd.AddCommand(removeCmd)

	return projCmd
}

// projectPayload is the body that saves a project as it is.
func projectPayload(p projectItemResp) map[string]any {
	return map[string]any{
		"name":          p.Name,
		"domain":        p.Domain,
		"upstream":      p.Upstream,
		"enabled":       p.Enabled,
		"auth_mode":     p.AuthMode,
		"mtls_enabled":  p.MTLSEnabled,
		"sso_enabled":   p.SSOEnabled,
		"token_enabled": p.TokenEnabled,
		"groups":        p.Groups,
		"groups_match":  store.MatchAny,
		"public_paths":  p.PublicPaths,
		"note":          p.Note,
	}
}

func warnNotLoopback(p projectItemResp) {
	if p.LoopbackWarning {
		fmt.Fprintf(os.Stderr, "Warning: upstream %q is not a loopback address; bind apps to 127.0.0.1 so auth cannot be bypassed.\n", p.Upstream)
	}
}

// warnNotServed says so when Caddy took the new config but does not serve the
// project: then its Caddyfile does not import the files Aegis writes.
func warnNotServed(cmd *cobra.Command, p store.Project) {
	if !p.Enabled {
		return
	}
	sites, err := caddy.NewClient(envOr("AEGIS_CADDY_ADMIN_SOCK", daemon.DefaultCaddyAdminSock)).DiscoverSites(cmd.Context())
	// "invalid traversal path" is Caddy's word for a config without any site.
	if err != nil && !strings.Contains(err.Error(), "invalid traversal path") {
		return // another admin socket, or Caddy is down: nothing to compare with
	}
	for _, s := range sites {
		if s.Domain == p.Domain {
			return
		}
	}
	fmt.Fprintf(os.Stderr, "Warning: Caddy does not serve %s. Add this line to the end of %s, then run: sudo systemctl reload caddy\n  import %s/*.caddy\n",
		p.Domain, daemon.DefaultCaddyfilePath, daemon.DefaultCaddyManaged)
}

func showProject(cmd *cobra.Command, f *appFlags, name string) error {
	var resp struct {
		Project projectItemResp `json:"project"`
	}
	if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, "/api/v1/projects/"+url.PathEscape(name), nil, &resp); err != nil {
		return err
	}
	if f.asJSON {
		return printJSON(resp)
	}
	p := resp.Project
	fmt.Printf("Project %s (https://%s)\n", p.Name, p.Domain)
	fmt.Printf("  Status:       %s\n", enabledWord(p.Enabled))
	fmt.Printf("  Upstream:     %s\n", p.Upstream)
	fmt.Printf("  Auth:         %s\n", describeAuth(p.Project))
	if p.AuthMode != store.AuthModePublic {
		need := "any"
		if p.GroupsMatch == "all" {
			need = "all"
		}
		if len(p.Groups) == 0 {
			fmt.Printf("  Groups:       none (no access)\n")
		} else {
			fmt.Printf("  Groups:       %s (users need %s of them)\n", strings.Join(p.Groups, ", "), need)
		}
	}
	if len(p.PublicPaths) > 0 {
		fmt.Printf("  Public paths: %s\n", strings.Join(p.PublicPaths, ", "))
	}
	fmt.Printf("  App env:      sudo aegis projects env %s\n", p.Domain)
	if p.Note != "" {
		fmt.Printf("  Note:         %s\n", p.Note)
	}
	fmt.Printf("\nGenerated Caddyfile:\n%s", p.CaddyfilePreview)
	return nil
}

// completeNewProject fills in what `aegis projects add` was not given: asked
// for in a terminal, reported as missing otherwise.
func completeNewProject(cmd *cobra.Command, f *appFlags, args []string, host, upstream, authSpec *string, groups *[]string) (string, error) {
	name := ""
	if len(args) == 1 {
		name = args[0]
	}
	if !canPrompt(f) {
		if name == "" {
			return "", fmt.Errorf("missing <name>; see '%s --help'", cmd.CommandPath())
		}
		for _, r := range []struct{ flag, val string }{{"host", *host}, {"upstream", *upstream}} {
			if r.val == "" {
				return "", fmt.Errorf("--%s is required; see '%s --help'", r.flag, cmd.CommandPath())
			}
		}
		return name, nil
	}
	var err error
	if name == "" {
		if name, err = promptText("Project name", "For example grafana.", "", true); err != nil {
			return "", err
		}
	}
	// With the address given on the command line, only what is missing is asked.
	full := *host == "" || *upstream == ""
	if *host == "" {
		def := ""
		if s, err := fetchStatus(cmd, f); err == nil && s.Domain != "" {
			def = strings.ToLower(strings.ReplaceAll(name, " ", "-")) + "." + s.Domain
		}
		if *host, err = promptText("Domain", "", def, true); err != nil {
			return "", err
		}
	}
	if *upstream == "" {
		if *upstream, err = promptText("Upstream", "Local address the app listens on.", "127.0.0.1:3000", true); err != nil {
			return "", err
		}
	}
	if full && !cmd.Flags().Changed("auth") {
		if *authSpec, err = askAuth(cmd, f, []string{"sso"}, false); err != nil {
			return "", err
		}
	}
	if full && !cmd.Flags().Changed("groups") && *authSpec != "public" {
		if *groups, err = askGroups(cmd, f, "Groups allowed in", "With none, nobody gets in.", nil); err != nil {
			return "", err
		}
	}
	return name, nil
}

// printProjectChange says what an edit changed, or that it changed nothing.
func printProjectChange(before, after store.Project) {
	var changes []string
	add := func(what, from, to string) {
		if from != to {
			changes = append(changes, fmt.Sprintf("  %-13s %s -> %s", what+":", from, to))
		}
	}
	add("Name", before.Name, after.Name)
	add("Domain", before.Domain, after.Domain)
	add("Upstream", before.Upstream, after.Upstream)
	add("Auth", describeAuth(before), describeAuth(after))
	add("Groups", describeGroups(before), describeGroups(after))
	add("Public paths", listOr(before.PublicPaths, "none"), listOr(after.PublicPaths, "none"))
	add("Note", orDash(before.Note), orDash(after.Note))
	if len(changes) == 0 {
		fmt.Printf("No change: %s already had these settings (auth: %s, groups: %s)\n", after.Domain, describeAuth(after), describeGroups(after))
		return
	}
	fmt.Printf("Updated project %s (%s)\n%s\n", after.Name, after.Domain, strings.Join(changes, "\n"))
}

func parseAuthSpec(raw string) (authMode string, mtls, ssoOn, tok bool, err error) {
	parts := splitCSV([]string{strings.ToLower(raw)})
	if len(parts) == 0 {
		return "", false, false, false, fmt.Errorf("--auth cannot be empty")
	}
	if len(parts) == 1 && parts[0] == "public" {
		return store.AuthModePublic, false, false, false, nil
	}
	for _, p := range parts {
		switch p {
		case "mtls":
			mtls = true
		case "sso":
			ssoOn = true
		case "token":
			tok = true
		case "public":
			return "", false, false, false, fmt.Errorf("'public' cannot be combined with other auth modes")
		default:
			return "", false, false, false, fmt.Errorf("unknown auth mode %q (valid: public, mtls, sso, token)", p)
		}
	}
	return store.AuthModeProtected, mtls, ssoOn, tok, nil
}

func describeAuth(p store.Project) string {
	if p.AuthMode == store.AuthModePublic {
		return "public"
	}
	var m []string
	if p.MTLSEnabled {
		m = append(m, "mtls")
	}
	if p.SSOEnabled {
		m = append(m, "sso")
	}
	if p.TokenEnabled {
		m = append(m, "token")
	}
	return strings.Join(m, "+")
}

func describeGroups(p store.Project) string {
	if p.AuthMode == store.AuthModePublic {
		return "-"
	}
	if len(p.Groups) == 0 {
		return "none"
	}
	out := strings.Join(p.Groups, ",")
	if p.GroupsMatch == "all" && len(p.Groups) > 1 {
		out += " (all)"
	}
	return out
}

// countGlobalFlags counts the set flags that don't describe a change
// (--json, --socket), so an edit can tell it was given nothing to do.
func countGlobalFlags(cmd *cobra.Command) int {
	n := 0
	for _, name := range []string{"json", "socket"} {
		if cmd.Flags().Changed(name) {
			n++
		}
	}
	return n
}
