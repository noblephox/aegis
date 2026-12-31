package cli

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/charmbracelet/huh"
	"github.com/spf13/cobra"
	"golang.org/x/term"
)

// Command annotations read by finalizeTree.
const (
	// annoNoDaemon marks commands that never talk to the daemon socket
	// (serve, init, restore): they get no --socket flag.
	annoNoDaemon = "aegis/no-daemon"
	// annoNoJSON marks commands without structured output (serve).
	annoNoJSON = "aegis/no-json"
)

var argNamePattern = regexp.MustCompile(`<([^>]+)>`)

// finalizeTree applies the CLI's conventions to every command once the tree
// is built, so individual commands can't drift from them:
//
//   - A group command (`aegis user`) prints its help when run bare and fails
//     on an unknown subcommand (`aegis projects lst`) instead of exiting 0.
//   - A leaf command without explicit Args takes exactly the `<name>`
//     arguments its Use line declares, and says which one is missing. In a
//     terminal it shows a list to pick from instead (askMissingArg).
//   - --socket and --json are added to the commands that use them only.
func finalizeTree(cmd *cobra.Command, f *appFlags) {
	runnable := cmd.Run != nil || cmd.RunE != nil
	if cmd.HasSubCommands() {
		cmd.SuggestionsMinimumDistance = 2
		for _, sub := range cmd.Commands() {
			finalizeTree(sub, f)
		}
		if !runnable {
			cmd.Args = cobra.ArbitraryArgs
			cmd.RunE = groupRunE
			return
		}
		// A group that also runs on its own (`aegis init`, `aegis users alice`):
		// an argument that isn't one of its <names> is a mistyped subcommand.
		if cmd.Args == nil {
			cmd.Args = func(c *cobra.Command, args []string) error {
				if len(args) > len(argNamePattern.FindAllString(c.Use, -1)) {
					return groupRunE(c, args)
				}
				return nil
			}
		}
	} else if cmd.Args == nil {
		cmd.Args = argsFromUse(cmd)
		askMissingArg(cmd, f)
	}
	if cmd.Annotations[annoNoDaemon] == "" && cmd.Flags().Lookup("socket") == nil {
		cmd.Flags().StringVar(&f.socket, "socket", envOr("AEGIS_SOCKET", defaultSocket()), "Aegis daemon socket")
	}
	if cmd.Annotations[annoNoJSON] == "" && cmd.Flags().Lookup("json") == nil {
		cmd.Flags().BoolVar(&f.asJSON, "json", false, "Print JSON instead of text")
	}
}

// ---------- prompts ----------

func stdinIsTerminal() bool { return term.IsTerminal(int(os.Stdin.Fd())) }

// ask prompts for a value in a terminal, with the default filled in. Without a
// terminal it can't ask: it returns the default, or an error naming the
// flag to pass when there is none.
func ask(cmd *cobra.Command, label, def, flag string) (string, error) {
	if asJSON, _ := cmd.Flags().GetBool("json"); asJSON || !stdinIsTerminal() {
		if def != "" {
			return def, nil
		}
		return "", fmt.Errorf("%s is required (pass %s)", strings.ToLower(label[:1])+label[1:], flag)
	}
	return promptText(label, "", def, true)
}

// askIfUnset returns the flag's value when it was given, else asks.
func askIfUnset(cmd *cobra.Command, flag, val, label, def string) (string, error) {
	if cmd.Flags().Changed(flag) {
		return val, nil
	}
	return ask(cmd, label, def, "--"+flag)
}

func askIntIfUnset(cmd *cobra.Command, flag string, val int, label string, def int) (int, error) {
	if cmd.Flags().Changed(flag) {
		return val, nil
	}
	for {
		raw, err := ask(cmd, label, strconv.Itoa(def), "--"+flag)
		if err != nil {
			return 0, err
		}
		n, err := strconv.Atoi(raw)
		if err == nil && n > 0 {
			return n, nil
		}
		if asJSON, _ := cmd.Flags().GetBool("json"); asJSON || !stdinIsTerminal() {
			return 0, fmt.Errorf("invalid %s %q", flag, raw)
		}
		fmt.Fprintln(os.Stderr, "Enter a number.")
	}
}

func nilContext() context.Context { return context.Background() }

func groupRunE(cmd *cobra.Command, args []string) error {
	if len(args) == 0 {
		return cmd.Help()
	}
	msg := fmt.Sprintf("unknown command %q for %q", args[0], cmd.CommandPath())
	if s := cmd.SuggestionsFor(args[0]); len(s) > 0 {
		msg += fmt.Sprintf(" (did you mean %q?)", s[0])
	}
	return fmt.Errorf("%s; see '%s --help'", msg, cmd.CommandPath())
}

// atMostOneArg is for a command that asks for its one argument itself.
func atMostOneArg(c *cobra.Command, args []string) error {
	if len(args) > 1 {
		return fmt.Errorf("unexpected argument %q; see '%s --help'", args[1], c.CommandPath())
	}
	return nil
}

