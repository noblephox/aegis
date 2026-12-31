package cli

import (
	"fmt"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"text/tabwriter"

	"github.com/spf13/cobra"
	"github.com/spf13/pflag"

	"github.com/noblephox/aegis/internal/caddy"
	"github.com/noblephox/aegis/internal/daemon"
	"github.com/noblephox/aegis/internal/store"
)

type projectItemResp struct {
	store.Project
	CaddyfilePreview string   `json:"caddyfile_preview"`
	Env              []string `json:"env"`
	LoopbackWarning  bool     `json:"loopback_warning"`
	NewDomains       []string `json:"new_domains"`
}

func newProjectsCmd(f *appFlags) *cobra.Command {
	projCmd := &cobra.Command{
		Use:     "projects <name-or-domain>",
		Aliases: []string{"project"},
		Short:   "Manage the sites Caddy serves and who can reach them",
		Long: `A project is an app that Caddy serves at the project's domains: any number of
them, in no order. With none it stays set up but nobody can reach it. Its access policy is public, or any of mtls, sso and token; protected projects
only allow users belonging to the project's configured group(s).

In a terminal, 'aegis projects' and 'aegis projects grafana' open a menu.
Projects go by name, or by any of their domains.`,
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
			ref, err := resolveProject(cmd, f, args[0])
			if err != nil {
				return err
			}
			if canMenu(f) {
				return projectMenu(cmd, f, ref)
			}
			return showProject(cmd, f, ref)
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
			fmt.Fprintln(tw, "PROJECT\tDOMAINS\tUPSTREAM\tAUTH\tGROUPS\tSTATUS")
			for _, p := range resp.Managed {
				fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\t%s\n", p.Name, listOr(p.Domains, "none"), describeUpstream(p.Project), describeAuth(p.Project), describeGroups(p.Project), enabledWord(p.Enabled))
			}
			for _, ext := range resp.External {
				fmt.Fprintf(tw, "-\t%s\t%s\t-\t-\texternal\n", ext.Domain, orDash(strings.Join(ext.Upstreams, ",")))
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
				return printJSON(map[string]any{"project": resp.Project.Name, "domains": resp.Project.Domains, "env": resp.Project.Env})
			}
			for _, line := range resp.Project.Env {
				fmt.Println(line)
			}
			return nil
		},
	})

	// add
	var addServer, addUpstream, addAuth, addNote string
	var addDomains, addGroups, addPubPaths []string
	addCmd := &cobra.Command{
		Use:     "add [name]",
		Aliases: []string{"new"},
		Short:   "Add a project and reload Caddy (asks for what is not given)",
		Args:    atMostOneArg,
		Example: `  sudo aegis projects add grafana --domains grafana.example.com --upstream 127.0.0.1:3000 --auth sso --groups ops
  sudo aegis projects add status --domains status.example.com,status.example.org --upstream 127.0.0.1:5000 --auth public
  sudo aegis projects add console --domains ops.example.com --upstream 127.0.0.1:3200 --auth mtls,sso`,
		RunE: func(cmd *cobra.Command, args []string) error {
			name, err := completeNewProject(cmd, f, args, &addDomains, &addUpstream, &addAuth, &addGroups)
			if err != nil {
				return err
			}
			authMode, mtls, ssoOn, tok, err := parseAuthSpec(addAuth)
			if err != nil {
				return err
			}
			payload := map[string]any{
				"name":          name,
				"domains":       splitCSV(addDomains),
				"server":        addServer,
				"upstream":      addUpstream,
				"auth_mode":     authMode,
				"mtls_enabled":  mtls,
				"sso_enabled":   ssoOn,
				"token_enabled": tok,
				"public_paths":  splitCSV(addPubPaths),
				"note":          addNote,
			}
			if cmd.Flags().Changed("groups") || addGroups != nil {
				payload["groups"] = splitCSV(addGroups)
			}
			var resp struct {
				Project projectItemResp `json:"project"`
			}
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodPost, "/api/v1/projects", payload, &resp); err != nil {
				return err
			}
			if f.asJSON {
				return printJSON(resp)
			}
			p := resp.Project
			fmt.Printf("Added project %s: %s -> %s (auth: %s)\n", p.Name, listOr(p.Domains, "no domains"), describeUpstream(p.Project), describeAuth(p.Project))
			warnNotLoopback(p)
			if len(p.Env) > 0 {
				fmt.Println("\nAdd these lines to the app's .env:")
				fmt.Println(strings.Join(p.Env, "\n"))
			}
			warnUnreachable(cmd, f, p.Project)
			warnNotServed(cmd, p.Project, p.NewDomains...)
			return nil
		},
	}
	addCmd.Flags().StringSliceVar(&addDomains, "domains", nil, "Comma-separated domains it is served at (e.g. grafana.example.com); may be none")
	addCmd.Flags().SetNormalizeFunc(hostIsDomains)
	addCmd.Flags().StringVar(&addServer, "server", "", "Server that the app runs on (default: this one)")
	addCmd.Flags().StringVar(&addUpstream, "upstream", "", "Address of the app on its server (e.g. 127.0.0.1:3000)")
	addCmd.Flags().StringVar(&addAuth, "auth", "mtls", "public, or any of mtls,sso,token (comma-separated)")
	addCmd.Flags().StringSliceVarP(&addGroups, "groups", "g", nil, "Comma-separated groups allowed in (default: those for new projects; \"\" lets nobody in)")
	addCmd.Flags().StringSliceVar(&addPubPaths, "public-path", nil, "Path pattern that skips auth (e.g. /webhook/*); repeatable")
	addCmd.Flags().StringVar(&addNote, "note", "", "Free-text note")
	projCmd.AddCommand(addCmd)

	// edit
	var edName, edServer, edUpstream, edAuth, edNote string
	var edDomains, edMore, edFewer, edGroups, edPubPaths []string
	editCmd := &cobra.Command{
		Use:   "edit <name-or-domain>",
		Short: "Change a project and reload Caddy",
		Example: `  sudo aegis projects edit grafana --auth mtls,sso --groups ops,dev
  sudo aegis projects edit grafana --domains grafana.example.com,grafana.example.org
  sudo aegis projects edit grafana --add-domain g.example.org --remove-domain grafana.example.com
  sudo aegis projects edit grafana --upstream 127.0.0.1:3001
  sudo aegis projects edit grafana            # choose what to change`,
		RunE: func(cmd *cobra.Command, args []string) error {
			ask := cmd.Flags().NFlag() == countGlobalFlags(cmd)
			if ask && !canPrompt(f) {
				return fmt.Errorf("nothing to change: pass at least one of --name, --domains, --add-domain, --remove-domain, --server, --upstream, --auth, --groups, --public-path, --note")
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
			// Only what changes is sent. What was chosen from a menu was chosen for
			// the project as it was then, so its version goes along.
			payload := map[string]any{}
			if ask {
				payload["version"] = p.Version
			}
			if cmd.Flags().Changed("name") {
				payload["name"] = edName
			}
			if cmd.Flags().Changed("domains") {
				payload["domains"] = splitCSV(edDomains)
			}
			if len(edMore)+len(edFewer) > 0 {
				next, err := changedDomains(p.Project, edMore, edFewer)
				if err != nil {
					return err
				}
				payload["domains"], payload["version"] = next, p.Version
			}
			if cmd.Flags().Changed("server") {
				payload["server"] = edServer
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

			var updated projectSaved
			if err := c.DoJSON(cmd.Context(), http.MethodPut, fmt.Sprintf("/api/v1/projects/%d", p.ID), payload, &updated); err != nil {
				return err
			}
			if f.asJSON {
				return printJSON(updated)
			}
			printProjectChange(p.Project, updated.Project.Project)
			updated.printNotice()
			warnNotLoopback(updated.Project)
			warnUnreachable(cmd, f, updated.Project.Project)
			warnNotServed(cmd, updated.Project.Project, updated.Project.NewDomains...)
			return nil
		},
	}
	editCmd.Flags().StringVar(&edName, "name", "", "Project name")
	editCmd.Flags().StringSliceVar(&edDomains, "domains", nil, "Comma-separated domains it is served at; replaces the list (\"\" for none)")
	editCmd.Flags().StringSliceVar(&edMore, "add-domain", nil, "Serve it at this domain too; repeatable")
	editCmd.Flags().StringSliceVar(&edFewer, "remove-domain", nil, "Stop serving it at this domain; repeatable")
	editCmd.MarkFlagsMutuallyExclusive("domains", "add-domain")
	editCmd.MarkFlagsMutuallyExclusive("domains", "remove-domain")
	editCmd.Flags().SetNormalizeFunc(hostIsDomains)
	editCmd.Flags().StringVar(&edServer, "server", "", "Server that the app runs on (empty: this one)")
	editCmd.Flags().StringVar(&edUpstream, "upstream", "", "Local address to proxy to (e.g. 127.0.0.1:3000)")
	editCmd.Flags().StringVar(&edAuth, "auth", "", "public, or any of mtls,sso,token (comma-separated)")
	editCmd.Flags().StringSliceVarP(&edGroups, "groups", "g", nil, "Comma-separated groups allowed in; replaces the list")
	editCmd.Flags().StringSliceVar(&edPubPaths, "public-path", nil, "Path pattern that skips auth; replaces those (see also: aegis projects paths)")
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
				var updated projectSaved
				if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodPut, "/api/v1/projects/"+url.PathEscape(args[0]), map[string]any{"enabled": act.enabled}, &updated); err != nil {
					return err
				}
				if f.asJSON {
					return printJSON(updated)
				}
				fmt.Printf("%s project %s\n", capitalize(enabledWord(updated.Project.Enabled)), updated.Project.Name)
				updated.printNotice()
				warnNotServed(cmd, updated.Project.Project, updated.Project.NewDomains...)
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

	projCmd.AddCommand(newPathsCmd(f))
	return projCmd
}

