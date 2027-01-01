package cli

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"text/tabwriter"
	"time"

	"github.com/spf13/cobra"

	"github.com/noblephox/aegis/internal/daemon"
	"github.com/noblephox/aegis/internal/tunnel"
)

type serverItem struct {
	Name     string     `json:"name"`
	State    string     `json:"state"`
	Version  string     `json:"version"`
	LastSeen *time.Time `json:"last_seen,omitempty"`
	SSH      string     `json:"ssh"` // where its SSH server is; "": not reachable
	Projects []struct {
		Name     string `json:"name"`
		Upstream string `json:"upstream"`
		Error    string `json:"error,omitempty"`
	} `json:"projects"`
}

type tunnelInfo struct {
	Enabled  bool   `json:"enabled"`
	Running  bool   `json:"running"`
	Port     int    `json:"port"`
	Endpoint string `json:"endpoint"`
	Error    string `json:"error"`

	SSH struct {
		Enabled     bool   `json:"enabled"`
		Port        int    `json:"port"`
		Host        string `json:"host"`
		Fingerprint string `json:"fingerprint"`
		Error       string `json:"error"`
	} `json:"ssh"`
}

// sshBlock is what makes `ssh <user>@<server>.<host>` work on a computer.
func (t tunnelInfo) sshBlock() string {
	return fmt.Sprintf("Host *.%s\n  ProxyJump %s", t.SSH.Host, net.JoinHostPort(t.SSH.Host, strconv.Itoa(t.SSH.Port)))
}

type serversResp struct {
	Tunnel  tunnelInfo   `json:"tunnel"`
	Servers []serverItem `json:"servers"`
}

func fetchServers(cmd *cobra.Command, f *appFlags) (serversResp, error) {
	var resp serversResp
	err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, "/api/v1/servers", nil, &resp)
	return resp, err
}

// ---------- on the main server ----------

func newServersCmd(f *appFlags) *cobra.Command {
	srv := &cobra.Command{
		Use:     "servers",
		Aliases: []string{"server"},
		Short:   "Connect other servers, so their apps can be projects here",
		Long: `Apps on other machines become projects of this server. Those machines dial
out to this one, so they need no public address, no open port and no Caddy: a
box at home works. Visitors, certificates and sign-in all stay here.

This needs the tunnel once: sudo aegis modules install tunnel`,
		Example: `  sudo aegis servers add home            # prints a command to run on that machine
  sudo aegis projects add nas --domains nas.example.com --server home --upstream 127.0.0.1:5000 --auth sso --groups family`,
		RunE: func(cmd *cobra.Command, _ []string) error { return listServers(cmd, f) },
	}
	srv.AddCommand(&cobra.Command{
		Use:   "list",
		Short: "Show every server, whether it is connected, and its projects",
		RunE:  func(cmd *cobra.Command, _ []string) error { return listServers(cmd, f) },
	})

	give := func(cmd *cobra.Command, path string, body any) error {
		var resp struct {
			Name    string    `json:"name"`
			Token   string    `json:"token"`
			Command string    `json:"command"`
			Expires time.Time `json:"expires"`
		}
		if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodPost, path, body, &resp); err != nil {
			return err
		}
		if f.asJSON {
			return printJSON(resp)
		}
		fmt.Printf("Run this on %s (works once, until %s):\n\n%s\n\n", resp.Name, fmtTime(resp.Expires), resp.Command)
		fmt.Printf("Then see: sudo aegis servers\n")
		return nil
	}
	srv.AddCommand(&cobra.Command{
		Use:   "add <server>",
		Short: "Add a server and print the command that connects it",
		RunE: func(cmd *cobra.Command, args []string) error {
			return give(cmd, "/api/v1/servers", map[string]any{"name": args[0]})
		},
	}, &cobra.Command{
		Use:   "token <server>",
		Short: "Print a new command for a server that did not connect in time, or was set up anew",
		RunE: func(cmd *cobra.Command, args []string) error {
			return give(cmd, "/api/v1/servers/"+url.PathEscape(args[0])+"/token", nil)
		},
	})
	var yes bool
	rm := &cobra.Command{
		Use:     "remove <server>",
		Aliases: []string{"delete", "rm"},
		Short:   "Disconnect a server that no project runs on",
		RunE: func(cmd *cobra.Command, args []string) error {
			if err := confirm(yes, "Remove the server "+args[0]+"? It is disconnected for good."); err != nil {
				return err
			}
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodDelete, "/api/v1/servers/"+url.PathEscape(args[0]), nil, nil); err != nil {
				return err
			}
			if f.asJSON {
				return printDone("server.remove", args[0], nil)
			}
			fmt.Printf("Removed the server %s. On that machine, run: sudo aegis agent leave\n", args[0])
			return nil
		},
	}
	addYesFlag(rm, &yes)
	srv.AddCommand(rm, &cobra.Command{
		Use:   "ssh [server] [off|on|address]",
		Short: "Show how to reach servers with SSH, or say where the SSH server of one is",
		Long: `Servers are reached through a jump host on this one, at one port for all of
them. It only passes connections on: users, keys and passwords are up to the
SSH server of each server, and nobody here can read a session.`,
		Example: `  sudo aegis servers ssh                       # what to put into ~/.ssh/config
  sudo aegis servers ssh home                  # the command for one server
  sudo aegis servers ssh home 127.0.0.1:2200   # its SSH server has another port
  sudo aegis servers ssh home off`,
		Args: cobra.MaximumNArgs(2),
		RunE: func(cmd *cobra.Command, args []string) error { return serverSSH(cmd, f, args) },
	})
	return srv
}

