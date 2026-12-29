package cli

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/spf13/cobra"

	assets "github.com/noblephox/aegis"
	"github.com/noblephox/aegis/internal/ca"
	"github.com/noblephox/aegis/internal/store"
)

// Modules are the optional parts of Aegis. The core (the daemon, Caddy and
// this CLI) is always there and needs none of them. Installing one does all
// steps at once: fetch its image, register it with the daemon, start it.

const (
	modPanel  = "panel"
	modSSO    = "sso"
	modTunnel = "tunnel"
)

// States of a module.
const (
	stateRunning      = "running"
	stateStopped      = "stopped"
	stateDisabled     = "disabled"
	stateNotInstalled = "not_installed"
)

// module is a part that runs as a container of its own.
type module struct {
	id, name, description string
	folder, image         string
	compose               []byte
}

var containerModules = []module{
	{modPanel, "Web panel", "Manage Aegis in a browser", "aegis-frontend", "ghcr.io/noblephox/aegis-frontend", assets.PanelCompose},
	{modSSO, "SSO portal", "One sign-in page for all projects that use SSO", "aegis-sso", "ghcr.io/noblephox/aegis-sso", assets.PortalCompose},
}

func moduleByID(id string) module {
	for _, m := range containerModules {
		if m.id == id {
			return m
		}
	}
	panic("no module " + id)
}

// dir is where the module's compose file and .env are.
func (m module) dir() string { return filepath.Join(envOr("AEGIS_MODULES_DIR", "/opt"), m.folder) }

func (m module) envFile() string { return filepath.Join(m.dir(), ".env") }

// moduleStatus is one row of `aegis modules list`, also read by aegis-ui.
type moduleStatus struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	State       string `json:"state"`
	Version     string `json:"version"`
	Host        string `json:"host"`
	Port        int    `json:"port"`
	Dir         string `json:"dir"`
	Detail      string `json:"detail"`
}

func newModulesCmd(f *appFlags) *cobra.Command {
	mods := &cobra.Command{
		Use:     "modules",
		Aliases: []string{"module"},
		Short:   "Install, update or remove the optional parts: web panel, SSO portal, tunnel",
		Long: `Aegis works without any module. Each one is optional and independent:

  panel    manage Aegis in a browser
  sso      one sign-in page for all projects that use SSO
  tunnel   connect other servers, so their apps can be projects here

The panel and the portal run as Docker containers, at the same version as
Aegis. The tunnel is a service of the aegis program itself.`,
		Example: `  sudo aegis modules
  sudo aegis modules install panel
  sudo aegis modules update`,
		RunE: func(cmd *cobra.Command, _ []string) error { return listModules(cmd, f) },
	}
	mods.AddCommand(&cobra.Command{
		Use:   "list",
		Short: "Show every module and whether it runs",
		RunE:  func(cmd *cobra.Command, _ []string) error { return listModules(cmd, f) },
	})

	install := &cobra.Command{Use: "install", Short: "Install a module, or change its address or port"}
	panel := newSetupPanelCmd(f, &installer{moduleByID(modPanel), f})
	panel.Use, panel.Short = modPanel, "Install the web panel"
	panel.Example = `  sudo aegis modules install panel
  sudo aegis modules install panel --subdomain aegis --port 3100 --group sudo`
	portal := newSetupSSOCmd(f, &installer{moduleByID(modSSO), f})
	portal.Use, portal.Short = modSSO, "Install the SSO portal"
	portal.Example = `  sudo aegis modules install sso
  sudo aegis modules install sso --subdomain auth --port 3200 --ttl 24h`
	install.AddCommand(panel, portal, newInstallTunnelCmd(f))

	mods.AddCommand(install, newModulesUpdateCmd(f), newModulesRemoveCmd(f))
	return mods
}

// ---------- list ----------

