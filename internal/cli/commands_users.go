package cli

import (
	"encoding/base64"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/spf13/cobra"

	"github.com/noblephox/aegis/internal/ca"
	"github.com/noblephox/aegis/internal/store"
)

func userPath(username string, rest ...string) string {
	p := "/api/v1/users/" + url.PathEscape(username)
	for _, r := range rest {
		p += "/" + r
	}
	return p
}

func newUsersCmd(f *appFlags) *cobra.Command {
	var (
		authKind string
		mopts    mtlsOpts
		topts    tokenOpts
		passFile string
		yes      bool
	)
	userCmd := &cobra.Command{
		Use:     "users <username>",
		Aliases: []string{"user"},
		Short:   "Manage users, their groups and credentials",
		Long: `Each user has zero or more groups and at most one of each credential: a client
certificate (mtls), an API token (token) and an SSO password (sso).
Users with no groups cannot access any protected project. Create groups first
with 'aegis groups new <name>'.

In a terminal, 'aegis users' and 'aegis users alice' open a menu.

  aegis users new                      add a user (asks for name and groups)
  aegis users alice                    show alice and what can be changed
  aegis users alice --auth sso         set alice's SSO password
  aegis users alice --auth token       issue alice an API token
  aegis users alice --auth mtls -o .   issue alice a client certificate`,
		RunE: func(cmd *cobra.Command, args []string) error {
			if len(args) == 0 {
				if authKind != "" && canPrompt(f) {
					name, err := pickUser(cmd, f, "Which user?")
					if err != nil {
						return err
					}
					return setUpCredential(cmd, f, name, authKind, yes, mopts, topts, passFile)
				}
				if authKind != "" || cmd.Flags().NFlag() > countGlobalFlags(cmd) {
					return fmt.Errorf("missing <username>; see '%s --help'", cmd.CommandPath())
				}
				if canMenu(f) {
					return usersMenu(cmd, f)
				}
				return cmd.Help()
			}
			username := args[0]
			if authKind == "" {
				if canMenu(f) && len(cmd.SuggestionsFor(username)) == 0 {
					return userMenu(cmd, f, username)
				}
				err := showUser(cmd, f, username)
				if err != nil && strings.Contains(err.Error(), "not found") {
					if s := cmd.SuggestionsFor(username); len(s) > 0 {
						return fmt.Errorf("%w (did you mean 'aegis users %s'?)", err, s[0])
					}
				}
				return err
			}
			return setUpCredential(cmd, f, username, authKind, yes, mopts, topts, passFile)
		},
	}
	userCmd.Flags().StringVar(&authKind, "auth", "", "Give the user a credential: sso | token | mtls")
	userCmd.Flags().StringVarP(&mopts.outPath, "output", "o", "", "mtls: directory for the bundle, or a .p12 path (asked if omitted)")
	userCmd.Flags().StringVar(&mopts.format, "format", "all", "mtls: files to write: all | p12 | pem")
	userCmd.Flags().IntVar(&mopts.days, "days", ca.DefaultClientDays, "mtls: validity in days")
	userCmd.Flags().BoolVar(&mopts.passwordless, "no-p12-passphrase", false, "mtls: don't password-protect the .p12")
	userCmd.Flags().IntVar(&topts.expiresDays, "expires-days", 0, "token: days until it expires (0 = never; when replacing, default: as long as the one before)")
	addCustomTokenFlags(userCmd, &topts, "token: ")
	userCmd.Flags().StringVar(&passFile, "password-file", "", "sso: read the password from this file (use - for stdin)")
	addYesFlag(userCmd, &yes)

	userCmd.AddCommand(&cobra.Command{
		Use:   "list",
		Short: "List users with their groups and credentials",
		RunE: func(cmd *cobra.Command, _ []string) error {
			var resp struct {
				Users []store.User `json:"users"`
			}
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, "/api/v1/users", nil, &resp); err != nil {
				return err
			}
			if f.asJSON {
				return printJSON(resp)
			}
			if len(resp.Users) == 0 {
				printEmpty("users")
				return nil
			}
			tw := tabwriter.NewWriter(os.Stdout, 0, 2, 2, ' ', 0)
			fmt.Fprintln(tw, "USERNAME\tSTATUS\tGROUPS\tCREDENTIALS\tSESSIONS")
			for _, u := range resp.Users {
				fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%d\n", u.Username, enabledWord(u.Enabled), listOr(u.Groups, "-"), listOr(credentialNames(u), "-"), u.Sessions)
			}
			return tw.Flush()
		},
	})

	userCmd.AddCommand(&cobra.Command{
		Use:   "show <username>",
		Short: "Show a user's groups, credentials and SSO sessions without opening a menu",
		RunE: func(cmd *cobra.Command, args []string) error {
			return showUser(cmd, f, args[0])
		},
	})

	var addGroups []string
	var addNote string
	addCmd := &cobra.Command{
		Use:     "new [username]",
		Aliases: []string{"add"},
		Short:   "Create a user (asks for the name and groups when not given)",
		Example: `  sudo aegis users new
  sudo aegis users new alice --groups sudo,ops --note "Primary admin"`,
		Args: atMostOneArg,
		RunE: func(cmd *cobra.Command, args []string) error {
			username := ""
			if len(args) == 1 {
				username = args[0]
			} else {
				var err error
				if username, err = ask(cmd, "Username", "", "it as an argument: aegis users new <username>"); err != nil {
					return err
				}
			}
			groups := splitCSV(addGroups)
			if !cmd.Flags().Changed("groups") && canPrompt(f) {
				var err error
				if groups, err = askGroups(cmd, f, "Groups", "They decide which projects "+username+" can open.", defaultGroups(cmd, f, false)); err != nil {
					return err
				}
			}
			var resp struct {
				User store.User `json:"user"`
			}
			body := map[string]any{"username": username, "note": addNote}
			if cmd.Flags().Changed("groups") || canPrompt(f) {
				body["groups"] = groups
			}
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodPost, "/api/v1/users", body, &resp); err != nil {
				return err
			}
			if f.asJSON {
				return printJSON(resp)
			}
			fmt.Printf("Created user %s (groups: %s)\n", resp.User.Username, listOr(resp.User.Groups, "none"))
			if canPrompt(f) {
				kind, err := promptChoice("How will "+resp.User.Username+" sign in?", "", []choice{
					{"SSO password: login page, any browser", "sso"},
					{"Client certificate: installed on their device", "mtls"},
					{"API token: scripts", "token"},
					{"Decide later", ""},
				})
				if err != nil || kind == "" {
					fmt.Printf("Later: sudo aegis users %s\n", resp.User.Username)
					return nil
				}
				return setUpCredential(cmd, f, resp.User.Username, kind, false, mtlsOpts{format: "all", days: ca.DefaultClientDays}, tokenOpts{}, "")
			}
			fmt.Printf("Next: sudo aegis users %s --auth sso|token|mtls\n", resp.User.Username)
			return nil
		},
	}
	addCmd.Flags().StringSliceVarP(&addGroups, "groups", "g", nil, "Comma-separated groups (e.g. sudo,ops)")
	addCmd.Flags().StringVar(&addNote, "note", "", "Free-text note")
	userCmd.AddCommand(addCmd)

	var editGroups []string
	var editNote string
	editCmd := &cobra.Command{
		Use:     "edit <username>",
		Short:   "Change a user's groups or note",
		Example: "  sudo aegis users edit bob --groups dev,ops",
		RunE: func(cmd *cobra.Command, args []string) error {
			payload := map[string]any{}
			if cmd.Flags().Changed("groups") {
				payload["groups"] = splitCSV(editGroups)
			}
			if cmd.Flags().Changed("note") {
				payload["note"] = editNote
			}
			if len(payload) == 0 {
				if !canPrompt(f) {
					return fmt.Errorf("nothing to change: pass --groups or --note")
				}
				var cur struct {
					User store.User `json:"user"`
				}
				if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, userPath(args[0]), nil, &cur); err != nil {
					return err
				}
				groups, err := askGroups(cmd, f, "Groups", "They decide which projects "+args[0]+" can open.", cur.User.Groups)
				if err != nil {
					return err
				}
				note, err := promptText("Note", "", cur.User.Note, false)
				if err != nil {
					return err
				}
				payload["groups"], payload["note"] = append([]string{}, groups...), note
				payload["version"] = cur.User.Version // chosen for the user as it was then
			}
			var resp struct {
				User store.User `json:"user"`
			}
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodPut, userPath(args[0]), payload, &resp); err != nil {
				return err
			}
			if f.asJSON {
				return printJSON(resp)
			}
			fmt.Printf("Updated user %s (groups: %s)\n", resp.User.Username, listOr(resp.User.Groups, "none"))
			return nil
		},
	}
	editCmd.Flags().StringSliceVarP(&editGroups, "groups", "g", nil, "Comma-separated groups; replaces the current list")
	editCmd.Flags().StringVar(&editNote, "note", "", "Free-text note; replaces the current one")
	userCmd.AddCommand(editCmd)

	for _, action := range []struct {
		name, short string
		enabled     bool
	}{
		{"enable", "Let a user sign in again", true},
		{"disable", "Block all of a user's credentials and sign out their sessions", false},
	} {
		act := action
		userCmd.AddCommand(&cobra.Command{
			Use:   act.name + " <username>",
			Short: act.short,
			RunE: func(cmd *cobra.Command, args []string) error {
				var resp struct {
					User store.User `json:"user"`
				}
				if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodPut, userPath(args[0]), map[string]any{
					"enabled": act.enabled,
				}, &resp); err != nil {
					return err
				}
				if f.asJSON {
					return printJSON(resp)
				}
				fmt.Printf("%s user %s\n", capitalize(enabledWord(resp.User.Enabled)), resp.User.Username)
				return nil
			},
		})
	}

	var rmYes bool
	removeCmd := &cobra.Command{
		Use:     "remove <username>",
		Aliases: []string{"delete", "rm"},
		Short:   "Delete a user and revoke all their credentials and sessions",
		RunE: func(cmd *cobra.Command, args []string) error {
			if err := confirm(rmYes, fmt.Sprintf("Delete user %s and revoke all their credentials?", args[0])); err != nil {
				return err
			}
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodDelete, userPath(args[0]), nil, nil); err != nil {
				return err
			}
			if f.asJSON {
				return printDone("user.remove", args[0], nil)
			}
			fmt.Printf("Removed user %s\n", args[0])
			return nil
		},
	}
	addYesFlag(removeCmd, &rmYes)
	userCmd.AddCommand(removeCmd)

	userCmd.AddCommand(newUserMTLSCmd(f), newUserTokenCmd(f), newUserSSOCmd(f))

	userCmd.AddCommand(&cobra.Command{
		Use:   "sessions <username>",
		Short: "List a user's active SSO sessions",
		RunE: func(cmd *cobra.Command, args []string) error {
			var resp struct {
				Sessions []store.SSOSession `json:"sessions"`
			}
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, userPath(args[0], "sessions"), nil, &resp); err != nil {
				return err
			}
			if f.asJSON {
				return printJSON(resp)
			}
			if len(resp.Sessions) == 0 {
				fmt.Printf("No active SSO sessions for %s.\n", args[0])
				return nil
			}
			tw := tabwriter.NewWriter(os.Stdout, 0, 2, 2, ' ', 0)
			fmt.Fprintln(tw, "ID\tIP\tLAST SEEN\tEXPIRES\tBROWSER")
			for _, s := range resp.Sessions {
				fmt.Fprintf(tw, "%d\t%s\t%s\t%s\t%s\n", s.ID, orDash(s.IP), fmtTime(s.LastSeenAt), fmtTime(s.ExpiresAt), orDash(s.UserAgent))
			}
			return tw.Flush()
		},
	})

	userCmd.AddCommand(&cobra.Command{
		Use:   "logout <username>",
		Short: "Sign a user out of all SSO sessions",
		RunE: func(cmd *cobra.Command, args []string) error {
			var resp struct {
				Revoked int64 `json:"revoked"`
			}
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodDelete, userPath(args[0], "sessions"), nil, &resp); err != nil {
				return err
			}
			if f.asJSON {
				return printDone("user.logout", args[0], map[string]any{"revoked": resp.Revoked})
			}
			fmt.Printf("Signed %s out of %d SSO session(s)\n", args[0], resp.Revoked)
			return nil
		},
	})

	return userCmd
}