func serverSSH(cmd *cobra.Command, f *appFlags, args []string) error {
	resp, err := fetchServers(cmd, f)
	if err != nil {
		return err
	}
	if len(args) == 2 {
		target := args[1]
		switch target {
		case "on":
			target = tunnel.DefaultSSHTarget
		case "off":
			target = ""
		}
		if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodPatch, "/api/v1/servers/"+url.PathEscape(args[0]), map[string]any{"ssh": target}, &resp); err != nil {
			return err
		}
	}
	t := resp.Tunnel
	if f.asJSON {
		return printJSON(t.SSH)
	}
	if !t.SSH.Enabled {
		fmt.Println("SSH to other servers is off. Turn it on: sudo aegis modules install tunnel --ssh")
		return nil
	}
	if t.SSH.Error != "" {
		fmt.Fprintf(os.Stderr, "Warning: the jump host cannot run: %s\n", t.SSH.Error)
	}
	if len(args) == 0 {
		fmt.Printf("Put this into ~/.ssh/config on your own computer, once:\n\n%s\n\n", t.sshBlock())
		fmt.Printf("Then: ssh <user>@<server>.%s\n\n", t.SSH.Host)
		fmt.Printf("The first visit asks about the key of %s. It is\n%s\n", t.SSH.Host, t.SSH.Fingerprint)
		return nil
	}
	for _, v := range resp.Servers {
		if v.Name != args[0] {
			continue
		}
		if v.SSH == "" {
			fmt.Printf("%s cannot be reached with SSH. Change that: sudo aegis servers ssh %s on\n", v.Name, v.Name)
			return nil
		}
		jump := net.JoinHostPort(t.SSH.Host, strconv.Itoa(t.SSH.Port))
		fmt.Printf("ssh -J %s <user>@%s.%s\n", jump, v.Name, t.SSH.Host)
		fmt.Printf("  leads to %s on %s. Shorter: sudo aegis servers ssh\n", v.SSH, v.Name)
		return nil
	}
	return fmt.Errorf("there is no server %s", args[0])
}

