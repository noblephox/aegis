package cli

import (
	"fmt"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strconv"
	"strings"
	"text/tabwriter"

	"github.com/noblephox/aegis/internal/auth"
	"github.com/noblephox/aegis/internal/store"
	"github.com/spf13/cobra"
)

const allOthers = "*"

func newPathsCmd(f *appFlags) *cobra.Command {
	pathsCmd := &cobra.Command{
		Use:   "paths <name-or-domain>",
		Short: "Who may open which paths of a project",
		Long: `The rules of a project, from top to bottom: the first one that fits a path
counts. "*" stands for all other paths and is always the last. A rule for
groups on /admin covers everything below it too, as does one on /admin/*.

  sudo aegis projects paths grafana
  sudo aegis projects paths set grafana '/admin/*' --groups sudo,ops
  sudo aegis projects paths set grafana /healthz --anyone
  sudo aegis projects paths set grafana '*' --groups everyone
  sudo aegis projects paths move grafana /healthz 1
  sudo aegis projects paths remove grafana /healthz`,
		RunE: func(cmd *cobra.Command, args []string) error {
			p, err := getProject(cmd, f, args[0])
			if err != nil {
				return err
			}
			if f.asJSON {
				return printJSON(map[string]any{"project": p.Name, "auth_mode": p.AuthMode, "rules": p.Rules, "rest_access": p.RestAccess, "groups": p.Groups})
			}
			return printPaths(p)
		},
	}
	pathsCmd.Args = argsFromUse(pathsCmd)

	var groups []string
	var anyone bool
	var at int
	setCmd := &cobra.Command{
		Use:   "set <name-or-domain> <path>",
		Short: "Say who may open a path (a new rule goes to the end, before \"*\")",
		Example: `  sudo aegis projects paths set grafana '/admin/*' --groups sudo,ops
  sudo aegis projects paths set grafana /healthz --anyone --at 1`,
		RunE: func(cmd *cobra.Command, args []string) error {
			if anyone == cmd.Flags().Changed("groups") {
				return fmt.Errorf("say who: --groups <groups> (\"\" for nobody) or --anyone")
			}
			rule := store.PathRule{Path: args[1], Access: store.AccessGroups, Groups: splitCSV(groups)}
			if anyone {
				rule.Access, rule.Groups = store.AccessAnyone, []string{}
			}
			return editPaths(cmd, f, args[0], func(p store.Project) (map[string]any, error) {
				if rule.Path == allOthers {
					if at != 0 {
						return nil, fmt.Errorf("\"*\" is always the last")
					}
					change := map[string]any{"rest_access": rule.Access}
					if !anyone {
						change["groups"] = rule.Groups
					}
					return change, nil
				}
				rules := slices.Clone(p.Rules)
				i := ruleAt(rules, rule.Path)
				if i < 0 {
					rules = append(rules, rule)
					i = len(rules) - 1
				} else {
					rules[i] = rule
				}
				if at != 0 {
					var err error
					if rules, err = moveRule(rules, i, at); err != nil {
						return nil, err
					}
				}
				return map[string]any{"rules": rules}, nil
			})
		},
	}
	setCmd.Flags().StringSliceVarP(&groups, "groups", "g", nil, "Comma-separated groups; one of them is enough")
	setCmd.Flags().BoolVar(&anyone, "anyone", false, "Open it to everybody, without sign-in")
	setCmd.Flags().IntVar(&at, "at", 0, "Place in the list, from 1 (default: where it is, or the end)")
	pathsCmd.AddCommand(setCmd)

	pathsCmd.AddCommand(&cobra.Command{
		Use:   "move <name-or-domain> <path> <place>",
		Short: "Move a rule to another place in the list, from 1",
		RunE: func(cmd *cobra.Command, args []string) error {
			to, err := strconv.Atoi(args[2])
			if err != nil {
				return fmt.Errorf("%q is no place in the list: give a number from 1", args[2])
			}
			return editPaths(cmd, f, args[0], func(p store.Project) (map[string]any, error) {
				i := ruleAt(p.Rules, args[1])
				if i < 0 {
					return nil, noRule(p, args[1])
				}
				rules, err := moveRule(slices.Clone(p.Rules), i, to)
				return map[string]any{"rules": rules}, err
			})
		},
	})

	pathsCmd.AddCommand(&cobra.Command{
		Use:     "remove <name-or-domain> <path>",
		Aliases: []string{"delete", "rm"},
		Short:   "Remove a rule: the path goes by the rules below it again",
		RunE: func(cmd *cobra.Command, args []string) error {
			return editPaths(cmd, f, args[0], func(p store.Project) (map[string]any, error) {
				i := ruleAt(p.Rules, args[1])
				if i < 0 {
					return nil, noRule(p, args[1])
				}
				return map[string]any{"rules": slices.Delete(slices.Clone(p.Rules), i, i+1)}, nil
			})
		},
	})
	return pathsCmd
}