func listModules(cmd *cobra.Command, f *appFlags) error {
	list, err := moduleStates(cmd, f)
	if err != nil {
		return err
	}
	if f.asJSON {
		return printJSON(map[string]any{"modules": list})
	}
	tw := tabwriter.NewWriter(os.Stdout, 0, 2, 2, ' ', 0)
	fmt.Fprintln(tw, "MODULE\tSTATE\tVERSION\tADDRESS\tWHAT IT IS")
	for _, m := range list {
		host := m.Host
		if host != "" {
			host = "https://" + host
		}
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\n", m.ID, stateWords(m.State), orDash(m.Version), orDash(host), m.Description)
	}
	if err := tw.Flush(); err != nil {
		return err
	}
	for _, m := range list {
		if m.Detail != "" {
			fmt.Printf("\n%s: %s\n", m.ID, m.Detail)
		}
	}
	return nil
}

func stateWords(s string) string { return strings.ReplaceAll(s, "_", " ") }

func moduleStates(cmd *cobra.Command, f *appFlags) ([]moduleStatus, error) {
	s, err := fetchStatus(cmd, f)
	if err != nil {
		return nil, err
	}
	out := []moduleStatus{{ID: "core", Name: "Aegis", Description: "Users, projects, certificates and Caddy", State: stateRunning, Version: s.Version}}

	panel := newModuleStatus(modPanel)
	cur, err := currentPanel(cmd, f)
	if err != nil {
		return nil, err
	}
	if cur != nil {
		panel.Host, panel.Port = cur.Domain, upstreamPort(cur.Upstream, 3100)
		panel.fill()
		if len(cur.Domains) == 0 {
			panel.Detail = "It has no domain. Give it one: sudo aegis projects edit " + shellArg(cur.Name) + " --add-domain <domain>"
		}
		if !cur.Enabled {
			panel.State = stateDisabled
			panel.Detail = "Its site is turned off. Turn it on: sudo aegis projects enable " + shellArg(cur.Name)
		}
	}
	portal := newModuleStatus(modSSO)
	var cfg store.SSOConfig
	if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, "/api/v1/sso", nil, &cfg); err != nil {
		return nil, err
	}
	if cfg.State != store.SSOOff {
		portal.Host, portal.Port = cfg.Host, cfg.PortalPort
		portal.fill()
		if cfg.State == store.SSOWaiting && cfg.Reason != "" {
			portal.State, portal.Detail = stateStopped, "People sign in at the browser's password prompt until the portal answers. "+cfg.Reason
		}
	}
	tun, err := tunnelStatus(cmd, f)
	if err != nil {
		return nil, err
	}
	return append(out, panel, portal, tun), nil
}

func newModuleStatus(id string) moduleStatus {
	m := moduleByID(id)
	return moduleStatus{ID: m.id, Name: m.name, Description: m.description, State: stateNotInstalled}
}

// fill adds what the module's folder and port tell.
func (s *moduleStatus) fill() {
	m := moduleByID(s.ID)
	if _, err := os.Stat(m.dir()); err == nil {
		s.Dir = m.dir()
		s.Version = readEnvValue(m.envFile(), "IMAGE_TAG")
	}
	if answers(s.Port) {
		s.State = stateRunning
		return
	}
	s.State = stateStopped
	s.Detail = fmt.Sprintf("Nothing answers on 127.0.0.1:%d. Start it: sudo aegis modules install %s", s.Port, s.ID)
}

// answers asks the health check that the panel and the portal both have.
func answers(port int) bool {
	c := http.Client{Timeout: 2 * time.Second}
	resp, err := c.Get(fmt.Sprintf("http://127.0.0.1:%d/healthz", port))
	if err != nil {
		return false
	}
	_ = resp.Body.Close()
	return resp.StatusCode == http.StatusOK
}

func readEnvValue(path, key string) string {
	raw, _ := os.ReadFile(path)
	v := ""
	for _, line := range strings.Split(string(raw), "\n") {
		if val, ok := strings.CutPrefix(strings.TrimSpace(line), key+"="); ok {
			v = val
		}
	}
	return v
}

// ---------- install ----------

// installer adds to a setup command (`aegis init webpanel`) what makes it an
// installation: the image and files before, the start after. A nil one is the
// plain setup command, for people who run the container themselves.
type installer struct {
	module
	f *appFlags
}

// check runs before anything is asked.
func (in *installer) check(ctx context.Context) error { return checkDocker(ctx) }