// projectSaved is the answer to an edit.
type projectSaved struct {
	Project projectItemResp `json:"project"`
	Notice  string          `json:"notice,omitempty"` // something the admin has to be told
}

func (s projectSaved) printNotice() {
	if s.Notice != "" {
		fmt.Fprintf(os.Stderr, "Note: %s\n", s.Notice)
	}
}

func warnNotLoopback(p projectItemResp) {
	if p.LoopbackWarning {
		fmt.Fprintf(os.Stderr, "Warning: upstream %q is not a loopback address; bind apps to 127.0.0.1 so auth cannot be bypassed.\n", p.Upstream)
	}
}

// hostIsDomains keeps the former name of --domains working.
func hostIsDomains(_ *pflag.FlagSet, name string) pflag.NormalizedName {
	if name == "host" {
		name = "domains"
	}
	return pflag.NormalizedName(name)
}

// changedDomains is the list of p with some more and some fewer.
func changedDomains(p store.Project, more, fewer []string) ([]string, error) {
	next := append(slices.Clone(p.Domains), splitCSV(more)...)
	for _, d := range splitCSV(fewer) {
		d = caddy.NormalizeDomain(d)
		if !slices.Contains(p.Domains, d) {
			return nil, fmt.Errorf("%s is not a domain of %s (domains: %s)", d, p.Name, listOr(p.Domains, "none"))
		}
		next = slices.DeleteFunc(next, func(have string) bool { return have == d })
	}
	return next, nil
}

