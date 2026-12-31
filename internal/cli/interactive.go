package cli

import (
	"cmp"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"github.com/charmbracelet/bubbles/key"
	"github.com/charmbracelet/huh"
	"github.com/spf13/cobra"
	"golang.org/x/term"

	"github.com/noblephox/aegis/internal/store"
)

// Interactive mode. In a terminal, `aegis`, `aegis users`, `aegis projects`
// and `aegis groups` open menus, and a command that is missing a name or a
// value asks for it. Without a terminal (scripts, pipes, --json) nothing here
// runs: commands print help or fail with the flag to pass.
//
// Menus never do the work themselves: each choice runs the ordinary command
// and prints it first, so using the menus also teaches the commands.

var errCancelled = errors.New("cancelled")

// canPrompt reports whether questions can be asked. Prompts are drawn on
// stderr, so `aegis projects env > .env` can still ask which project.
func canPrompt(f *appFlags) bool {
	return !f.asJSON && stdinIsTerminal() && term.IsTerminal(int(os.Stderr.Fd()))
}

// canMenu also needs stdout: `aegis users | less` gets text, not a menu.
func canMenu(f *appFlags) bool {
	return canPrompt(f) && term.IsTerminal(int(os.Stdout.Fd()))
}

// runField shows one question. Esc and Ctrl+C return errCancelled.
func runField(field huh.Field) error {
	km := huh.NewDefaultKeyMap()
	km.Quit = key.NewBinding(key.WithKeys("ctrl+c", "esc"), key.WithHelp("esc", "back"))
	err := huh.NewForm(huh.NewGroup(field)).
		WithTheme(huh.ThemeBase16()).
		WithKeyMap(km).
		WithInput(os.Stdin).
		WithOutput(os.Stderr).
		WithAccessible(os.Getenv("TERM") == "dumb" || os.Getenv("AEGIS_ACCESSIBLE") != "").
		Run()
	if errors.Is(err, huh.ErrUserAborted) {
		return errCancelled
	}
	return err
}

// answered leaves a question and its answer on screen: the prompt itself is
// erased once it is answered.
func answered(label, value string) {
	fmt.Fprintf(os.Stderr, "%s: %s\n", label, value)
}

func promptText(label, description, def string, required bool) (string, error) {
	v := def
	in := huh.NewInput().Title(label).Description(description).Value(&v)
	if required {
		in.Validate(func(s string) error {
			if strings.TrimSpace(s) == "" {
				return errors.New("enter a value")
			}
			return nil
		})
	}
	if err := runField(in); err != nil {
		return "", err
	}
	v = strings.TrimSpace(v)
	answered(label, listOr(splitNonEmpty(v), "none"))
	return v, nil
}

func splitNonEmpty(s string) []string {
	if s == "" {
		return nil
	}
	return []string{s}
}

type choice struct{ label, value string }

func promptChoice(title, description string, choices []choice) (string, error) {
	opts := make([]huh.Option[string], len(choices))
	for i, c := range choices {
		opts[i] = huh.NewOption(c.label, c.value)
	}
	v := choices[0].value // the first choice starts selected
	// Value goes before Options: huh scrolls to the option equal to the value it
	// knows at that moment, and an option worth "" would hide the ones above it.
	sel := huh.NewSelect[string]().Title(title).Description(description).Value(&v).Options(opts...)
	if len(choices) > 14 {
		sel.Height(16)
	}
	return v, runField(sel)
}

func promptMulti(title, description string, choices []choice, current []string, required bool) ([]string, error) {
	on := map[string]bool{}
	for _, c := range current {
		on[c] = true
	}
	choices = tickedFirst(choices, on)
	opts := make([]huh.Option[string], len(choices))
	for i, c := range choices {
		opts[i] = huh.NewOption(c.label, c.value).Selected(on[c.value])
	}
	v := []string{}
	ms := huh.NewMultiSelect[string]().Title(title).
		Description(strings.TrimSpace(description + " Space to tick, Enter to confirm.")).
		Options(opts...).Value(&v)
	if len(choices) > 14 {
		ms.Height(16)
	}
	if required {
		ms.Validate(func(s []string) error {
			if len(s) == 0 {
				return errors.New("tick at least one")
			}
			return nil
		})
	}
	if err := runField(ms); err != nil {
		return nil, err
	}
	answered(title, listOr(v, "none"))
	return v, nil
}