// fetch runs before the daemon hears about the module: if the image can't be
// had, nothing has changed.
func (in *installer) fetch(ctx context.Context) error {
	tag := imageTag(in.f.version)
	progress("Downloading %s %s...", in.name, tag)
	if err := docker(ctx, "", "pull", "--quiet", in.image+":"+tag); err != nil {
		return fmt.Errorf("download %s: %w", in.name, err)
	}
	if err := os.MkdirAll(in.dir(), 0o755); err != nil {
		return err
	}
	// An own compose file stays.
	compose := filepath.Join(in.dir(), "docker-compose.yml")
	if _, err := os.Stat(compose); errors.Is(err, os.ErrNotExist) {
		if err := ca.WriteFileAtomic(compose, in.compose, 0o644); err != nil {
			return err
		}
	}
	return in.setTag(tag)
}

func (m module) setTag(tag string) error {
	return upsertEnvFile(m.envFile(), map[string]string{"IMAGE_TAG": tag}, []string{"IMAGE_TAG"})
}

// start runs the container and waits until it answers.
func (m module) start(ctx context.Context, port int) error {
	progress("Starting %s...", m.name)
	if err := docker(ctx, m.dir(), "compose", "up", "-d"); err != nil {
		return fmt.Errorf("start %s: %w", m.name, err)
	}
	for end := time.Now().Add(startWait); time.Now().Before(end); time.Sleep(200 * time.Millisecond) {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if answers(port) {
			progress("%s is running.", m.name)
			return nil
		}
	}
	return fmt.Errorf("%s was started, but does not answer on 127.0.0.1:%d; see: cd %s && sudo docker compose logs --tail 50", m.name, port, m.dir())
}

var startWait = 60 * time.Second

func progress(format string, args ...any) { fmt.Fprintf(os.Stderr, "==> "+format+"\n", args...) }

var releaseTag = regexp.MustCompile(`^v\d+\.\d+\.\d+`)

// imageTag is the image for this Aegis: a panel newer than the server does
// not work. A development build has no images of its own.
func imageTag(version string) string {
	if releaseTag.MatchString(version) {
		return version
	}
	return "latest"
}

func checkDocker(ctx context.Context) error {
	if _, err := exec.LookPath("docker"); err != nil {
		return errors.New("modules run in Docker, which is not on this server. Nothing was changed. Install it first: https://docs.docker.com/engine/install/")
	}
	if err := docker(ctx, "", "compose", "version"); err != nil {
		return fmt.Errorf("modules need Docker Compose v2 (docker compose). Nothing was changed: %w", err)
	}
	if err := docker(ctx, "", "info"); err != nil {
		return fmt.Errorf("Docker does not answer. Nothing was changed: %w", err)
	}
	return nil
}

// docker runs one docker command quietly; what it says is in the error.
func docker(ctx context.Context, dir string, args ...string) error {
	cmd := exec.CommandContext(ctx, "docker", args...)
	cmd.Dir = dir
	var out bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &out
	if err := cmd.Run(); err != nil {
		lines := strings.Split(strings.TrimSpace(out.String()), "\n")
		if last := strings.TrimSpace(lines[len(lines)-1]); last != "" {
			return errors.New(last)
		}
		return err
	}
	return nil
}

// ---------- update, remove ----------

// installedModules returns the installed ones among ids, or all without ids.
func installedModules(cmd *cobra.Command, f *appFlags, ids []string) ([]moduleStatus, error) {
	all, err := moduleStates(cmd, f)
	if err != nil {
		return nil, err
	}
	var out []moduleStatus
	for _, m := range all {
		if (m.ID == modPanel || m.ID == modSSO) && m.State != stateNotInstalled && (len(ids) == 0 || ids[0] == m.ID) {
			out = append(out, m)
		}
	}
	return out, nil
}

func checkModuleID(id string) error {
	switch id {
	case modPanel, modSSO, modTunnel:
		return nil
	}
	return fmt.Errorf("unknown module %q (modules: %s, %s, %s)", id, modPanel, modSSO, modTunnel)
}