func listServers(cmd *cobra.Command, f *appFlags) error {
	resp, err := fetchServers(cmd, f)
	if err != nil {
		return err
	}
	if f.asJSON {
		return printJSON(resp)
	}
	if !resp.Tunnel.Enabled {
		fmt.Println("Other servers connect through the tunnel, which is not installed: sudo aegis modules install tunnel")
		return nil
	}
	if resp.Tunnel.Error != "" {
		fmt.Fprintf(os.Stderr, "Warning: %s\n", resp.Tunnel.Error)
	}
	if len(resp.Servers) == 0 {
		fmt.Println("No other servers. Add one: sudo aegis servers add <name>")
		return nil
	}
	tw := tabwriter.NewWriter(os.Stdout, 0, 2, 2, ' ', 0)
	fmt.Fprintln(tw, "SERVER\tSTATE\tVERSION\tLAST SEEN\tPROJECTS")
	for _, v := range resp.Servers {
		seen, names := "never", []string{}
		if v.LastSeen != nil {
			seen = fmtTime(*v.LastSeen)
		}
		for _, p := range v.Projects {
			names = append(names, p.Name)
		}
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\n", v.Name, v.State, orDash(v.Version), seen, listOr(names, "-"))
	}
	if err := tw.Flush(); err != nil {
		return err
	}
	for _, v := range resp.Servers {
		switch v.State {
		case "waiting":
			fmt.Printf("\n%s has not connected yet. Lost its command? sudo aegis servers token %s\n", v.Name, v.Name)
		case "expired":
			fmt.Printf("\n%s did not connect in time. Get a new command: sudo aegis servers token %s\n", v.Name, v.Name)
		}
		for _, p := range v.Projects {
			if p.Error != "" {
				fmt.Printf("\n%s on %s: %s\n", p.Name, v.Name, p.Error)
			}
		}
	}
	return nil
}

// ---------- the tunnel's own program ----------

func newTunnelCmd() *cobra.Command {
	var dir string
	tun := &cobra.Command{Use: "tunnel", Hidden: true, Short: "The tunnel's own program (started by aegis-tunnel.service)"}
	run := &cobra.Command{
		Use:         "run",
		Short:       "Run the tunnel that other servers connect to",
		Annotations: map[string]string{annoNoDaemon: "1", annoNoJSON: "1"},
		RunE: func(cmd *cobra.Command, _ []string) error {
			if err := os.MkdirAll(dir, 0o750); err != nil {
				return err
			}
			var allowed []uint32
			if u, err := user.Lookup("aegis"); err == nil {
				if uid, err := strconv.ParseUint(u.Uid, 10, 32); err == nil {
					allowed = append(allowed, uint32(uid))
				}
			}
			ctx, stop := signal.NotifyContext(cmd.Context(), syscall.SIGINT, syscall.SIGTERM)
			defer stop()
			return tunnel.NewHub(dir).Serve(ctx, allowed...)
		},
	}
	run.Flags().StringVar(&dir, "dir", envOr("AEGIS_TUNNEL_DIR", daemon.DefaultTunnelDir), "Directory for its sockets")
	tun.AddCommand(run)
	return tun
}

const tunnelUnit = `# Written by aegis modules install tunnel. Put your own lines in a drop-in:
# sudo systemctl edit aegis-tunnel.service
[Unit]
Description=Aegis tunnel to other servers
After=network-online.target
Wants=network-online.target

[Service]
User=aegis-tunnel
Group=caddy
RuntimeDirectory=aegis-tunnel
RuntimeDirectoryMode=0750
ExecStart=/usr/local/bin/aegis tunnel run
Restart=always
RestartSec=2s
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=true
UMask=0077
PrivateTmp=true
PrivateDevices=true
ProtectHome=true
ProtectSystem=strict
ProtectKernelTunables=true
ProtectControlGroups=true
# The group is for the sockets that Caddy opens here. It must not lead to Caddy
# itself: whoever breaks into this service could change who gets in where.
# /run is empty but for its own folder, whichever service starts first.
TemporaryFileSystem=/run:ro
BindPaths=/run/aegis-tunnel
InaccessiblePaths=-/etc/caddy -/var/lib/caddy -/var/log/aegis
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK
MemoryDenyWriteExecute=true

[Install]
WantedBy=multi-user.target
`

// ---------- the module ----------

