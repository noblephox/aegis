package cli

import (
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strings"
	"text/tabwriter"

	"github.com/spf13/cobra"

	"github.com/noblephox/aegis/internal/dns"
	"github.com/noblephox/aegis/internal/store"
)

type domainHost struct {
	Host    string `json:"host"`
	Project string `json:"project"`
	SSH     bool   `json:"ssh,omitempty"`
	State   string `json:"state"`
	Detail  string `json:"detail,omitempty"`
}

type domainInfo struct {
	Name    string       `json:"name"`
	Primary bool         `json:"primary"`
	DNS     string       `json:"dns"`
	Token   *dns.Access  `json:"cloudflare,omitempty"`
	Hosts   []domainHost `json:"hosts"`

	AutoDNS      bool   `json:"auto_dns"`
	Certificates string `json:"certificates"`
	Certificate  *struct {
		State    string `json:"state"`
		Detail   string `json:"detail,omitempty"`
		NotAfter string `json:"not_after,omitempty"`
	} `json:"certificate"`
}

type domainsResp struct {
	Domains    []domainInfo `json:"domains"`
	OtherHosts []domainHost `json:"other_hosts"`
	ServerIPs  []string     `json:"server_ips"`
}

func newDomainsCmd(f *appFlags) *cobra.Command {
	doms := &cobra.Command{
		Use:     "domains",
		Aliases: []string{"domain"},
		Short:   "Manage the domains projects can have addresses under",
		Long: `A server can have any number of domains, and every project its own list of
names under them (aegis projects edit <project> --add-domain <name>).

A name has to lead to this server. There are two ways:
  manual       you make the DNS records; Aegis says which, and checks them
  cloudflare   Aegis makes and removes them, with a Cloudflare API token

Certificates need no setup: Caddy gets one for every name by itself, through
port 80 or 443. For a domain at Cloudflare, Aegis can get them through DNS
instead, which works with both closed to the internet:
  aegis domains edit <domain> --certificates cloudflare`,
		Example: `  sudo aegis domains
  sudo aegis domains show example.org
  sudo aegis domains add example.org
  sudo aegis domains add example.org --cloudflare
  sudo aegis domains edit example.org --certificates cloudflare
  sudo aegis projects edit grafana --add-domain grafana.example.org`,
		RunE: func(cmd *cobra.Command, _ []string) error { return listDomains(cmd, f) },
	}
	doms.AddCommand(&cobra.Command{
		Use:   "list",
		Short: "Show every domain, the names in use, and whether they lead here",
		RunE:  func(cmd *cobra.Command, _ []string) error { return listDomains(cmd, f) },
	})
	doms.AddCommand(&cobra.Command{
		Use:   "show <domain>",
		Short: "Show one domain: its Cloudflare token, the names in use and all DNS records",
		RunE:  func(cmd *cobra.Command, args []string) error { return showDomain(cmd, f, args[0]) },
	})

	var cloudflare, manual bool
	var tokenFile string
	add := &cobra.Command{
		Use:   "add <domain>",
		Short: "Add a domain, or change how its DNS is made",
		Long: `Adds a domain, or changes how the DNS records of one that is there are made.

For --cloudflare, make an API token at dash.cloudflare.com (My Profile, API
Tokens) with the permission Zone / DNS / Edit for this domain only. It is asked
for, or read from --token-file.`,
		Example: `  sudo aegis domains add example.org
  sudo aegis domains add example.org --cloudflare
  sudo aegis domains add example.org --cloudflare --token-file token.txt`,
		RunE: func(cmd *cobra.Command, args []string) error {
			if cloudflare && manual {
				return fmt.Errorf("--cloudflare and --manual exclude each other")
			}
			if tokenFile != "" && !cloudflare {
				return fmt.Errorf("--token-file goes with --cloudflare")
			}
			if !cloudflare && !manual && canPrompt(f) {
				how, err := promptChoice("Who makes the DNS records of "+args[0]+"?", "", []choice{
					{"I do. Aegis says which ones", store.DNSManual},
					{"Aegis, at Cloudflare, with an API token", store.DNSCloudflare},
				})
				if err != nil {
					return err
				}
				cloudflare = how == store.DNSCloudflare
			}
			// Only --manual itself makes Aegis forget the token of a domain that is there.
			body := map[string]any{"dns": store.DNSManual}
			if !manual {
				body["new"] = true
			}
			if cloudflare {
				token, err := readSecret(secretPrompt{label: "Cloudflare API token (Zone / DNS / Edit)", noun: "tokens"}, tokenFile)
				if err != nil {
					return err
				}
				body = map[string]any{"dns": store.DNSCloudflare, "token": token}
			}
			var resp domainsResp
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodPut, "/api/v1/domains/"+url.PathEscape(args[0]), body, &resp); err != nil {
				if body["new"] == true && strings.Contains(err.Error(), "is here already") {
					return fmt.Errorf("%s is here already. To change how its DNS is made, use --cloudflare or --manual", args[0])
				}
				return err
			}
			if f.asJSON {
				return printJSON(resp)
			}
			name := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(args[0]), "."))
			if cloudflare {
				fmt.Printf("%s is ready. Aegis makes the DNS records of its projects at Cloudflare.\n", name)
			} else {
				target := "this server's public address"
				if len(resp.ServerIPs) > 0 {
					target = strings.Join(resp.ServerIPs, " and ")
				}
				fmt.Printf("%s is ready. Point its names to %s, for example with one record for all: *.%s\n", name, target, name)
			}
			fmt.Println("Next: sudo aegis projects edit <project> --add-domain <name>." + name)
			return nil
		},
	}
	add.Flags().BoolVar(&cloudflare, "cloudflare", false, "Aegis makes the DNS records at Cloudflare")
	add.Flags().BoolVar(&manual, "manual", false, "You make the DNS records yourself")
	add.Flags().StringVar(&tokenFile, "token-file", "", "Read the Cloudflare API token from this file (use - for stdin)")

	var yes bool
	rm := &cobra.Command{
		Use:     "remove <domain>",
		Aliases: []string{"delete", "rm"},
		Short:   "Remove a domain that no project uses",
		RunE: func(cmd *cobra.Command, args []string) error {
			if err := confirm(yes, "Remove the domain "+args[0]+"?"); err != nil {
				return err
			}
			var left struct {
				Warning string `json:"warning"`
			}
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodDelete, "/api/v1/domains/"+url.PathEscape(args[0]), nil, &left); err != nil {
				return err
			}
			if f.asJSON {
				var extra map[string]any
				if left.Warning != "" {
					extra = map[string]any{"warning": left.Warning}
				}
				return printDone("domain.remove", args[0], extra)
			}
			fmt.Printf("Removed the domain %s\n", args[0])
			if left.Warning != "" {
				fmt.Println(left.Warning)
			}
			return nil
		},
	}
	addYesFlag(rm, &yes)
	var autoDNS bool
	var certificates string
	edit := &cobra.Command{
		Use:   "edit <domain>",
		Short: "Change the settings of a domain at Cloudflare",
		Example: `  sudo aegis domains edit example.org --auto-dns=false
  sudo aegis domains edit example.org --certificates cloudflare`,
		RunE: func(cmd *cobra.Command, args []string) error {
			body := map[string]any{}
			if cmd.Flags().Changed("auto-dns") {
				body["auto_dns"] = autoDNS
			}
			if cmd.Flags().Changed("certificates") {
				body["certificates"] = certificates
			}
			if len(body) == 0 {
				return fmt.Errorf("nothing to change: pass --auto-dns or --certificates")
			}
			body["new"] = false
			path := "/api/v1/domains/" + url.PathEscape(args[0])
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodPut, path, body, nil); err != nil {
				return err
			}
			return showDomain(cmd, f, args[0])
		},
	}
	edit.Flags().BoolVar(&autoDNS, "auto-dns", true, "Aegis makes the records with a project and removes them with it")
	edit.Flags().StringVar(&certificates, "certificates", "", "How certificates are got: port80 or cloudflare")
	doms.AddCommand(add, edit, rm)
	return doms
}

