// Package certs gets certificates from Let's Encrypt for domains at
// Cloudflare, proving with DNS records who has the domain, and keeps them as
// files that Caddy reads. Stock Caddy can prove it only through its own ports.
package certs

import (
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/crypto/acme"

	"github.com/noblephox/aegis/internal/ca"
)

// A variable, so that a build for trying things out can have another one:
// go build -ldflags "-X github.com/noblephox/aegis/internal/certs.directory=https://127.0.0.1:14000/dir".
var directory = "https://acme-v02.api.letsencrypt.org/directory"

// accountKey reads the key of this server's account at Let's Encrypt, or
// makes one. An account is nothing but that key.
func accountKey(dir string) (crypto.Signer, error) {
	path := filepath.Join(dir, "account.key")
	raw, err := os.ReadFile(path)
	if err == nil {
		if block, _ := pem.Decode(raw); block != nil {
			if key, err := x509.ParseECPrivateKey(block.Bytes); err == nil {
				return key, nil
			}
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	key, keyPEM, err := newKey()
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	return key, ca.WriteFileAtomic(path, keyPEM, 0o600)
}

func newKey() (*ecdsa.PrivateKey, []byte, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, nil, err
	}
	der, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		return nil, nil, err
	}
	return key, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: der}), nil
}

// Issue asks for one certificate for all names. publish has to make the TXT
// records (name to values) and return when the world sees them; the caller
// removes them, whatever comes of it.
func (f *Files) Issue(ctx context.Context, names []string, publish func(ctx context.Context, txt map[string][]string) error) (certPEM, keyPEM []byte, err error) {
	defer func() { err = explain(err) }()
	account, err := accountKey(f.private())
	if err != nil {
		return nil, nil, err
	}
	client := &acme.Client{Key: account, DirectoryURL: directory, UserAgent: "aegis",
		RetryBackoff: func(n int, _ *http.Request, res *http.Response) time.Duration {
			if n > 4 || res.StatusCode == http.StatusTooManyRequests { // it says how long to wait: hours, maybe
				return 0
			}
			return time.Duration(n) * time.Second
		}}
	if _, err := client.Register(ctx, &acme.Account{}, acme.AcceptTOS); err != nil && !errors.Is(err, acme.ErrAccountAlreadyExists) {
		return nil, nil, err
	}
	order, err := client.AuthorizeOrder(ctx, acme.DomainIDs(names...))
	if err != nil {
		return nil, nil, err
	}
	txt := map[string][]string{}
	var ask []*acme.Challenge
	var open []string
	for _, uri := range order.AuthzURLs {
		authz, err := client.GetAuthorization(ctx, uri)
		if err != nil {
			return nil, nil, err
		}
		if authz.Status == acme.StatusValid { // proved not long ago
			continue
		}
		var proof *acme.Challenge
		for _, c := range authz.Challenges {
			if c.Type == "dns-01" {
				proof = c
			}
		}
		if proof == nil {
			return nil, nil, fmt.Errorf("Let's Encrypt offers no proof by DNS for %s", authz.Identifier.Value)
		}
		value, err := client.DNS01ChallengeRecord(proof.Token)
		if err != nil {
			return nil, nil, err
		}
		name := "_acme-challenge." + strings.TrimPrefix(authz.Identifier.Value, "*.")
		txt[name] = append(txt[name], value)
		ask, open = append(ask, proof), append(open, uri)
	}
	if len(txt) > 0 {
		if err := publish(ctx, txt); err != nil {
			return nil, nil, err
		}
	}
	for _, c := range ask {
		if _, err := client.Accept(ctx, c); err != nil {
			return nil, nil, err
		}
	}
	for _, uri := range open {
		if _, err := client.WaitAuthorization(ctx, uri); err != nil {
			return nil, nil, err
		}
	}
	if order, err = client.WaitOrder(ctx, order.URI); err != nil {
		return nil, nil, err
	}
	key, keyPEM, err := newKey()
	if err != nil {
		return nil, nil, err
	}
	csr, err := x509.CreateCertificateRequest(rand.Reader, &x509.CertificateRequest{DNSNames: names}, key)
	if err != nil {
		return nil, nil, err
	}
	chain, _, err := client.CreateCertFromOrder(ctx, order, csr, true)
	if err != nil {
		return nil, nil, err
	}
	for _, der := range chain {
		certPEM = append(certPEM, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})...)
	}
	return certPEM, keyPEM, nil
}

// Failure is why Let's Encrypt gave no certificate, in words for people.
type Failure struct {
	msg  string
	err  error
	Wait time.Duration // Let's Encrypt wants to be left alone for so long
}

func (e *Failure) Error() string { return e.msg }
func (e *Failure) Unwrap() error { return e.err }

func explain(err error) error {
	if err == nil {
		return nil
	}
	out := &Failure{msg: err.Error(), err: err}
	var refused *acme.Error
	var authz *acme.AuthorizationError
	var unreachable *url.Error
	switch {
	case errors.Is(err, context.DeadlineExceeded):
		out.msg = "Let's Encrypt took too long"
	case errors.As(err, &authz):
		why := ""
		for _, e := range authz.Errors {
			if errors.As(e, &refused) {
				why = ": " + refused.Detail
			}
		}
		out.msg = "Let's Encrypt could not check " + authz.Identifier + why
	case errors.As(err, &refused):
		out.Wait, _ = acme.RateLimit(refused)
		out.msg = "Let's Encrypt refused: " + refused.Detail
		for _, sub := range refused.Subproblems {
			out.msg += "; " + sub.Detail
		}
	case errors.As(err, &unreachable):
		out.msg = "Let's Encrypt cannot be reached: " + unreachable.Err.Error()
	}
	return out
}