func newInstallTunnelCmd(f *appFlags) *cobra.Command {
	var port, sshPort int
	var endpoint, sshHost string
	var withSSH bool
	cmd := &cobra.Command{
		Use:   modTunnel,
		Short: "Install the tunnel that connects other servers",
		Long: `Installs the tunnel: a service of its own that waits for other servers on one
UDP port, which has to be open in this server's firewall. Run again to change
the port or the address; servers that are connected already dial the former one,
so give them a new token then.

With it comes a jump host for SSH to those servers, on one TCP port for all of
them. It is on from the first installation unless --ssh=false says otherwise;
see: sudo aegis servers ssh`,
		Example: `  sudo aegis modules install tunnel
  sudo aegis modules install tunnel --port 443 --endpoint vpn.example.com
  sudo aegis modules install tunnel --ssh-port 2222 --ssh-host hub.example.com
  sudo aegis modules install tunnel --ssh=false`,
		RunE: func(cmd *cobra.Command, _ []string) error {
			c := NewClient(f.socket)
			var now tunnelInfo
			if err := c.DoJSON(cmd.Context(), http.MethodGet, "/api/v1/tunnel", nil, &now); err != nil {
				return err
			}
			// Somebody may run the program another way.
			ctl := tunnel.NewControl(envOr("AEGIS_TUNNEL_DIR", daemon.DefaultTunnelDir))
			unit, _ := os.ReadFile("/etc/systemd/system/aegis-tunnel.service")
			outdated := len(unit) > 0 && string(unit) != tunnelUnit
			if _, err := ctl.State(cmd.Context()); err != nil || outdated {
				progress("Starting the tunnel...")
				if err := startUnit("aegis-tunnel", tunnelUnit, "aegis-tunnel", "caddy"); err != nil {
					return err
				}
			}
			body := map[string]any{}
			if port != 0 {
				body["port"] = port
			}
			if endpoint != "" {
				body["endpoint"] = endpoint
			}
			jump := map[string]any{}
			if sshPort != 0 {
				jump["port"] = sshPort
			}
			if sshHost != "" {
				jump["host"] = sshHost
			}
			if cmd.Flags().Changed("ssh") {
				jump["enabled"] = withSSH
			} else if !now.Enabled || len(jump) > 0 {
				jump["enabled"] = true
			}
			if len(jump) > 0 {
				body["ssh"] = jump
			}
			if err := c.DoJSON(cmd.Context(), http.MethodPut, "/api/v1/tunnel", body, &now); err != nil {
				return err
			}
			for end := time.Now().Add(15 * time.Second); !now.Running; time.Sleep(200 * time.Millisecond) {
				if time.Now().After(end) {
					return fmt.Errorf("the tunnel is set up, but does not run: %s; see: sudo journalctl -u aegis-tunnel -n 30", orDash(now.Error))
				}
				if err := c.DoJSON(cmd.Context(), http.MethodGet, "/api/v1/tunnel", nil, &now); err != nil {
					return err
				}
			}
			progress("The tunnel is running.")
			if f.asJSON {
				return printJSON(now)
			}
			fmt.Printf("Tunnel at %s\n", now.Endpoint)
			fmt.Printf("  Open UDP port %d in this server's firewall, and at your hosting provider if it has one.\n", now.Port)
			fmt.Println("  Then connect a server: sudo aegis servers add <name>")
			switch {
			case !now.SSH.Enabled:
				fmt.Println("SSH to those servers is off. Turn it on: sudo aegis modules install tunnel --ssh")
			case now.SSH.Error != "":
				fmt.Printf("SSH to those servers does not work yet: %s\n  Take another port: sudo aegis modules install tunnel --ssh-port <port>\n", now.SSH.Error)
			default:
				fmt.Printf("SSH to those servers through %s\n", net.JoinHostPort(now.SSH.Host, strconv.Itoa(now.SSH.Port)))
				fmt.Printf("  Open TCP port %d in the firewall too. How to use it: sudo aegis servers ssh\n", now.SSH.Port)
			}
			return nil
		},
	}
	cmd.Flags().IntVar(&port, "port", 0, fmt.Sprintf("UDP port that servers connect to (default %d)", tunnel.DefaultPort))
	cmd.Flags().BoolVar(&withSSH, "ssh", false, "SSH to those servers through this one (on when the tunnel is new)")
	cmd.Flags().IntVar(&sshPort, "ssh-port", 0, fmt.Sprintf("TCP port for SSH (default %d)", tunnel.DefaultSSHPort))
	cmd.Flags().StringVar(&sshHost, "ssh-host", "", "Name for SSH; servers are names below it (default: hub.<your domain>)")
	cmd.Flags().StringVar(&endpoint, "endpoint", "", "Address or name that servers dial (default: this server's public address)")
	return cmd
}