// confirmReplace asks before a rotate command in a terminal. Scripts, which
// name the command on purpose, are not asked.
func confirmReplace(f *appFlags, yes bool, username, what string) error {
	if yes || !canPrompt(f) {
		return nil
	}
	return confirm(false, fmt.Sprintf("%s's %s: %s", username, what, lowerFirst(replaceQuestion)))
}

func enabledWord(enabled bool) string {
	if enabled {
		return "enabled"
	}
	return "disabled"
}

func capitalize(s string) string {
	if s == "" {
		return s
	}
	return strings.ToUpper(s[:1]) + s[1:]
}

func credentialNames(u store.User) []string {
	var out []string
	if u.MTLS != nil {
		out = append(out, "mtls"+expiredMark(&u.MTLS.NotAfter))
	}
	if u.Token != nil {
		out = append(out, "token"+expiredMark(u.Token.ExpiresAt))
	}
	if u.SSO != nil {
		out = append(out, "sso")
	}
	return out
}

// expired reports whether a credential's date has passed (nil: it has none).
func expired(at *time.Time) bool { return at != nil && !at.After(time.Now()) }

func expiredMark(at *time.Time) string {
	if expired(at) {
		return " (expired)"
	}
	return ""
}

// activeWord is a credential's state in a user's details.
func activeWord(at *time.Time) string {
	if expired(at) {
		return "expired"
	}
	return "active"
}