// tickedFirst moves the ticked choices to the top. huh opens a list scrolled
// to its first ticked option and hides the ones above it, so a method that is
// off would look as if it didn't exist.
func tickedFirst(choices []choice, on map[string]bool) []choice {
	out := slices.Clone(choices)
	slices.SortStableFunc(out, func(a, b choice) int {
		switch {
		case on[a.value] == on[b.value]:
			return 0
		case on[a.value]:
			return -1
		}
		return 1
	})
	return out
}

// ---------- data ----------

func fetchUsers(cmd *cobra.Command, f *appFlags) ([]store.User, error) {
	var resp struct {
		Users []store.User `json:"users"`
	}
	err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, "/api/v1/users", nil, &resp)
	return resp.Users, err
}

func fetchProjects(cmd *cobra.Command, f *appFlags) ([]projectItemResp, error) {
	var resp struct {
		Managed []projectItemResp `json:"managed"`
	}
	err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, "/api/v1/projects", nil, &resp)
	return resp.Managed, err
}

func fetchGroups(cmd *cobra.Command, f *appFlags) ([]store.Group, error) {
	var resp struct {
		Groups []store.Group `json:"groups"`
	}
	err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, "/api/v1/groups", nil, &resp)
	return resp.Groups, err
}

type statusSummary struct {
	Version     string `json:"version"`
	Domain      string `json:"domain"`
	PanelDomain string `json:"panel_domain"`
	PanelID     int64  `json:"panel_project_id"` // 0: not set up
	SSO         struct {
		Enabled bool   `json:"enabled"`
		State   string `json:"state"`
		Host    string `json:"host"`
	} `json:"sso"`
	Counts struct {
		Users    int `json:"users"`
		Groups   int `json:"groups"`
		Projects int `json:"projects"`
	} `json:"counts"`
}

func fetchStatus(cmd *cobra.Command, f *appFlags) (statusSummary, error) {
	var s statusSummary
	err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, "/api/v1/status", nil, &s)
	return s, err
}

// projectRef is what a command is given for p: its name, or its ID where the
// name would not do.
func projectRef(projects []projectItemResp, p *projectItemResp) string {
	_, err := strconv.Atoi(p.Name)
	same := 0
	for i := range projects {
		if strings.EqualFold(projects[i].Name, p.Name) {
			same++
		}
	}
	if err == nil || same > 1 {
		return strconv.FormatInt(p.ID, 10)
	}
	return p.Name
}

// findProject matches what people type for a project: one of its domains, its
// name in any case, its ID, or the first label of a domain (`aegis` for
// aegis.example.com) when only one project has it.
func findProject(projects []projectItemResp, typed string) (string, bool) {
	matches := []func(p *projectItemResp) bool{
		func(p *projectItemResp) bool {
			return slices.ContainsFunc(p.Domains, func(d string) bool { return strings.EqualFold(d, typed) })
		},
		func(p *projectItemResp) bool { return strings.EqualFold(p.Name, typed) },
		func(p *projectItemResp) bool { return strconv.FormatInt(p.ID, 10) == typed },
		func(p *projectItemResp) bool {
			return slices.ContainsFunc(p.Domains, func(d string) bool {
				label, _, _ := strings.Cut(d, ".")
				return strings.EqualFold(label, typed)
			})
		},
	}
	for _, match := range matches {
		var found []*projectItemResp
		for i := range projects {
			if match(&projects[i]) {
				found = append(found, &projects[i])
			}
		}
		if len(found) > 0 {
			return projectRef(projects, found[0]), len(found) == 1
		}
	}
	return "", false
}