func removeTunnel(cmd *cobra.Command, f *appFlags) error {
	if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodDelete, "/api/v1/tunnel", nil, nil); err != nil {
		return err
	}
	stopUnit("aegis-tunnel")
	return nil
}

func tunnelStatus(cmd *cobra.Command, f *appFlags) (moduleStatus, error) {
	m := moduleStatus{ID: modTunnel, Name: "Tunnel", Description: "Connect other servers, so their apps can be projects here", State: stateNotInstalled}
	var t tunnelInfo
	if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, "/api/v1/tunnel", nil, &t); err != nil {
		return m, err
	}
	if t.Enabled {
		m.State, m.Port, m.Version = stateRunning, t.Port, f.version
		if !t.Running {
			m.State, m.Detail = stateStopped, t.Error
		}
	}
	return m, nil
}

// ---------- systemd ----------

func hasSystemd() bool {
	_, err := os.Stat("/run/systemd/system")
	return err == nil && os.Geteuid() == 0
}

func systemctl(args ...string) error {
	out, err := exec.Command("systemctl", args...).CombinedOutput()
	if err != nil {
		return fmt.Errorf("systemctl %s: %s", strings.Join(args, " "), strings.TrimSpace(string(out)))
	}
	return nil
}

// startUnit makes the user and the unit, and (re)starts it.
func startUnit(name, unit, account, group string) error {
	if !hasSystemd() {
		return fmt.Errorf("this needs root and systemd, to run %s.service", name)
	}
	if _, err := user.Lookup(account); err != nil {
		args := []string{"--system", "--no-create-home", "--home-dir", "/nonexistent", "--shell", "/usr/sbin/nologin"}
		if group != account {
			args = append(args, "--gid", group)
		} else {
			args = append(args, "--user-group")
		}
		if out, err := exec.Command("useradd", append(args, account)...).CombinedOutput(); err != nil {
			return fmt.Errorf("make the user %s: %s", account, strings.TrimSpace(string(out)))
		}
	}
	if err := os.WriteFile(filepath.Join("/etc/systemd/system", name+".service"), []byte(unit), 0o644); err != nil {
		return err
	}
	if err := systemctl("daemon-reload"); err != nil {
		return err
	}
	if err := systemctl("enable", name+".service"); err != nil {
		return err
	}
	return systemctl("restart", name+".service")
}

func stopUnit(name string) {
	if hasSystemd() {
		_ = systemctl("disable", "--now", name+".service")
		_ = os.Remove(filepath.Join("/etc/systemd/system", name+".service"))
		_ = systemctl("daemon-reload")
	}
}

// ---------- on the other server ----------

const (
	agentAccount = "aegis-agent"
	agentFile    = "/var/lib/aegis-agent/agent.json"
	agentUnit    = `# Written by aegis agent join. Put your own lines in a drop-in:
# sudo systemctl edit aegis-agent.service
[Unit]
Description=Aegis agent (connects this machine to its main server)
After=network-online.target
Wants=network-online.target

[Service]
User=aegis-agent
ExecStart=/usr/local/bin/aegis agent run
Restart=always
RestartSec=2s
CapabilityBoundingSet=
NoNewPrivileges=true
UMask=0077
PrivateTmp=true
PrivateDevices=true
ProtectHome=true
ProtectSystem=strict
ReadWritePaths=/var/lib/aegis-agent
ProtectKernelTunables=true
ProtectControlGroups=true
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK
MemoryDenyWriteExecute=true

[Install]
WantedBy=multi-user.target
`
)