// warnNotServed says so when nobody can reach the project: it has no domains,
// or Caddy took the new config but does not serve it, because its Caddyfile
// does not import the files Aegis writes.
func warnNotServed(cmd *cobra.Command, p store.Project, fresh ...string) {
	if !p.Enabled {
		return
	}
	if len(p.Domains) == 0 {
		fmt.Fprintf(os.Stderr, "Note: %s has no domains, so Caddy does not serve it. Give it one: sudo aegis projects edit %s --add-domain <domain>\n", p.Name, shellArg(p.Name))
		return
	}
	if len(fresh) > 0 {
		fmt.Fprintf(os.Stderr, "Note: the DNS record of %s is new. It works as soon as Cloudflare's name servers know it, within a minute.\n", strings.Join(fresh, ", "))
	}
	if len(fresh) == len(p.Domains) {
		return
	}
	sites, err := caddy.NewClient(envOr("AEGIS_CADDY_ADMIN_SOCK", daemon.DefaultCaddyAdminSock)).DiscoverSites(cmd.Context())
	// "invalid traversal path" is Caddy's word for a config without any site.
	if err != nil && !strings.Contains(err.Error(), "invalid traversal path") {
		return // another admin socket, or Caddy is down: nothing to compare with
	}
	for _, s := range sites {
		if slices.Contains(p.Domains, s.Domain) {
			return
		}
	}
	fmt.Fprintf(os.Stderr, "Warning: Caddy does not serve %s. Add this line to the end of %s, then run: sudo systemctl reload caddy\n  import %s/*.caddy\n",
		p.Name, daemon.DefaultCaddyfilePath, daemon.DefaultCaddyManaged)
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
	fmt.Printf("Project %s\n", p.Name)
	fmt.Printf("  Status:       %s\n", enabledWord(p.Enabled))
	fmt.Printf("  Domains:      %s\n", listOr(p.Domains, "none (Caddy does not serve it)"))
	fmt.Printf("  Upstream:     %s\n", describeUpstream(p.Project))
	fmt.Printf("  Auth:         %s\n", describeAuth(p.Project))
	if p.AuthMode != store.AuthModePublic {
		need := "any"
		if p.GroupsMatch == "all" {
			need = "all"
		}
		if p.RestAccess == store.AccessAnyone {
			fmt.Printf("  All others:   anyone, no sign-in\n")
		} else if len(p.Groups) == 0 {
			fmt.Printf("  Groups:       none (no access)\n")
		} else {
			fmt.Printf("  Groups:       %s (users need %s of them)\n", strings.Join(p.Groups, ", "), need)
		}
	}
	if len(p.Rules) > 0 {
		fmt.Printf("  Paths:        %s\n", describePaths(p.Project))
	}
	fmt.Printf("  App env:      sudo aegis projects env %s\n", shellArg(p.Name))
	if p.Note != "" {
		fmt.Printf("  Note:         %s\n", p.Note)
	}
	fmt.Printf("\nGenerated Caddyfile:\n%s", p.CaddyfilePreview)
	return nil
}