func resolveProject(cmd *cobra.Command, f *appFlags, typed string) (string, error) {
	projects, err := fetchProjects(cmd, f)
	if err != nil {
		return "", err
	}
	ref, ok := findProject(projects, typed)
	if ok {
		return ref, nil
	}
	if len(projects) == 0 {
		return "", fmt.Errorf("project %s not found (there are no projects yet)", typed)
	}
	refs := make([]string, len(projects))
	for i := range projects {
		refs[i] = projectRef(projects, &projects[i])
	}
	what := "not found"
	if ref != "" {
		what = "can be several projects; use a domain or the ID"
	}
	return "", fmt.Errorf("project %s %s (projects: %s)", typed, what, strings.Join(refs, ", "))
}

// shellArg quotes s for a command line shown to people.
func shellArg(s string) string {
	if strings.ContainsFunc(s, func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r) && !strings.ContainsRune("-_./:@", r)
	}) {
		return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
	}
	return s
}

// ---------- pickers for missing arguments ----------

const newItem = "\x00new"

func pickUser(cmd *cobra.Command, f *appFlags, title string, extra ...choice) (string, error) {
	users, err := fetchUsers(cmd, f)
	if err != nil {
		return "", err
	}
	if len(users) == 0 && len(extra) == 0 {
		return "", errors.New("there are no users yet; add one with: sudo aegis users new")
	}
	w := 0
	for _, u := range users {
		w = max(w, len(u.Username))
	}
	var choices []choice
	for _, u := range users {
		label := fmt.Sprintf("%-*s  groups: %s  credentials: %s", w, u.Username, listOr(u.Groups, "none"), listOr(credentialNames(u), "none"))
		if !u.Enabled {
			label += "  (disabled)"
		}
		choices = append(choices, choice{label, u.Username})
	}
	return promptChoice(title, "", append(choices, extra...))
}

func pickProject(cmd *cobra.Command, f *appFlags, title string, extra ...choice) (string, error) {
	projects, err := fetchProjects(cmd, f)
	if err != nil {
		return "", err
	}
	if len(projects) == 0 && len(extra) == 0 {
		return "", errors.New("there are no projects yet; add one with: sudo aegis projects add")
	}
	w := 0
	for _, p := range projects {
		w = max(w, len(p.Name))
	}
	var choices []choice
	for i, p := range projects {
		label := fmt.Sprintf("%-*s  auth: %s  domains: %s", w, p.Name, describeAuth(p.Project), listOr(p.Domains, "none"))
		if !p.Enabled {
			label += "  (disabled)"
		}
		choices = append(choices, choice{label, projectRef(projects, &projects[i])})
	}
	return promptChoice(title, "", append(choices, extra...))
}

func pickGroup(cmd *cobra.Command, f *appFlags, title string, extra ...choice) (string, error) {
	groups, err := fetchGroups(cmd, f)
	if err != nil {
		return "", err
	}
	if len(groups) == 0 && len(extra) == 0 {
		return "", errors.New("there are no groups yet; add one with: sudo aegis groups new")
	}
	var choices []choice
	for _, g := range groups {
		choices = append(choices, choice{fmt.Sprintf("%s  (%d users, %d projects)", g.Name, g.UserCount, g.ProjectCount), g.Name})
	}
	return promptChoice(title, "", append(choices, extra...))
}

// pickerFor returns the picker for the argument a command declares, or nil
// when it has to be typed.
func pickerFor(c *cobra.Command, placeholder string) func(*cobra.Command, *appFlags, string, ...choice) (string, error) {
	switch {
	case placeholder == "username":
		return pickUser
	case placeholder == "name-or-domain":
		return pickProject
	case placeholder == "name" && c.HasParent() && c.Parent().Name() == "groups":
		return pickGroup
	case placeholder == "domain" && c.Name() != "add":
		return pickDomain
	case placeholder == "server" && c.Name() != "add":
		return pickServer
	}
	return nil
}

