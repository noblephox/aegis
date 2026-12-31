package cli

import (
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strings"
	"text/tabwriter"

	"github.com/spf13/cobra"

	"github.com/noblephox/aegis/internal/logging"
	"github.com/noblephox/aegis/internal/store"
)

// ---------- groups ----------

func newGroupsCmd(f *appFlags) *cobra.Command {
	grpCmd := &cobra.Command{
		Use:     "groups <name>",
		Aliases: []string{"group"},
		Short:   "Manage access-control groups (assigned to users and projects)",
		Long: `Groups are a fixed category managed independently from users and projects.
A fresh server has one group, everyone: each new user and each new project
gets it. Any group can be such a default, for users, for projects or both. Users without groups cannot access
any protected project; aegis init webpanel creates the sudo group (or your
--group override) automatically.

  aegis groups list
  aegis groups new ops --description "Operations team"
  aegis groups edit ops --default-users
  aegis groups ops
  aegis groups delete ops`,
		RunE: func(cmd *cobra.Command, args []string) error {
			if len(args) == 0 {
				if canMenu(f) {
					return groupsMenu(cmd, f)
				}
				return cmd.Help()
			}
			name := args[0]
			err := showGroup(cmd, f, name)
			if err != nil && strings.Contains(err.Error(), "not found") {
				if s := cmd.SuggestionsFor(name); len(s) > 0 {
					return fmt.Errorf("%w (did you mean 'aegis groups %s'?)", err, s[0])
				}
			}
			return err
		},
	}

	grpCmd.AddCommand(&cobra.Command{
		Use:   "list",
		Short: "List all groups with user and project counts",
		RunE: func(cmd *cobra.Command, _ []string) error {
			var resp struct {
				Groups []store.Group `json:"groups"`
			}
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, "/api/v1/groups", nil, &resp); err != nil {
				return err
			}
			if f.asJSON {
				return printJSON(resp)
			}
			if len(resp.Groups) == 0 {
				printEmpty("groups")
				return nil
			}
			tw := tabwriter.NewWriter(os.Stdout, 0, 2, 2, ' ', 0)
			fmt.Fprintln(tw, "NAME\tUSERS\tPROJECTS\tADDED TO NEW\tDESCRIPTION")
			for _, g := range resp.Groups {
				fmt.Fprintf(tw, "%s\t%d\t%d\t%s\t%s\n", g.Name, g.UserCount, g.ProjectCount, addedTo(g), orDash(g.Description))
			}
			return tw.Flush()
		},
	})

	grpCmd.AddCommand(&cobra.Command{
		Use:   "show <name>",
		Short: "Show a group's members and projects (same as: aegis groups <name>)",
		RunE: func(cmd *cobra.Command, args []string) error {
			return showGroup(cmd, f, args[0])
		},
	})

	var newDesc string
	var newForUsers, newForProjects bool
	newCmd := &cobra.Command{
		Use:     "new [name]",
		Aliases: []string{"add"},
		Short:   "Create a new group",
		Example: `  sudo aegis groups new ops
  sudo aegis groups new ops --description "Operations team"`,
		Args: atMostOneArg,
		RunE: func(cmd *cobra.Command, args []string) error {
			name := ""
			if len(args) == 1 {
				name = args[0]
			} else {
				var err error
				name, err = ask(cmd, "Group name", "", "<name>")
				if err != nil {
					return err
				}
			}
			var resp struct {
				Group store.Group `json:"group"`
			}
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodPost, "/api/v1/groups", map[string]any{
				"name":        name,
				"description": newDesc, "default_users": newForUsers, "default_projects": newForProjects,
			}, &resp); err != nil {
				return err
			}
			if f.asJSON {
				return printJSON(resp)
			}
			fmt.Printf("Created group %s\n", resp.Group.Name)
			return nil
		},
	}
	newCmd.Flags().StringVarP(&newDesc, "description", "d", "", "Optional short description")
	newCmd.Flags().BoolVar(&newForUsers, "default-users", false, "Add it to every new user")
	newCmd.Flags().BoolVar(&newForProjects, "default-projects", false, "Add it to every new project")
	grpCmd.AddCommand(newCmd)

	var editDesc string
	var editForUsers, editForProjects bool
	editCmd := &cobra.Command{
		Use:     "edit <name>",
		Aliases: []string{"update"},
		Short:   "Change a group: its description, and whether new users or projects get it",
		RunE: func(cmd *cobra.Command, args []string) error {
			changes := map[string]any{}
			if cmd.Flags().Changed("default-users") {
				changes["default_users"] = editForUsers
			}
			if cmd.Flags().Changed("default-projects") {
				changes["default_projects"] = editForProjects
			}
			if len(changes) == 0 || cmd.Flags().Changed("description") {
				changes["description"] = &editDesc
			}
			if len(changes) == 1 && changes["description"] != nil && !cmd.Flags().Changed("description") {
				if !canPrompt(f) {
					return fmt.Errorf("nothing to change: pass --description, --default-users or --default-projects")
				}
				var cur struct {
					Group store.GroupDetail `json:"group"`
				}
				err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, "/api/v1/groups/"+url.PathEscape(args[0]), nil, &cur)
				if err != nil {
					return err
				}
				if editDesc, err = promptText("Description", "", cur.Group.Description, false); err != nil {
					return err
				}
			}
			var resp struct {
				Group store.Group `json:"group"`
			}
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodPut, "/api/v1/groups/"+url.PathEscape(args[0]), changes, &resp); err != nil {
				return err
			}
			if f.asJSON {
				return printJSON(resp)
			}
			fmt.Printf("Updated group %s\n", resp.Group.Name)
			return nil
		},
	}
	editCmd.Flags().StringVarP(&editDesc, "description", "d", "", "New description")
	editCmd.Flags().BoolVar(&editForUsers, "default-users", false, "Add it to every new user (=false: no longer)")
	editCmd.Flags().BoolVar(&editForProjects, "default-projects", false, "Add it to every new project (=false: no longer)")
	grpCmd.AddCommand(editCmd)

	var force, yes bool
	delCmd := &cobra.Command{
		Use:     "delete <name>",
		Aliases: []string{"rm", "remove"},
		Short:   "Delete a group (rejected while assigned to users or projects unless --force)",
		RunE: func(cmd *cobra.Command, args []string) error {
			name := args[0]
			prompt := fmt.Sprintf("Delete group %s?", name)
			if force {
				prompt = fmt.Sprintf("Force-delete group %s and remove it from all users and projects?", name)
			}
			if err := confirm(yes, prompt); err != nil {
				return err
			}
			path := "/api/v1/groups/" + url.PathEscape(name)
			if force {
				path += "?force=1"
			}
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodDelete, path, nil, nil); err != nil {
				return err
			}
			if f.asJSON {
				return printDone("group.delete", name, map[string]any{"force": force})
			}
			fmt.Printf("Deleted group %s\n", name)
			return nil
		},
	}
	delCmd.Flags().BoolVar(&force, "force", false, "Remove group even if assigned to users or projects")
	addYesFlag(delCmd, &yes)
	grpCmd.AddCommand(delCmd)

	return grpCmd
}