// completeNewProject fills in what `aegis projects add` was not given: asked
// for in a terminal, reported as missing otherwise.
func completeNewProject(cmd *cobra.Command, f *appFlags, args []string, domains *[]string, upstream, authSpec *string, groups *[]string) (string, error) {
	name := ""
	if len(args) == 1 {
		name = args[0]
	}
	if !canPrompt(f) {
		if name == "" {
			return "", fmt.Errorf("missing <name>; see '%s --help'", cmd.CommandPath())
		}
		if *upstream == "" {
			return "", fmt.Errorf("--upstream is required; see '%s --help'", cmd.CommandPath())
		}
		return name, nil
	}
	var err error
	if name == "" {
		if name, err = promptText("Project name", "For example grafana.", "", true); err != nil {
			return "", err
		}
	}
	// With these given on the command line, only what is missing is asked.
	askDomains := !cmd.Flags().Changed("domains")
	full := askDomains || *upstream == ""
	if askDomains {
		def := ""
		if s, err := fetchStatus(cmd, f); err == nil && s.Domain != "" {
			def = strings.ToLower(strings.ReplaceAll(name, " ", "-")) + "." + s.Domain
		}
		typed, err := promptText("Domains", "Comma-separated; none is fine too.", def, false)
		if err != nil {
			return "", err
		}
		*domains = []string{typed}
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
		if *groups, err = askGroups(cmd, f, "Groups allowed in", "With none, nobody gets in.", defaultGroups(cmd, f, true)); err != nil {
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
	add("Domains", listOr(before.Domains, "none"), listOr(after.Domains, "none"))
	add("Upstream", describeUpstream(before), describeUpstream(after))
	add("Auth", describeAuth(before), describeAuth(after))
	add("Groups", describeGroups(before), describeGroups(after))
	add("Paths", describePaths(before), describePaths(after))
	add("Note", orDash(before.Note), orDash(after.Note))
	if len(changes) == 0 {
		fmt.Printf("No change: %s already had these settings (auth: %s, groups: %s)\n", after.Name, describeAuth(after), describeGroups(after))
		return
	}
	fmt.Printf("Updated project %s\n%s\n", after.Name, strings.Join(changes, "\n"))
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

func describeUpstream(p store.Project) string {
	if p.Server != "" {
		return p.Upstream + " on " + p.Server
	}
	return p.Upstream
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
	if p.RestAccess == store.AccessAnyone {
		return "anyone, with rules"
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