func pickDomain(cmd *cobra.Command, f *appFlags, title string, extra ...choice) (string, error) {
	resp, err := fetchDomains(cmd, f, false)
	if err != nil {
		return "", err
	}
	var choices []choice
	for _, d := range resp.Domains {
		if cmd.Name() == "remove" && d.Primary { // it always stays
			continue
		}
		choices = append(choices, choice{d.Name, d.Name})
	}
	if len(choices) == 0 {
		return "", errors.New("there is only the primary domain, which always stays")
	}
	return promptChoice(title, "", append(choices, extra...))
}

func pickServer(cmd *cobra.Command, f *appFlags, title string, extra ...choice) (string, error) {
	resp, err := fetchServers(cmd, f)
	if err != nil {
		return "", err
	}
	if len(resp.Servers) == 0 {
		return "", errors.New("there are no other servers yet; add one with: sudo aegis servers add <server>")
	}
	var choices []choice
	for _, v := range resp.Servers {
		choices = append(choices, choice{v.Name, v.Name})
	}
	return promptChoice(title, "", append(choices, extra...))
}

// ---------- questions with known answers ----------

func authMethods(p store.Project) []string {
	if p.AuthMode == store.AuthModePublic {
		return nil
	}
	return splitCSV([]string{strings.ReplaceAll(describeAuth(p), "+", ",")})
}

// askAuth asks how visitors get in and returns an --auth value.
func askAuth(cmd *cobra.Command, f *appFlags, current []string, public bool) (string, error) {
	access := []choice{
		{"Sign-in required", store.AuthModeProtected},
		{"Public: anyone can open it", store.AuthModePublic},
	}
	if public {
		access[0], access[1] = access[1], access[0]
	}
	mode, err := promptChoice("Who can open this site?", "", access)
	if err != nil {
		return "", err
	}
	if mode == store.AuthModePublic {
		answered("Access", "public")
		return "public", nil
	}
	sso := "SSO: username and password on the SSO portal"
	s, err := fetchStatus(cmd, f)
	if err != nil {
		return "", err
	}
	if !s.SSO.Enabled {
		sso = "SSO: username and password at the browser's password prompt"
	}
	methods, err := promptMulti("Ways to sign in", "Any ticked one is enough.", []choice{
		{sso, "sso"},
		{"mTLS: client certificate installed in the browser", "mtls"},
		{"Token: API token for scripts", "token"},
	}, current, true)
	if err != nil {
		return "", err
	}
	return strings.Join(methods, ","), nil
}

// askGroups asks which groups apply. With none defined it offers to create one.
func askGroups(cmd *cobra.Command, f *appFlags, title, description string, current []string) ([]string, error) {
	groups, err := fetchGroups(cmd, f)
	if err != nil {
		return nil, err
	}
	if len(groups) == 0 {
		name, err := promptText("Create a group", "There are no groups yet. Leave empty to skip.", "", false)
		if err != nil || name == "" {
			return nil, err
		}
		if err := f.runCommand("groups", "new", name); err != nil {
			return nil, err
		}
		return []string{name}, nil
	}
	choices := make([]choice, len(groups))
	for i, g := range groups {
		choices[i] = choice{g.Name, g.Name}
		if g.Description != "" {
			choices[i].label += ": " + g.Description
		}
	}
	return promptMulti(title, description, choices, current, false)
}

// defaultGroups are those that every new project, or user, gets.
func defaultGroups(cmd *cobra.Command, f *appFlags, projects bool) []string {
	groups, _ := fetchGroups(cmd, f)
	var out []string
	for _, g := range groups {
		if projects && g.DefaultProjects || !projects && g.DefaultUsers {
			out = append(out, g.Name)
		}
	}
	return out
}