func newAgentCmd(f *appFlags) *cobra.Command {
	var file string
	agent := &cobra.Command{
		Use:   "agent",
		Short: "On another machine: connect it to its main server",
		Long: `These commands run on a machine whose apps are projects of an Aegis on another
server. 'sudo aegis servers add <name>' there prints the command for here.

The agent opens addresses of this machine only, and only when the main server
asks. To let it reach others in this network, allow them here.`,
	}
	agent.PersistentFlags().StringVar(&file, "file", envOr("AEGIS_AGENT_FILE", agentFile), "The agent's settings and key")

	load := func() (*tunnel.AgentState, error) {
		st, err := tunnel.LoadAgent(file)
		switch {
		case errors.Is(err, os.ErrNotExist):
			return nil, errors.New("this machine is not connected to a main server; there, run: sudo aegis servers add <name>")
		case errors.Is(err, os.ErrPermission):
			return nil, errors.New("run with sudo")
		}
		return st, err
	}
	save := func(st *tunnel.AgentState) error {
		if err := os.MkdirAll(filepath.Dir(file), 0o700); err != nil {
			return err
		}
		if err := st.Save(file); err != nil {
			return err
		}
		return giveTo(agentAccount, filepath.Dir(file), file)
	}
	none := map[string]string{annoNoDaemon: "1", annoNoJSON: "1"}

	var allow []string
	join := &cobra.Command{
		Use:         "join <token>",
		Short:       "Connect this machine with a token from its main server",
		Annotations: none,
		RunE: func(cmd *cobra.Command, args []string) error {
			tok, err := tunnel.ParseToken(args[0])
			if err != nil {
				return err
			}
			if time.Now().After(tok.Expires) {
				return fmt.Errorf("this token has expired; on the main server, run: sudo aegis servers token %s", tok.Name)
			}
			key, _, err := tunnel.NewKey()
			if err != nil {
				return err
			}
			st := &tunnel.AgentState{Token: tok, PrivateKey: key, Allow: tunnel.DefaultAllow}
			if old, err := tunnel.LoadAgent(file); err == nil {
				st.Allow = old.Allow
			}
			for _, rule := range allow {
				if _, _, err := tunnel.ParseAllow(rule); err != nil {
					return err
				}
				st.Allow = append(st.Allow, rule)
			}
			// Saved first under another name: a token that does not work must not
			// cost this machine a connection it has.
			progress("Connecting to %s...", tok.Endpoint)
			a := &tunnel.Agent{Path: file + ".new", Version: f.version}
			if err := os.MkdirAll(filepath.Dir(file), 0o700); err != nil {
				return err
			}
			defer os.Remove(a.Path)
			ctx, cancel := context.WithTimeout(cmd.Context(), 50*time.Second)
			defer cancel()
			if err := st.Save(a.Path); err != nil {
				return err
			}
			if err := a.Join(ctx, st); err != nil {
				return err
			}
			if !hasSystemd() {
				if err := save(st); err != nil {
					return err
				}
				fmt.Printf("This machine is %s now. Keep this running: aegis agent run\n", tok.Name)
				return nil
			}
			if err := save(st); err != nil {
				return err
			}
			if err := startUnit("aegis-agent", agentUnit, agentAccount, agentAccount); err != nil {
				return err
			}
			if err := save(st); err != nil { // its user exists now
				return err
			}
			if err := systemctl("restart", "aegis-agent.service"); err != nil {
				return err
			}
			fmt.Printf("This machine is %s now, and stays connected (aegis-agent.service).\n", tok.Name)
			fmt.Printf("On the main server: sudo aegis projects add <name> --server %s --upstream 127.0.0.1:<port> ...\n", tok.Name)
			return nil
		},
	}
	join.Flags().StringSliceVar(&allow, "allow", nil, "Also let the main server reach this address or network from here (e.g. 192.168.1.5:8080)")

	run := &cobra.Command{
		Use:         "run",
		Short:       "Stay connected (started by aegis-agent.service)",
		Annotations: none,
		RunE: func(cmd *cobra.Command, _ []string) error {
			if _, err := load(); err != nil {
				return err
			}
			ctx, stop := signal.NotifyContext(cmd.Context(), syscall.SIGINT, syscall.SIGTERM)
			defer stop()
			return (&tunnel.Agent{Path: file, Version: f.version}).Run(ctx)
		},
	}

	status := &cobra.Command{
		Use:         "status",
		Short:       "Show what this machine is connected to, and what it lets through",
		Annotations: none,
		RunE: func(cmd *cobra.Command, _ []string) error {
			st, err := load()
			if err != nil {
				return err
			}
			fmt.Printf("This machine is %s\n", st.Name)
			fmt.Printf("  Main server: %s\n", st.Endpoint)
			if hasSystemd() {
				fmt.Printf("  Service:     %s\n", unitState("aegis-agent.service"))
			}
			fmt.Printf("  Lets it open: %s\n", strings.Join(st.Allow, ", "))
			return nil
		},
	}

	change := func(use, short string, edit func(rules []string, rule string) ([]string, error)) *cobra.Command {
		return &cobra.Command{Use: use, Short: short, Annotations: none, RunE: func(cmd *cobra.Command, args []string) error {
			st, err := load()
			if err != nil {
				return err
			}
			if _, _, err := tunnel.ParseAllow(args[0]); err != nil {
				return err
			}
			if st.Allow, err = edit(st.Allow, strings.TrimSpace(args[0])); err != nil {
				return err
			}
			if err := save(st); err != nil {
				return err
			}
			fmt.Printf("The main server may open: %s\n", listOr(st.Allow, "nothing"))
			return nil
		}}
	}
	allowCmd := change("allow <address>", "Let the main server reach an address or network from here", func(rules []string, rule string) ([]string, error) {
		for _, r := range rules {
			if r == rule {
				return rules, nil
			}
		}
		return append(rules, rule), nil
	})
	denyCmd := change("deny <address>", "Take back what allow gave", func(rules []string, rule string) ([]string, error) {
		var out []string
		for _, r := range rules {
			if r != rule {
				out = append(out, r)
			}
		}
		if len(out) == len(rules) {
			return nil, fmt.Errorf("%s is not in the list: %s", rule, strings.Join(rules, ", "))
		}
		return out, nil
	})

	var yes bool
	leave := &cobra.Command{
		Use:         "leave",
		Short:       "Disconnect this machine and delete its key",
		Annotations: none,
		RunE: func(cmd *cobra.Command, _ []string) error {
			st, err := load()
			if err != nil {
				return err
			}
			if err := confirm(yes, "Disconnect "+st.Name+" from its main server? Its projects there stop working."); err != nil {
				return err
			}
			stopUnit("aegis-agent")
			if err := os.Remove(file); err != nil {
				return err
			}
			fmt.Printf("Disconnected. On the main server, run: sudo aegis servers remove %s\n", st.Name)
			return nil
		},
	}
	addYesFlag(leave, &yes)
	agent.AddCommand(join, run, status, allowCmd, denyCmd, leave)
	return agent
}

func unitState(unit string) string {
	out, _ := exec.Command("systemctl", "is-active", unit).Output()
	return strings.TrimSpace(string(out))
}

// giveTo hands files to a service's user, if there is one yet.
func giveTo(account string, paths ...string) error {
	u, err := user.Lookup(account)
	if err != nil || os.Geteuid() != 0 {
		return nil
	}
	uid, _ := strconv.Atoi(u.Uid)
	gid, _ := strconv.Atoi(u.Gid)
	for _, p := range paths {
		// Not Chown: the folder is the service's, which could put a link there.
		if err := os.Lchown(p, uid, gid); err != nil {
			return err
		}
	}
	return nil
}