func expiresWord(at *time.Time) string {
	switch {
	case at == nil:
		return "never expires"
	case expired(at):
		return "since " + fmtDate(*at)
	}
	return "expires " + fmtDate(*at)
}

// ---------- mtls ----------

// certOutput is where an issued certificate bundle goes, checked before the
// certificate is issued: the private key exists only in the response, so a
// bad path found afterwards would lose it.
type certOutput struct {
	p12File string // -o ends in .p12: write only that file
	dir     string // otherwise: a directory, created if needed
	format  string // all | p12 | pem
}

func prepareCertOutput(outPath, format string) (*certOutput, error) {
	switch format {
	case "all", "p12", "pem":
	default:
		return nil, fmt.Errorf("unknown --format %q (valid: all, p12, pem)", format)
	}
	if strings.HasSuffix(strings.ToLower(outPath), ".p12") {
		if format == "pem" {
			return nil, fmt.Errorf("-o %s is a .p12 file, which can't hold --format pem; give a directory instead", outPath)
		}
		dir := filepath.Dir(outPath)
		if err := checkWritableDir(dir); err != nil {
			return nil, err
		}
		if _, err := os.Stat(outPath); err == nil {
			return nil, fmt.Errorf("%s already exists; remove it or choose another path", outPath)
		}
		return &certOutput{p12File: outPath, format: "p12"}, nil
	}
	if err := os.MkdirAll(outPath, 0o700); err != nil {
		return nil, fmt.Errorf("cannot create %s: %w", outPath, err)
	}
	if err := checkWritableDir(outPath); err != nil {
		return nil, err
	}
	return &certOutput{dir: outPath, format: format}, nil
}