func getProject(cmd *cobra.Command, f *appFlags, name string) (store.Project, error) {
	var cur struct {
		Project projectItemResp `json:"project"`
	}
	name, err := resolveProject(cmd, f, name)
	if err != nil {
		return store.Project{}, err
	}
	err = NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, "/api/v1/projects/"+url.PathEscape(name), nil, &cur)
	return cur.Project.Project, err
}

// editPaths saves what edit makes of the project as it is now.
func editPaths(cmd *cobra.Command, f *appFlags, name string, edit func(store.Project) (map[string]any, error)) error {
	p, err := getProject(cmd, f, name)
	if err != nil {
		return err
	}
	if p.AuthMode == store.AuthModePublic {
		return fmt.Errorf("%s is public: anyone may open every path. Give it a way to sign in first: sudo aegis projects edit %s --auth sso", p.Name, shellArg(p.Name))
	}
	change, err := edit(p)
	if err != nil {
		return err
	}
	change["version"] = p.Version
	var saved projectSaved
	if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodPut, fmt.Sprintf("/api/v1/projects/%d", p.ID), change, &saved); err != nil {
		return err
	}
	if f.asJSON {
		return printJSON(saved)
	}
	saved.printNotice()
	warnShadowed(saved.Project.Rules)
	return printPaths(saved.Project.Project)
}

func ruleAt(rules []store.PathRule, path string) int {
	return slices.IndexFunc(rules, func(r store.PathRule) bool { return strings.EqualFold(r.Path, path) })
}

func noRule(p store.Project, path string) error {
	return fmt.Errorf("%s has no rule for %s; see: sudo aegis projects paths %s", p.Name, path, shellArg(p.Name))
}

func moveRule(rules []store.PathRule, from, to int) ([]store.PathRule, error) {
	if to < 1 || to > len(rules) {
		return nil, fmt.Errorf("the place must be 1 to %d", len(rules))
	}
	r := rules[from]
	return slices.Insert(slices.Delete(rules, from, from+1), to-1, r), nil
}

// covers reports whether everything that r is for goes by above already.
func covers(above, r store.PathRule) bool {
	for _, p := range auth.RulePatterns(r) {
		if !slices.ContainsFunc(auth.RulePatterns(above), func(by string) bool {
			by, p := strings.ToLower(by), strings.ToLower(p)
			wide, ok := strings.CutSuffix(by, "*")
			return by == p || ok && !strings.Contains(wide, "*") && strings.HasPrefix(p, wide)
		}) {
			return false
		}
	}
	return true
}

// warnShadowed names the rules that a wider one above them keeps from counting.
func warnShadowed(rules []store.PathRule) {
	for i, r := range rules {
		for _, above := range rules[:i] {
			if covers(above, r) {
				fmt.Fprintf(os.Stderr, "Warning: %s never counts, because %s above it fits first. Move it up to change that.\n", r.Path, above.Path)
				break
			}
		}
	}
}

func whoOpens(access string, groups []string) string {
	switch {
	case access == store.AccessAnyone:
		return "anyone, no sign-in"
	case len(groups) == 0:
		return "nobody"
	}
	return strings.Join(groups, ", ")
}

func printPaths(p store.Project) error {
	if p.AuthMode == store.AuthModePublic {
		fmt.Printf("%s is public: anyone may open every path.\n", p.Name)
		return nil
	}
	fmt.Printf("Paths of %s\n", p.Name)
	tw := tabwriter.NewWriter(os.Stdout, 0, 2, 2, ' ', 0)
	fmt.Fprintln(tw, "#\tPATH\tWHO")
	for i, r := range p.Rules {
		fmt.Fprintf(tw, "%d\t%s\t%s\n", i+1, r.Path, whoOpens(r.Access, r.Groups))
	}
	fmt.Fprintf(tw, "-\t%s\t%s\n", allOthers, whoOpens(p.RestAccess, p.Groups))
	return tw.Flush()
}

// describePaths is every rule on one line, in order.
func describePaths(p store.Project) string {
	out := make([]string, 0, len(p.Rules))
	for _, r := range p.Rules {
		out = append(out, r.Path+" ("+whoOpens(r.Access, r.Groups)+")")
	}
	if len(out) == 0 {
		return "none"
	}
	return strings.Join(out, "; ")
}