func fetchDomains(cmd *cobra.Command, f *appFlags, check bool) (domainsResp, error) {
	path := "/api/v1/domains"
	if check {
		path += "?check=1"
	}
	var resp domainsResp
	err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, path, nil, &resp)
	return resp, err
}

// tokenWords say what a Cloudflare token can do.
var tokenWords = map[string]string{
	dns.TokenOK:       "works",
	dns.TokenRefused:  "refused",
	dns.TokenReadOnly: "can only read",
	dns.TokenPending:  "works, but the domain does not use Cloudflare yet",
	dns.TokenUnknown:  "not known, Cloudflare did not answer",
}

func leadsHere(state string) string {
	switch state {
	case dns.OK:
		return "yes"
	case dns.Unknown:
		return "not known"
	case dns.Off:
		return "disabled"
	case dns.New:
		return "in a moment"
	}
	return "no: " + state
}

func projectOf(h domainHost) string {
	if h.SSH {
		return "(SSH to servers)"
	}
	if h.Project == "" {
		return "(SSO portal)"
	}
	return h.Project
}

func showDomain(cmd *cobra.Command, f *appFlags, name string) error {
	var resp struct {
		Domain  domainInfo `json:"domain"`
		Records []struct {
			Type     string `json:"type"`
			Name     string `json:"name"`
			Content  string `json:"content"`
			Priority *int   `json:"priority,omitempty"`
			Proxied  bool   `json:"proxied"`
			TTL      int    `json:"ttl"`
			Comment  string `json:"comment,omitempty"`
			ByAegis  bool   `json:"by_aegis"`
		} `json:"records"`
		RecordsError string   `json:"records_error"`
		ServerIPs    []string `json:"server_ips"`
	}
	if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, "/api/v1/domains/"+url.PathEscape(name)+"?check=1", nil, &resp); err != nil {
		return err
	}
	if f.asJSON {
		return printJSON(resp)
	}
	d := resp.Domain
	fmt.Print(d.Name)
	if d.Primary {
		fmt.Print(" (primary)")
	}
	fmt.Println()
	if d.DNS == store.DNSCloudflare {
		if d.AutoDNS {
			fmt.Println("DNS records: Aegis makes them at Cloudflare")
		} else {
			fmt.Println("DNS records: you make them (automatic records are off)")
		}
		if d.Certificates == store.CertificatesCloudflare {
			fmt.Println("Certificates: through Cloudflare")
		} else {
			fmt.Println("Certificates: through port 80")
		}
		if c := d.Certificate; c != nil {
			until := ""
			if len(c.NotAfter) >= 10 {
				until = ", valid until " + c.NotAfter[:10]
			}
			fmt.Printf("Certificate: %s%s\n", c.State, until)
			if c.Detail != "" {
				fmt.Println(c.Detail)
			}
		}
		if t := d.Token; t != nil {
			fmt.Printf("Token: %s\n", tokenWords[t.State])
			if t.ExpiresOn != nil {
				fmt.Printf("Token expires: %s\n", t.ExpiresOn.Format("2006-01-02"))
			}
			if t.Detail != "" {
				fmt.Println(t.Detail)
			}
		}
	} else {
		fmt.Println("DNS records: you make them")
	}
	if len(resp.ServerIPs) > 0 {
		fmt.Printf("This server: %s\n", strings.Join(resp.ServerIPs, ", "))
	}

	fmt.Println()
	tw := tabwriter.NewWriter(os.Stdout, 0, 2, 2, ' ', 0)
	fmt.Fprintln(tw, "NAME IN USE\tPROJECT\tLEADS HERE")
	for _, h := range d.Hosts {
		fmt.Fprintf(tw, "%s\t%s\t%s\n", h.Host, projectOf(h), leadsHere(h.State))
	}
	if len(d.Hosts) == 0 {
		fmt.Fprintln(tw, "-\t-\t-")
	}
	if err := tw.Flush(); err != nil {
		return err
	}
	for _, h := range d.Hosts {
		if h.Detail != "" {
			fmt.Printf("\n%s: %s\n", h.Host, h.Detail)
		}
	}
	if d.DNS != store.DNSCloudflare || d.Token != nil && !d.Token.Works() {
		return nil
	}
	if resp.RecordsError != "" {
		return fmt.Errorf("the records could not be read: %s", resp.RecordsError)
	}
	fmt.Println()
	fmt.Fprintln(tw, "TYPE\tRECORD\tCONTENT\tPROXIED\tMADE BY")
	for _, r := range resp.Records {
		content, proxied, by := r.Content, "", ""
		if r.Priority != nil {
			content = fmt.Sprintf("%d %s", *r.Priority, content)
		}
		if len(content) > 60 {
			content = content[:57] + "..."
		}
		if r.Proxied {
			proxied = "yes"
		}
		if r.ByAegis {
			by = "Aegis"
		}
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\n", r.Type, r.Name, content, proxied, by)
	}
	return tw.Flush()
}