// askProjectChange asks which setting to change and sets the matching flag, so
// `aegis projects edit` carries on as if it had been typed.
func askProjectChange(cmd *cobra.Command, f *appFlags, p store.Project) error {
	options := []choice{{"Sign-in     " + describeAuth(p), "auth"}}
	if p.AuthMode != store.AuthModePublic {
		options = append(options, choice{"Groups      " + describeGroups(p), "groups"})
	}
	options = append(options,
		choice{"Upstream    " + describeUpstream(p), "upstream"},
		choice{"Domains     " + listOr(p.Domains, "none"), "domains"},
		choice{"Name        " + p.Name, "name"},
		choice{"Open paths  " + listOr(p.PublicPaths, "none"), "public-path"},
		choice{"Note        " + orDash(p.Note), "note"},
	)
	what, err := promptChoice("Change what on "+p.Name+"?", "", options)
	if err != nil {
		return err
	}
	var v string
	switch what {
	case "auth":
		if v, err = askAuth(cmd, f, authMethods(p), p.AuthMode == store.AuthModePublic); err != nil {
			return err
		}
		if v != "public" && len(p.Groups) == 0 {
			groups, err := askGroups(cmd, f, "Groups allowed in", "With none, nobody gets in.", nil)
			if err != nil {
				return err
			}
			if err := cmd.Flags().Set("groups", strings.Join(groups, ",")); err != nil {
				return err
			}
		}
	case "groups":
		groups, err := askGroups(cmd, f, "Groups allowed in", "With none, nobody gets in.", p.Groups)
		if err != nil {
			return err
		}
		v = strings.Join(groups, ",")
	case "upstream":
		v, err = promptText("Upstream", "Local address to proxy to.", p.Upstream, true)
	case "domains":
		v, err = promptText("Domains", "Comma-separated, in any order. With none, Caddy does not serve it.", strings.Join(p.Domains, ","), false)
	case "name":
		v, err = promptText("Name", "", p.Name, true)
	case "public-path":
		v, err = promptText("Open paths", "Paths that skip sign-in, comma-separated (e.g. /webhook/*).", strings.Join(p.PublicPaths, ","), false)
	case "note":
		v, err = promptText("Note", "", p.Note, false)
	}
	if err != nil {
		return err
	}
	return cmd.Flags().Set(what, v)
}

// warnUnreachable points out a sign-in setup that lets nobody in: no groups,
// or no allowed user with a credential of the right kind.
func warnUnreachable(cmd *cobra.Command, f *appFlags, p store.Project) {
	if p.AuthMode == store.AuthModePublic || !p.Enabled {
		return
	}
	if p.RestAccess == store.AccessAnyone {
		return
	}
	if len(p.Groups) == 0 {
		fmt.Fprintf(os.Stderr, "Warning: no groups are allowed in, so nobody can open it; run: sudo aegis projects edit %s\n", shellArg(p.Name))
		return
	}
	users, err := fetchUsers(cmd, f)
	if err != nil || anyoneCanSignIn(p, users) {
		return
	}
	fmt.Fprintf(os.Stderr, "Warning: nobody in %s has a credential for %s yet; run: sudo aegis users\n",
		strings.Join(p.Groups, ", "), describeAuth(p))
}

func anyoneCanSignIn(p store.Project, users []store.User) bool {
	allowed := map[string]bool{}
	for _, g := range p.Groups {
		allowed[g] = true
	}
	for _, u := range users {
		if !u.Enabled || !(p.SSOEnabled && u.SSO != nil ||
			p.MTLSEnabled && u.MTLS != nil && !expired(&u.MTLS.NotAfter) ||
			p.TokenEnabled && u.Token != nil && !expired(u.Token.ExpiresAt)) {
			continue
		}
		for _, g := range u.Groups {
			if allowed[g] {
				return true
			}
		}
	}
	return false
}

// ---------- menus ----------

// runCommand runs an ordinary aegis command from a menu, showing it first.
func (f *appFlags) runCommand(args ...string) error {
	fmt.Fprintf(os.Stderr, "\n$ sudo aegis %s\n", shellJoin(args))
	root, _ := newRoot(f.version)
	if f.socket != envOr("AEGIS_SOCKET", defaultSocket()) {
		args = append(args, "--socket", f.socket)
	}
	root.SetArgs(args)
	return root.Execute()
}

func shellJoin(args []string) string {
	out := make([]string, len(args))
	for i, a := range args {
		if a == "" || strings.ContainsAny(a, " \t\n'\"$&|;<>()*?[]{}~`\\!#") {
			a = "'" + strings.ReplaceAll(a, "'", `'\''`) + "'"
		}
		out[i] = a
	}
	return strings.Join(out, " ")
}