func checkWritableDir(dir string) error {
	probe, err := os.CreateTemp(dir, ".aegis-write-check-*")
	if err != nil {
		return fmt.Errorf("cannot write to %s: %w", dir, err)
	}
	name := probe.Name()
	_ = probe.Close()
	return os.Remove(name)
}

// write saves the bundle and returns the files it wrote.
func (o *certOutput) write(username, certPEM, keyPEM, caPEM, p12B64 string) ([]string, error) {
	p12Bytes, err := base64.StdEncoding.DecodeString(p12B64)
	if err != nil {
		return nil, err
	}
	if o.p12File != "" {
		return []string{o.p12File}, ca.WriteFileAtomic(o.p12File, p12Bytes, 0o600)
	}
	var files []struct {
		name string
		data []byte
		mode os.FileMode
	}
	add := func(name string, data []byte, mode os.FileMode) {
		files = append(files, struct {
			name string
			data []byte
			mode os.FileMode
		}{filepath.Join(o.dir, name), data, mode})
	}
	if o.format == "all" || o.format == "p12" {
		add(username+".p12", p12Bytes, 0o600)
	}
	if o.format == "all" || o.format == "pem" {
		add(username+".crt", []byte(certPEM), 0o644)
		add(username+".key", []byte(keyPEM), 0o600)
		add("ca.pem", []byte(caPEM), 0o644)
	}
	var written []string
	for _, fl := range files {
		if err := ca.WriteFileAtomic(fl.name, fl.data, fl.mode); err != nil {
			return written, err
		}
		written = append(written, fl.name)
	}
	return written, nil
}