func showGroup(cmd *cobra.Command, f *appFlags, name string) error {
	var resp struct {
		Group store.GroupDetail `json:"group"`
	}
	if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, "/api/v1/groups/"+url.PathEscape(name), nil, &resp); err != nil {
		return err
	}
	if f.asJSON {
		return printJSON(resp)
	}
	g := resp.Group
	fmt.Printf("Group %s\n", g.Name)
	if g.Description != "" {
		fmt.Printf("  Description: %s\n", g.Description)
	}
	fmt.Printf("  Added to:    %s\n", addedTo(g.Group))
	fmt.Printf("  Created:     %s\n", fmtDate(g.CreatedAt))
	fmt.Printf("  Users (%d):   %s\n", g.UserCount, listOr(g.Users, "-"))
	fmt.Printf("  Projects (%d): %s\n", g.ProjectCount, listOr(g.Projects, "-"))
	return nil
}

// addedTo says what gets the group by itself.
func addedTo(g store.Group) string {
	switch {
	case g.DefaultUsers && g.DefaultProjects:
		return "users, projects"
	case g.DefaultUsers:
		return "users"
	case g.DefaultProjects:
		return "projects"
	}
	return "-"
}

// ---------- logs ----------

type logPolicyResp struct {
	Policy       store.LogPolicy   `json:"policy"`
	LogDir       string            `json:"log_dir"`
	AuditStats   store.AuditStats  `json:"audit_stats"`
	DaemonLogs   logging.FileStats `json:"daemon_logs"`
	CaddyLogs    logging.FileStats `json:"caddy_logs"`
	AuditDeleted int64             `json:"audit_deleted,omitempty"`
	FilesRemoved int               `json:"files_removed,omitempty"`
}