// step runs one menu action. Its error is shown and the menu goes on, so a
// typo doesn't throw the user out.
func (f *appFlags) step(args ...string) {
	if err := f.runCommand(args...); err != nil {
		if errors.Is(err, errCancelled) {
			fmt.Fprintln(os.Stderr, "Cancelled.")
		} else {
			fmt.Fprintf(os.Stderr, "error: %s\n", errorText(err))
		}
	}
	fmt.Fprintln(os.Stderr)
}

// back turns "Esc at this menu" into a normal return to the one above.
func back(err error) error {
	if errors.Is(err, errCancelled) {
		return nil
	}
	return err
}

func mainMenu(cmd *cobra.Command, f *appFlags) error {
	for {
		s, err := fetchStatus(cmd, f)
		if err != nil {
			return err
		}
		portal, panel := "not set up", "not set up"
		if s.SSO.Enabled {
			portal = s.SSO.Host
		} else if s.SSO.State == store.SSOWaiting {
			portal = s.SSO.Host + " (does not answer yet)"
		}
		if s.PanelID != 0 {
			panel = cmp.Or(s.PanelDomain, "no domain")
		}
		pick, err := promptChoice("Aegis on "+s.Domain, "Esc goes back. Every command: aegis --help", []choice{
			{fmt.Sprintf("Users       %d", s.Counts.Users), "users"},
			{fmt.Sprintf("Projects    %d", s.Counts.Projects), "projects"},
			{fmt.Sprintf("Groups      %d", s.Counts.Groups), "groups"},
			{"SSO portal  " + portal, "sso"},
			{"Web panel   " + panel, "webpanel"},
			{"Modules", "modules"},
			{"Status", "status"},
			{"Audit log", "audit"},
			{"Quit", "quit"},
		})
		if err != nil {
			return back(err)
		}
		switch pick {
		case "quit":
			return nil
		case "users":
			err = usersMenu(cmd, f)
		case "projects":
			err = projectsMenu(cmd, f)
		case "groups":
			err = groupsMenu(cmd, f)
		case "sso":
			err = ssoMenu(f, s.SSO.Enabled || s.SSO.State == store.SSOWaiting)
		case "webpanel":
			if s.PanelID != 0 {
				err = projectMenu(cmd, f, strconv.FormatInt(s.PanelID, 10)) // an ordinary project once set up
			} else {
				f.step("modules", "install", "panel")
			}
		case "audit":
			f.step("audit", "--limit", "20")
		default:
			f.step(pick)
		}
		if err != nil {
			return err
		}
	}
}

func ssoMenu(f *appFlags, setUp bool) error {
	if !setUp {
		f.step("modules", "install", "sso")
		return nil
	}
	pick, err := promptChoice("SSO portal", "", []choice{
		{"Show status", "status"}, {"Change address or port", "init"}, {"Turn off", "remove"},
	})
	if err != nil {
		return back(err)
	}
	if pick == "init" {
		// The portal's container has to move along, when it is one of ours.
		if _, err := os.Stat(filepath.Join(moduleByID("sso").dir(), "docker-compose.yml")); err == nil {
			f.step("modules", "install", "sso")
		} else {
			f.step("init", "sso")
		}
	} else {
		f.step("sso", pick)
	}
	return nil
}

func usersMenu(cmd *cobra.Command, f *appFlags) error {
	for {
		name, err := pickUser(cmd, f, "Users", choice{"+ Add a user", newItem})
		if err != nil {
			return back(err)
		}
		if name == newItem {
			f.step("users", "new")
			continue
		}
		if err := userMenu(cmd, f, name); err != nil {
			return err
		}
	}
}