func newUserMTLSCmd(f *appFlags) *cobra.Command {
	mtlsCmd := &cobra.Command{Use: "mtls", Short: "Issue, rotate or revoke a user's client certificate"}

	makeIssue := func(name, endpoint, short string) *cobra.Command {
		var days int
		var outPath, format string
		var passwordless, yes bool
		cmd := &cobra.Command{
			Use:   name + " <username>",
			Short: short,
			Example: fmt.Sprintf(`  sudo aegis users mtls %[1]s alice -o ./alice          # alice.p12, .crt, .key, ca.pem
  sudo aegis users mtls %[1]s alice -o alice.p12        # just the .p12
  sudo aegis users mtls %[1]s alice --json              # bundle in the JSON output`, name),
			RunE: func(cmd *cobra.Command, args []string) error {
				if name == "rotate" {
					if err := confirmReplace(f, yes, args[0], "client certificate"); err != nil {
						return err
					}
				}
				return runMTLS(cmd, f, args[0], name == "rotate", mtlsOpts{outPath: outPath, format: format, days: days, passwordless: passwordless})
			},
		}
		cmd.Flags().IntVar(&days, "days", ca.DefaultClientDays, "Validity in days")
		cmd.Flags().StringVarP(&outPath, "output", "o", "", "Directory for the bundle, or a .p12 file path")
		cmd.Flags().StringVar(&format, "format", "all", "Files to write into a directory: all | p12 | pem")
		cmd.Flags().BoolVar(&passwordless, "no-p12-passphrase", false, "Don't password-protect the .p12")
		if name == "rotate" {
			addYesFlag(cmd, &yes)
		}
		return cmd
	}

	mtlsCmd.AddCommand(
		makeIssue("issue", "mtls", "Issue a client certificate for a user"),
		makeIssue("rotate", "mtls/rotate", "Replace a user's client certificate (the old one stops working at once)"),
	)

	var yes bool
	revokeCmd := &cobra.Command{
		Use:   "revoke <username>",
		Short: "Revoke a user's client certificate at once",
		RunE: func(cmd *cobra.Command, args []string) error {
			if err := confirm(yes, fmt.Sprintf("Revoke %s's client certificate?", args[0])); err != nil {
				return err
			}
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodDelete, userPath(args[0], "mtls"), nil, nil); err != nil {
				return err
			}
			if f.asJSON {
				return printDone("user.mtls.revoke", args[0], nil)
			}
			fmt.Printf("Revoked the client certificate of %s\n", args[0])
			return nil
		},
	}
	addYesFlag(revokeCmd, &yes)
	mtlsCmd.AddCommand(revokeCmd)
	return mtlsCmd
}

// ---------- token ----------

func newUserTokenCmd(f *appFlags) *cobra.Command {
	tokCmd := &cobra.Command{Use: "token", Short: "Issue, rotate or revoke a user's API token"}

	makeTok := func(name, endpoint, short string) *cobra.Command {
		var opts tokenOpts
		var yes bool
		cmd := &cobra.Command{
			Use:   name + " <username>",
			Short: short,
			Example: fmt.Sprintf(`  sudo aegis users token %[1]s billing-bot --expires-days 90
  sudo aegis users token %[1]s billing-bot --custom-file ./token   # your own token`, name),
			RunE: func(cmd *cobra.Command, args []string) error {
				if name == "rotate" {
					if err := confirmReplace(f, yes, args[0], "API token"); err != nil {
						return err
					}
				}
				return runToken(cmd, f, args[0], name == "rotate", opts)
			},
		}
		addCustomTokenFlags(cmd, &opts, "")
		cmd.Flags().IntVar(&opts.expiresDays, "expires-days", 0, "Days until the token expires (0 = never; rotate without it: as long as the one before)")
		if name == "rotate" {
			addYesFlag(cmd, &yes)
		}
		return cmd
	}

	tokCmd.AddCommand(
		makeTok("issue", "token", "Issue an API token for a user"),
		makeTok("rotate", "token/rotate", "Replace a user's API token (the old one stops working at once)"),
	)

	var yes bool
	revokeCmd := &cobra.Command{
		Use:   "revoke <username>",
		Short: "Revoke a user's API token at once",
		RunE: func(cmd *cobra.Command, args []string) error {
			if err := confirm(yes, fmt.Sprintf("Revoke %s's API token?", args[0])); err != nil {
				return err
			}
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodDelete, userPath(args[0], "token"), nil, nil); err != nil {
				return err
			}
			if f.asJSON {
				return printDone("user.token.revoke", args[0], nil)
			}
			fmt.Printf("Revoked the API token of %s\n", args[0])
			return nil
		},
	}
	addYesFlag(revokeCmd, &yes)
	tokCmd.AddCommand(revokeCmd)
	return tokCmd
}