func listDomains(cmd *cobra.Command, f *appFlags) error {
	resp, err := fetchDomains(cmd, f, true)
	if err != nil {
		return err
	}
	if f.asJSON {
		return printJSON(resp)
	}
	tw := tabwriter.NewWriter(os.Stdout, 0, 2, 2, ' ', 0)
	fmt.Fprintln(tw, "DOMAIN\tDNS\tUSED AS\tPROJECT\tLEADS HERE")
	var problems []domainHost
	row := func(domain, how string, hosts []domainHost) {
		if len(hosts) == 0 {
			fmt.Fprintf(tw, "%s\t%s\t-\t-\t-\n", domain, how)
		}
		for i, h := range hosts {
			if i > 0 {
				domain, how = "", ""
			}
			if h.State != dns.OK {
				problems = append(problems, h)
			}
			fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\n", domain, how, h.Host, projectOf(h), leadsHere(h.State))
		}
	}
	for _, d := range resp.Domains {
		name := d.Name
		if d.Primary {
			name += " (primary)"
		}
		how := d.DNS
		if d.Token != nil && d.Token.State != dns.TokenOK {
			how += ", token " + tokenWords[d.Token.State]
			problems = append(problems, domainHost{Host: d.Name, Detail: d.Token.Detail})
		}
		row(name, how, d.Hosts)
	}
	if len(resp.OtherHosts) > 0 {
		row("other", "manual", resp.OtherHosts)
	}
	if err := tw.Flush(); err != nil {
		return err
	}
	if len(resp.ServerIPs) > 0 {
		fmt.Printf("\nThis server: %s\n", strings.Join(resp.ServerIPs, ", "))
	}
	for _, h := range problems {
		if h.Detail != "" {
			fmt.Printf("\n%s: %s\n", h.Host, h.Detail)
		}
	}
	return nil
}
