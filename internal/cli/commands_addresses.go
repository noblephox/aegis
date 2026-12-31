package cli

import (
	"fmt"
	"net/http"
	"os"
	"strings"
	"text/tabwriter"

	"github.com/noblephox/aegis/internal/dns"
	"github.com/noblephox/aegis/internal/store"
	"github.com/spf13/cobra"
)

type addressInfo struct {
	Mode    string    `json:"mode"`
	Address string    `json:"address"`
	Found   string    `json:"found"`
	Check   dns.State `json:"check"`
}

type addressesResp struct {
	IPv4 addressInfo `json:"ipv4"`
	IPv6 addressInfo `json:"ipv6"`
}

func newAddressesCmd(f *appFlags) *cobra.Command {
	cmd := &cobra.Command{
		Use:     "addresses",
		Aliases: []string{"address", "ips"},
		Short:   "Show or set the public IPv4 and IPv6 address of this server",
		Long: `The addresses that names have to lead to. Aegis finds them by itself, or takes
the ones you set. With both in use, it writes an A and an AAAA record for each
name at Cloudflare.

  sudo aegis addresses
  sudo aegis addresses set ipv4 203.0.113.10
  sudo aegis addresses set ipv6 auto
  sudo aegis addresses set ipv6 off`,
		RunE: func(cmd *cobra.Command, _ []string) error {
			var resp addressesResp
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, "/api/v1/addresses?check=1", nil, &resp); err != nil {
				return err
			}
			return printAddresses(f, resp)
		},
	}
	cmd.AddCommand(&cobra.Command{
		Use:       "set <ipv4|ipv6> <address|auto|off>",
		Short:     "Set an address, have Aegis find it (auto), or do not use it (off)",
		ValidArgs: []string{"ipv4", "ipv6"},
		RunE: func(cmd *cobra.Command, args []string) error {
			kind, to := strings.ToLower(args[0]), strings.ToLower(args[1])
			if kind != "ipv4" && kind != "ipv6" {
				return fmt.Errorf("say which one: ipv4 or ipv6")
			}
			next := store.AddressSetting{Mode: to}
			if to != store.AddressAuto && to != store.AddressOff {
				next = store.AddressSetting{Mode: store.AddressSet, Address: to}
			}
			var resp addressesResp
			if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodPut, "/api/v1/addresses", map[string]any{kind: next}, &resp); err != nil {
				return err
			}
			return printAddresses(f, resp)
		},
	})
	return cmd
}

func printAddresses(f *appFlags, resp addressesResp) error {
	if f.asJSON {
		return printJSON(resp)
	}
	words := map[string]string{dns.Here: "yes", dns.Other: "no, elsewhere", dns.Unconfirmed: "can't confirm"}
	tw := tabwriter.NewWriter(os.Stdout, 0, 2, 2, ' ', 0)
	fmt.Fprintln(tw, "\tADDRESS\tHOW\tLEADS HERE")
	for _, a := range []struct {
		name string
		addressInfo
	}{{"IPv4", resp.IPv4}, {"IPv6", resp.IPv6}} {
		address, how, leads := a.Found, "automatic", words[a.Check.State]
		switch a.Mode {
		case store.AddressSet:
			address, how = a.Address, "set"
		case store.AddressOff:
			address, how, leads = "", "off", "-"
		}
		if address == "" {
			leads = "-"
		}
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\n", a.name, orDash(address), how, leads)
	}
	if err := tw.Flush(); err != nil {
		return err
	}
	for name, a := range map[string]addressInfo{"IPv4": resp.IPv4, "IPv6": resp.IPv6} {
		if a.Mode != store.AddressOff && a.Check.State != dns.Here && a.Check.Detail != "" {
			fmt.Printf("\n%s: %s\n", name, a.Check.Detail)
		}
	}
	return nil
}