// ---------- sso ----------

func newUserSSOCmd(f *appFlags) *cobra.Command {
	ssoCmd := &cobra.Command{Use: "sso", Short: "Set or remove a user's SSO password"}

	var passFile string
	setCmd := &cobra.Command{
		Use:     "set-password <username>",
		Aliases: []string{"rotate"},
		Short:   "Set a user's SSO password (signs out their existing sessions)",
		Example: `  sudo aegis users sso set-password alice
  printf '%s\n' "$PASSWORD" | sudo aegis users sso set-password alice`,
		RunE: func(cmd *cobra.Command, args []string) error {
			return runSetPassword(cmd, f, args[0], passFile)
		},
	}
	setCmd.Flags().StringVar(&passFile, "password-file", "", "Read the password from this file (use - for stdin)")
	ssoCmd.AddCommand(setCmd)

	var yes bool
	disableCmd := &cobra.Command{
		Use:   "disable <username>",
		Short: "Remove a user's SSO password and sign out their sessions",
		RunE: func(cmd *cobra.Command, args []string) error {
			if err := confirm(yes, fmt.Sprintf("Remove %s's SSO password and sign them out?", args[0])); err != nil {
				return err
			}
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodDelete, userPath(args[0], "sso"), nil, nil); err != nil {
				return err
			}
			if f.asJSON {
				return printDone("user.sso.disable", args[0], nil)
			}
			fmt.Printf("Removed the SSO password of %s and signed them out\n", args[0])
			return nil
		},
	}
	addYesFlag(disableCmd, &yes)
	ssoCmd.AddCommand(disableCmd)
	return ssoCmd
}

func splitCSV(items []string) []string {
	out := []string{}
	for _, it := range items {
		for _, p := range strings.Split(it, ",") {
			if t := strings.TrimSpace(p); t != "" {
				out = append(out, t)
			}
		}
	}
	return out
}

func showUser(cmd *cobra.Command, f *appFlags, username string) error {
	var resp struct {
		User     store.User         `json:"user"`
		Sessions []store.SSOSession `json:"sessions"`
	}
	if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, userPath(username), nil, &resp); err != nil {
		return err
	}
	if f.asJSON {
		return printJSON(resp)
	}
	u := resp.User
	fmt.Printf("User %s\n", u.Username)
	fmt.Printf("  Status: %s\n", enabledWord(u.Enabled))
	fmt.Printf("  Groups: %s\n", orDash(strings.Join(u.Groups, ", ")))
	if u.Note != "" {
		fmt.Printf("  Note:   %s\n", u.Note)
	}
	if u.MTLS != nil {
		at := &u.MTLS.NotAfter
		fmt.Printf("  mTLS:   %s, serial %s, %s\n", activeWord(at), short(u.MTLS.Serial, 16), expiresWord(at))
	} else {
		fmt.Printf("  mTLS:   not set\n")
	}
	if u.Token != nil {
		at := u.Token.ExpiresAt
		fmt.Printf("  Token:  %s, %s_••••, %s\n", activeWord(at), u.Token.Prefix, expiresWord(at))
	} else {
		fmt.Printf("  Token:  not set\n")
	}
	if u.SSO != nil {
		fmt.Printf("  SSO:    active, %d session(s)\n", len(resp.Sessions))
	} else {
		fmt.Printf("  SSO:    not set\n")
	}
	return nil
}