func newModulesUpdateCmd(f *appFlags) *cobra.Command {
	return &cobra.Command{
		Use:   "update [module]",
		Short: "Bring modules to the version of Aegis (all of them without a name)",
		Args:  cobra.MaximumNArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			if len(args) == 1 {
				if err := checkModuleID(args[0]); err != nil {
					return err
				}
				if args[0] == modTunnel {
					return errors.New("the tunnel is part of the aegis program, and is updated with it")
				}
			}
			list, err := installedModules(cmd, f, args)
			if err != nil {
				return err
			}
			if len(list) == 0 && len(args) == 1 {
				return fmt.Errorf("%s is not installed; run: sudo aegis modules install %s", args[0], args[0])
			}
			if len(list) > 0 {
				if err := checkDocker(cmd.Context()); err != nil {
					return err
				}
			}
			done := []string{}
			for _, s := range list {
				m := moduleByID(s.ID)
				if s.Dir == "" {
					return fmt.Errorf("%s was not installed from %s, so it can't be updated here", m.name, m.dir())
				}
				if err := m.update(cmd.Context(), s, imageTag(f.version)); err != nil {
					return err
				}
				done = append(done, m.id)
			}
			if f.asJSON {
				return printJSON(map[string]any{"ok": true, "updated": done, "version": imageTag(f.version)})
			}
			if len(done) == 0 {
				fmt.Println("No modules are installed.")
				return nil
			}
			fmt.Printf("At %s now: %s\n", imageTag(f.version), strings.Join(done, ", "))
			return nil
		},
	}
}

// update leaves a module as it was when the new image can't be had.
func (m module) update(ctx context.Context, s moduleStatus, tag string) error {
	progress("Downloading %s %s...", m.name, tag)
	if err := m.setTag(tag); err != nil {
		return err
	}
	if err := docker(ctx, m.dir(), "compose", "pull", "--quiet"); err != nil {
		old := s.Version
		if old == "" {
			old = "latest"
		}
		return errors.Join(fmt.Errorf("download %s: %w; it stays as it was", m.name, err), m.setTag(old))
	}
	return m.start(ctx, s.Port)
}

func newModulesRemoveCmd(f *appFlags) *cobra.Command {
	var yes bool
	cmd := &cobra.Command{
		Use:   "remove <module>",
		Short: "Stop a module and take its site out of Caddy",
		RunE: func(cmd *cobra.Command, args []string) error {
			if err := checkModuleID(args[0]); err != nil {
				return err
			}
			if args[0] == modTunnel {
				if t, err := tunnelStatus(cmd, f); err != nil {
					return err
				} else if t.State == stateNotInstalled {
					return fmt.Errorf("%s is not installed", args[0])
				}
				if err := confirm(yes, "Remove the tunnel? Other servers can't connect any more."); err != nil {
					return err
				}
				if err := removeTunnel(cmd, f); err != nil {
					return err
				}
				if f.asJSON {
					return printDone("modules.remove", modTunnel, nil)
				}
				fmt.Println("Removed the tunnel.")
				return nil
			}
			list, err := installedModules(cmd, f, args)
			if err != nil {
				return err
			}
			if len(list) == 0 {
				return fmt.Errorf("%s is not installed", args[0])
			}
			m, s := moduleByID(args[0]), list[0]
			question, path := "Remove the web panel? Users, projects and settings stay.", "/api/v1/frontend"
			if m.id == modSSO {
				question, path = "Remove the SSO portal? Everybody is signed out, and SSO projects go back to the browser's password prompt.", "/api/v1/sso"
			}
			if err := confirm(yes, question); err != nil {
				return err
			}
			// Caddy first: nobody is sent to a page that is gone.
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodDelete, path, nil, nil); err != nil {
				return err
			}
			if s.Dir != "" {
				progress("Stopping %s...", m.name)
				if err := docker(cmd.Context(), s.Dir, "compose", "down"); err != nil {
					return fmt.Errorf("the site of %s is gone, but its container could not be stopped: %w; run: cd %s && sudo docker compose down", m.name, err, s.Dir)
				}
			}
			if f.asJSON {
				return printDone("modules.remove", m.id, map[string]any{"dir": s.Dir})
			}
			fmt.Printf("Removed %s.\n", m.name)
			if s.Dir != "" {
				fmt.Printf("Its settings and secrets are still in %s. Delete that folder if you don't need it.\n", s.Dir)
			}
			return nil
		},
	}
	addYesFlag(cmd, &yes)
	return cmd
}