func userMenu(cmd *cobra.Command, f *appFlags, name string) error {
	for {
		var resp struct {
			User store.User `json:"user"`
		}
		if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, userPath(name), nil, &resp); err != nil {
			return err
		}
		if err := showUser(cmd, f, name); err != nil {
			return err
		}
		fmt.Fprintln(os.Stderr)
		pick, err := promptChoice("Change what for "+name+"?", "", userActions(resp.User))
		if err != nil {
			return back(err)
		}
		f.step(append(strings.Split(pick, " "), name)...)
		if pick == "users remove" {
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, userPath(name), nil, nil); err != nil {
				return nil // removed: back to the list
			}
		}
	}
}

// userActions lists what can be done to a user now; each value is the command
// to run, without the username.
func userActions(u store.User) []choice {
	out := []choice{{"Groups and note", "users edit"}}
	if u.SSO == nil {
		out = append(out, choice{"SSO: set a password", "users sso set-password"})
	} else {
		out = append(out,
			choice{"SSO: change password", "users sso set-password"},
			choice{"SSO: remove password", "users sso disable"})
	}
	if u.Token == nil {
		out = append(out, choice{"API token: issue", "users token issue"})
	} else {
		out = append(out,
			choice{"API token: replace", "users token rotate"},
			choice{"API token: revoke", "users token revoke"})
	}
	if u.MTLS == nil {
		out = append(out, choice{"Certificate: issue", "users mtls issue"})
	} else {
		out = append(out,
			choice{"Certificate: replace", "users mtls rotate"},
			choice{"Certificate: revoke", "users mtls revoke"})
	}
	if u.Sessions > 0 {
		out = append(out, choice{"Sign out everywhere", "users logout"})
	}
	if u.Enabled {
		out = append(out, choice{"Disable user", "users disable"})
	} else {
		out = append(out, choice{"Enable user", "users enable"})
	}
	return append(out, choice{"Delete user", "users remove"})
}

func projectsMenu(cmd *cobra.Command, f *appFlags) error {
	for {
		ref, err := pickProject(cmd, f, "Projects", choice{"+ Add a project", newItem})
		if err != nil {
			return back(err)
		}
		if ref == newItem {
			f.step("projects", "add")
			continue
		}
		if err := projectMenu(cmd, f, ref); err != nil {
			return err
		}
	}
}

// projectMenu follows the project by ID, since its name can be edited here.
func projectMenu(cmd *cobra.Command, f *appFlags, ref string) error {
	id := int64(0)
	for {
		projects, err := fetchProjects(cmd, f)
		if err != nil {
			return err
		}
		var p *projectItemResp
		for i := range projects {
			if id != 0 {
				ref = strconv.FormatInt(id, 10)
			}
			if strconv.FormatInt(projects[i].ID, 10) == ref || (id == 0 && projectRef(projects, &projects[i]) == ref) {
				p = &projects[i]
				break
			}
		}
		if p == nil {
			return nil // removed: back to the list
		}
		id = p.ID
		power := choice{"Disable", "disable"}
		if !p.Enabled {
			power = choice{"Enable", "enable"}
		}
		pick, err := promptChoice(p.Name, fmt.Sprintf("%s, domains: %s, auth: %s, groups: %s, upstream: %s",
			enabledWord(p.Enabled), listOr(p.Domains, "none"), describeAuth(p.Project), describeGroups(p.Project), describeUpstream(p.Project)), []choice{
			{"Change sign-in, groups or domains", "edit"},
			{"Show the app's .env lines", "env"},
			{"Show details and Caddyfile", "show"},
			power,
			{"Remove", "remove"},
		})
		if err != nil {
			return back(err)
		}
		f.step("projects", pick, projectRef(projects, p))
	}
}

func groupsMenu(cmd *cobra.Command, f *appFlags) error {
	for {
		name, err := pickGroup(cmd, f, "Groups", choice{"+ Add a group", newItem})
		if err != nil {
			return back(err)
		}
		if name == newItem {
			f.step("groups", "new")
			continue
		}
		pick, err := promptChoice("Group "+name, "", []choice{
			{"Show members and projects", "show"},
			{"Change description", "edit"},
			{"Delete", "delete"},
		})
		if errors.Is(err, errCancelled) {
			continue
		}
		if err != nil {
			return err
		}
		f.step("groups", pick, name)
	}
}
