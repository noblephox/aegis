package cli

import (
	"errors"
	"fmt"
	"net/http"
	"os"
	"strings"

	"github.com/spf13/cobra"

	"github.com/noblephox/aegis/internal/store"
)

// The three ways to give a user a credential, shared by the per-credential
// commands (`aegis users mtls issue alice`) and the shortcut
// (`aegis users alice --auth mtls`).

type mtlsOpts struct {
	outPath, format string
	days            int
	passwordless    bool
}

func runMTLS(cmd *cobra.Command, f *appFlags, username string, rotate bool, o mtlsOpts) error {
	outPath, format, days, passwordless := o.outPath, o.format, o.days, o.passwordless
	endpoint := "mtls"
	if rotate {
		endpoint = "mtls/rotate"
	}
	if outPath == "" && canPrompt(f) {
		var err error
		if outPath, err = promptText("Save the certificate bundle to", "The private key is shown only once.", "./"+username, true); err != nil {
			return err
		}
	}
	if outPath == "" && !f.asJSON {
		return fmt.Errorf("-o is required: the private key is shown only once (e.g. -o ./%s, or --json to print the bundle)", username)
	}
	var out *certOutput
	if outPath != "" {
		var err error
		if out, err = prepareCertOutput(outPath, format); err != nil {
			return err
		}
	}
	var resp struct {
		Serial      string `json:"serial"`
		Fingerprint string `json:"fingerprint"`
		NotAfter    string `json:"not_after"`
		CertPEM     string `json:"cert_pem"`
		KeyPEM      string `json:"key_pem,omitempty"`
		CAPEM       string `json:"ca_pem"`
		P12Base64   string `json:"p12_base64,omitempty"`
		P12Password string `json:"p12_password,omitempty"`
	}
	if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodPost, userPath(username, endpoint), map[string]any{
		"days": days, "passwordless": passwordless,
	}, &resp); err != nil {
		return err
	}
	var written []string
	if out != nil {
		var err error
		if written, err = out.write(username, resp.CertPEM, resp.KeyPEM, resp.CAPEM, resp.P12Base64); err != nil {
			return fmt.Errorf("certificate issued but saving it failed (%w); run 'aegis users mtls rotate %s -o <dir>' to get a new one", err, username)
		}
	}
	writesP12 := out == nil || out.format != "pem"
	if f.asJSON {
		if out != nil {
			// The key is on disk now; don't also print it.
			resp.KeyPEM, resp.P12Base64 = "", ""
			if !writesP12 {
				resp.P12Password = ""
			}
			return printJSON(map[string]any{"certificate": resp, "files": written})
		}
		return printJSON(resp)
	}
	verb := "Issued"
	if rotate {
		verb = "Rotated"
	}
	fmt.Printf("%s a client certificate for %s\n", verb, username)
	fmt.Printf("  Serial:        %s\n", resp.Serial)
	fmt.Printf("  Fingerprint:   %s\n", resp.Fingerprint)
	fmt.Printf("  Expires:       %s\n", fmtDateString(resp.NotAfter))
	if writesP12 {
		if resp.P12Password != "" {
			fmt.Printf("  .p12 password: %s\n", resp.P12Password)
		} else {
			fmt.Printf("  .p12 password: none\n")
		}
	}
	fmt.Println("  Files:")
	for _, w := range written {
		fmt.Printf("    %s\n", w)
	}
	return nil
}

type tokenOpts struct {
	custom      string // the token itself (seen in the process list), or - for stdin
	customFile  string
	expiresDays int
}

func addCustomTokenFlags(cmd *cobra.Command, o *tokenOpts, prefix string) {
	cmd.Flags().StringVar(&o.customFile, "custom-file", "", prefix+"Use the token in this file instead of a generated one (24+ characters; - for stdin)")
	cmd.Flags().StringVar(&o.custom, "custom", "", prefix+"The same with - for stdin (asks in a terminal); a token written here is seen in the process list")
}

// value returns the token to use ("" for a generated one).
func (o tokenOpts) value(username string) (string, error) {
	switch {
	case o.customFile != "" && o.custom != "":
		return "", errors.New("pass --custom or --custom-file, not both")
	case o.customFile != "":
		return readSecret(secretPrompt{}, o.customFile)
	case o.custom == "-":
		return readSecret(secretPrompt{label: "API token for " + username + " (24 characters or more)", noun: "tokens"}, "")
	}
	return o.custom, nil
}