// argsFromUse checks positional args against the `<name>` placeholders in
// the command's Use line ("show <username>" takes exactly one).
func argsFromUse(cmd *cobra.Command) cobra.PositionalArgs {
	var names []string
	for _, m := range argNamePattern.FindAllStringSubmatch(cmd.Use, -1) {
		names = append(names, m[1])
	}
	return func(c *cobra.Command, args []string) error {
		switch {
		case len(args) < len(names):
			return fmt.Errorf("missing <%s>; see '%s --help'", names[len(args)], c.CommandPath())
		case len(args) > len(names):
			extra := args[len(names)]
			if len(names) == 0 {
				return fmt.Errorf("%q takes no arguments (got %q); see '%s --help'", c.CommandPath(), extra, c.CommandPath())
			}
			return fmt.Errorf("unexpected argument %q; see '%s --help'", extra, c.CommandPath())
		}
		return nil
	}
}

// askMissingArg lets a command that names an existing user, project or group
// (`aegis projects edit`) be run without it in a terminal: it shows the list.
// It also accepts a project's short name wherever one is expected.
func askMissingArg(cmd *cobra.Command, f *appFlags) {
	names := argNamePattern.FindAllStringSubmatch(cmd.Use, -1)
	if len(names) != 1 || cmd.RunE == nil {
		return
	}
	placeholder := names[0][1]
	pick := pickerFor(cmd, placeholder)
	if pick == nil {
		return
	}
	check, run := cmd.Args, cmd.RunE
	cmd.Args = func(c *cobra.Command, args []string) error {
		if len(args) == 0 && canPrompt(f) {
			return nil
		}
		return check(c, args)
	}
	cmd.RunE = func(c *cobra.Command, args []string) error {
		if len(args) == 0 {
			name, err := pick(c, f, capitalize(c.Name())+" which "+c.Parent().Name()[:len(c.Parent().Name())-1]+"?")
			if err != nil {
				return err
			}
			args = []string{name}
		} else if placeholder == "name-or-domain" {
			ref, err := resolveProject(c, f, args[0])
			if err != nil {
				return err
			}
			args = []string{ref}
		}
		return run(c, args)
	}
}

// confirm asks before a destructive or hard-to-undo action. --yes skips the
// question; without a terminal to ask on, the command refuses instead of
// guessing.
func confirm(yes bool, question string) error {
	if yes {
		return nil
	}
	if !term.IsTerminal(int(os.Stdin.Fd())) {
		return errors.New("refusing without confirmation: stdin is not a terminal; pass --yes")
	}
	ok := false
	if err := runField(huh.NewConfirm().Title(question).Affirmative("Yes").Negative("No").Value(&ok)); err != nil {
		return err
	}
	if !ok {
		return errCancelled
	}
	return nil
}

func addYesFlag(cmd *cobra.Command, yes *bool) {
	cmd.Flags().BoolVarP(yes, "yes", "y", false, "Don't ask for confirmation")
}

// orDash renders an empty value as "-", the placeholder every table and
// detail view uses.
func orDash(s string) string {
	if strings.TrimSpace(s) == "" {
		return "-"
	}
	return s
}

func lowerFirst(s string) string { return strings.ToLower(s[:1]) + s[1:] }

func listOr(items []string, empty string) string {
	if len(items) == 0 {
		return empty
	}
	return strings.Join(items, ",")
}

// Dates and times: one format each, always UTC and labelled as such.
func fmtDate(t time.Time) string { return t.UTC().Format("2006-01-02") }

func fmtTime(t time.Time) string { return t.UTC().Format("2006-01-02 15:04 UTC") }

// fmtDateString formats an RFC3339 string from the API as a date.
func fmtDateString(s string) string {
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return fmtDate(t)
	}
	return s
}

// short cuts an identifier for a table without panicking on short input.
func short(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n]
}

// printEmpty prints the line a list shows when it has no rows.
func printEmpty(what string) {
	fmt.Printf("No %s.\n", what)
}

// printDone is the JSON shape of every command that removes, revokes or
// disables something: {"ok": true, "action": "user.remove", "target": "alice"}.
func printDone(action, target string, extra map[string]any) error {
	out := map[string]any{"ok": true, "action": action, "target": target}
	for k, v := range extra {
		out[k] = v
	}
	return printJSON(out)
}

// errorText normalises an error for "error: ..." output: daemon messages are
// written as sentences ("User alice not found."), CLI ones in Go style.
func errorText(err error) string {
	msg := strings.TrimSpace(err.Error())
	msg = strings.TrimSuffix(msg, ".")
	if msg != "" {
		r := []rune(msg)
		// Lowercase a leading capital unless it starts an acronym ("CA", "SSO") or a name.
		first, _, _ := strings.Cut(msg, " ")
		if !slices.Contains([]string{"Aegis", "Caddy", "Cloudflare", "Docker"}, first) && len(r) > 1 && r[0] >= 'A' && r[0] <= 'Z' && !(r[1] >= 'A' && r[1] <= 'Z') {
			r[0] = r[0] + ('a' - 'A')
		}
		msg = string(r)
	}
	return msg
}

// Main runs the CLI and returns the process exit code. Errors go to stderr,
// as {"error": "..."} when --json was given.
func Main(version string) int {
	root, f := newRoot(version)
	if err := root.Execute(); err != nil {
		msg := errorText(err)
		if f.asJSON {
			enc := json.NewEncoder(os.Stderr)
			_ = enc.Encode(map[string]string{"error": msg})
		} else {
			fmt.Fprintf(os.Stderr, "error: %s\n", msg)
		}
		return 1
	}
	return 0
}