func newLogsCmd(f *appFlags) *cobra.Command {
	var tailLimit int
	logsCmd := &cobra.Command{
		Use:     "logs",
		Aliases: []string{"log"},
		Short:   "Inspect daemon/auth event logs and manage log retention policy",
		Long: `View recent daemon and authentication events stored in /var/log/aegis/aegis.log
and manage retention (TTL + max size) for the SQLite audit log, daemon/auth logs,
and Caddy HTTP access logs.

  aegis logs                  show recent daemon & auth events
  aegis logs policy           show retention policy & disk usage
  aegis logs policy set ...   update TTL / max-size caps
  aegis logs prune            prune expired or oversized logs now`,
		RunE: func(cmd *cobra.Command, _ []string) error {
			return runLogsTail(cmd, f, tailLimit)
		},
	}
	logsCmd.Flags().IntVar(&tailLimit, "limit", 50, "Maximum number of events to show")

	var subLimit int
	tailCmd := &cobra.Command{
		Use:   "tail",
		Short: "Show recent daemon and authentication events",
		RunE: func(cmd *cobra.Command, _ []string) error {
			return runLogsTail(cmd, f, subLimit)
		},
	}
	tailCmd.Flags().IntVar(&subLimit, "limit", 50, "Maximum number of events to show")
	logsCmd.AddCommand(tailCmd)

	policyCmd := &cobra.Command{
		Use:   "policy",
		Short: "Show log storage paths, disk usage, and retention policy",
		RunE: func(cmd *cobra.Command, _ []string) error {
			var resp logPolicyResp
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, "/api/v1/logs/policy", nil, &resp); err != nil {
				return err
			}
			if f.asJSON {
				return printJSON(resp)
			}
			printLogPolicy(resp)
			return nil
		},
	}

	var (
		auditTTL    int
		auditMaxMB  int
		logTTL      int
		logMaxMB    int
		logTotalMB  int
		caddyAccess bool
	)
	setCmd := &cobra.Command{
		Use:   "set",
		Short: "Update log retention TTL and max-size limits",
		Example: `  sudo aegis logs policy set --audit-ttl 90 --audit-max-mb 50
  sudo aegis logs policy set --log-ttl 14 --log-max-mb 25 --log-total-mb 200 --caddy-access=true`,
		RunE: func(cmd *cobra.Command, _ []string) error {
			payload := map[string]any{}
			if cmd.Flags().Changed("audit-ttl") {
				payload["audit_ttl_days"] = auditTTL
			}
			if cmd.Flags().Changed("audit-max-mb") {
				payload["audit_max_mb"] = auditMaxMB
			}
			if cmd.Flags().Changed("log-ttl") {
				payload["log_ttl_days"] = logTTL
			}
			if cmd.Flags().Changed("log-max-mb") {
				payload["log_max_size_mb"] = logMaxMB
			}
			if cmd.Flags().Changed("log-total-mb") {
				payload["log_max_total_mb"] = logTotalMB
			}
			if cmd.Flags().Changed("caddy-access") {
				payload["caddy_access_logs"] = caddyAccess
			}
			if len(payload) == 0 {
				return fmt.Errorf("nothing to change: pass at least one flag (--audit-ttl, --audit-max-mb, --log-ttl, --log-max-mb, --log-total-mb, --caddy-access)")
			}
			var resp logPolicyResp
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodPut, "/api/v1/logs/policy", payload, &resp); err != nil {
				return err
			}
			if f.asJSON {
				return printJSON(resp)
			}
			fmt.Println("Updated log retention policy:")
			printLogPolicy(resp)
			return nil
		},
	}
	setCmd.Flags().IntVar(&auditTTL, "audit-ttl", store.DefaultAuditTTLDays, "Audit log TTL in days (0 = unlimited)")
	setCmd.Flags().IntVar(&auditMaxMB, "audit-max-mb", store.DefaultAuditMaxMB, "Audit log max size in MB")
	setCmd.Flags().IntVar(&logTTL, "log-ttl", store.DefaultLogTTLDays, "Rotated file & Caddy log TTL in days")
	setCmd.Flags().IntVar(&logMaxMB, "log-max-mb", store.DefaultLogMaxSizeMB, "Max size per rotated log file in MB")
	setCmd.Flags().IntVar(&logTotalMB, "log-total-mb", store.DefaultLogMaxTotalMB, "Max total size per file log stream in MB")
	setCmd.Flags().BoolVar(&caddyAccess, "caddy-access", true, "Write Caddy HTTP JSON access logs")
	policyCmd.AddCommand(setCmd)
	logsCmd.AddCommand(policyCmd)

	logsCmd.AddCommand(&cobra.Command{
		Use:   "prune",
		Short: "Prune expired or oversized audit and daemon logs now",
		RunE: func(cmd *cobra.Command, _ []string) error {
			var resp logPolicyResp
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodPost, "/api/v1/logs/prune", nil, &resp); err != nil {
				return err
			}
			if f.asJSON {
				return printJSON(resp)
			}
			fmt.Printf("Pruned %d audit row(s) and %d rotated log file(s).\n", resp.AuditDeleted, resp.FilesRemoved)
			return nil
		},
	})

	return logsCmd
}