func runToken(cmd *cobra.Command, f *appFlags, username string, rotate bool, o tokenOpts) error {
	custom, err := o.value(username)
	if err != nil {
		return err
	}
	endpoint := "token"
	if rotate {
		endpoint = "token/rotate"
	}
	var resp struct {
		Token     string  `json:"token"`
		Prefix    string  `json:"prefix"`
		ExpiresAt *string `json:"expires_at"`
	}
	body := map[string]any{"custom_token": custom}
	if cmd.Flags().Changed("expires-days") { // else a new one never expires, and a replaced one lasts as long as before
		body["expires_days"] = o.expiresDays
	}
	if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodPost, userPath(username, endpoint), body, &resp); err != nil {
		return err
	}
	if o.custom != "" && o.custom != "-" {
		fmt.Fprintln(os.Stderr, "Warning: a token given on the command line stays in the shell history and any user of this server can read it in the process list. Use --custom - or --custom-file, and replace this one.")
	}
	if f.asJSON {
		return printJSON(resp)
	}
	verb := "Issued"
	if rotate {
		verb = "Rotated"
	}
	exp := "never"
	if resp.ExpiresAt != nil {
		exp = fmtDateString(*resp.ExpiresAt)
	}
	fmt.Printf("%s an API token for %s. It is shown only once:\n", verb, username)
	fmt.Printf("  Token:   %s\n", resp.Token)
	fmt.Printf("  Expires: %s\n", exp)
	return nil
}

func runSetPassword(cmd *cobra.Command, f *appFlags, username, passFile string) error {
	c := NewClient(f.socket)
	// Check the user exists before asking for the password twice.
	if err := c.DoJSON(cmd.Context(), http.MethodGet, userPath(username), nil, nil); err != nil {
		return err
	}
	pass, err := readSecret(secretPrompt{
		label:   "New SSO password for " + username + " (8 characters or more)",
		noun:    "passwords",
		confirm: true,
	}, passFile)
	if err != nil {
		return err
	}
	var resp map[string]any
	if err := c.DoJSON(cmd.Context(), http.MethodPut, userPath(username, "sso"), map[string]string{
		"password": pass,
	}, &resp); err != nil {
		return err
	}
	if f.asJSON {
		return printJSON(resp)
	}
	fmt.Printf("Set the SSO password for %s and signed out their previous sessions\n", username)
	return nil
}

const replaceQuestion = "Replace it? The old one stops working at once."

// setUpCredential gives a user one credential (`aegis users alice --auth X`).
// When they already have one of that kind it asks before replacing it, since
// the old one stops working at once.
func setUpCredential(cmd *cobra.Command, f *appFlags, username, kind string, yes bool, mo mtlsOpts, to tokenOpts, passFile string) error {
	var resp struct {
		User store.User `json:"user"`
	}
	if err := NewClient(f.socket).DoJSON(cmd.Context(), http.MethodGet, userPath(username), nil, &resp); err != nil {
		return err
	}
	u := resp.User
	replace := func(has bool, what string) (bool, error) {
		if !has {
			return false, nil
		}
		if err := confirm(yes, fmt.Sprintf("%s already has %s. %s", username, what, replaceQuestion)); err != nil {
			return false, err
		}
		return true, nil
	}
	switch strings.ToLower(strings.TrimSpace(kind)) {
	case "sso":
		if _, err := replace(u.SSO != nil, "an SSO password"); err != nil {
			return err
		}
		return runSetPassword(cmd, f, username, passFile)
	case "token":
		rotate, err := replace(u.Token != nil, "an API token")
		if err != nil {
			return err
		}
		return runToken(cmd, f, username, rotate, to)
	case "mtls":
		rotate, err := replace(u.MTLS != nil, "a client certificate")
		if err != nil {
			return err
		}
		if mo.format == "" {
			mo.format = "all"
		}
		return runMTLS(cmd, f, username, rotate, mo)
	}
	return fmt.Errorf("unknown --auth %q (valid: sso, token, mtls)", kind)
}