func runLogsTail(cmd *cobra.Command, f *appFlags, limit int) error {
	path := fmt.Sprintf("/api/v1/logs/events?limit=%d", limit)
	var resp struct {
		Events []logging.Event `json:"events"`
	}
	if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, path, nil, &resp); err != nil {
		return err
	}
	if f.asJSON {
		return printJSON(resp)
	}
	if len(resp.Events) == 0 {
		printEmpty("log events")
		return nil
	}
	if limit > 500 && len(resp.Events) == 500 {
		defer fmt.Fprintln(os.Stderr, "These are the newest 500 events, the most it shows. The rest is in the log directory: sudo aegis logs policy")
	}
	tw := tabwriter.NewWriter(os.Stdout, 0, 2, 2, ' ', 0)
	fmt.Fprintln(tw, "TIME\tLEVEL\tEVENT\tACTOR\tHOST\tDETAIL")
	for _, e := range resp.Events {
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\t%s\n",
			fmtTime(e.Timestamp), e.Level, e.Event, orDash(e.Actor), orDash(e.Host), orDash(e.Detail))
	}
	return tw.Flush()
}

func printLogPolicy(resp logPolicyResp) {
	p := resp.Policy
	auditTTL := fmt.Sprintf("%dd", p.AuditTTLDays)
	if p.AuditTTLDays == 0 {
		auditTTL = "unlimited"
	}
	fmt.Printf("Log directory:   %s\n", orDash(resp.LogDir))
	fmt.Printf("Audit log (DB):  %d entries (%s) — TTL %s, max %d MB\n",
		resp.AuditStats.Count, formatBytes(resp.AuditStats.Bytes), auditTTL, p.AuditMaxMB)
	fmt.Printf("Daemon & auth:   %d file(s) (%s) — TTL %dd, %d MB/file, %d MB total\n",
		resp.DaemonLogs.Files, formatBytes(resp.DaemonLogs.Bytes), p.LogTTLDays, p.LogMaxSizeMB, p.LogMaxTotalMB)
	caddyStatus := "disabled"
	if p.CaddyAccessLogs {
		caddyStatus = fmt.Sprintf("enabled — %d file(s) (%s), TTL %dd, %d MB/file, %d MB total",
			resp.CaddyLogs.Files, formatBytes(resp.CaddyLogs.Bytes), p.LogTTLDays, p.LogMaxSizeMB, p.LogMaxTotalMB)
	}
	fmt.Printf("Caddy access:    %s\n", caddyStatus)
}

func formatBytes(b int64) string {
	switch {
	case b >= 1024*1024*1024:
		return fmt.Sprintf("%.2f GB", float64(b)/(1024*1024*1024))
	case b >= 1024*1024:
		return fmt.Sprintf("%.2f MB", float64(b)/(1024*1024))
	case b >= 1024:
		return fmt.Sprintf("%.1f KB", float64(b)/1024)
	default:
		return fmt.Sprintf("%d B", b)
	}
}
