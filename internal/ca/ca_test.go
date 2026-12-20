package ca

import (
	"crypto/x509"
	"testing"
	"time"

	pkcs12 "software.sslmate.com/src/go-pkcs12"
)

func TestGenerateAndIssueClientCert(t *testing.T) {
	now := time.Now().UTC()
	root, err := GenerateCA("example.com", 3650, now)
	if err != nil {
		t.Fatalf("GenerateCA: %v", err)
	}
	caCert, err := ParseCertPEM(root.CertPEM)
	if err != nil {
		t.Fatalf("ParseCertPEM(CA): %v", err)
	}
	if !caCert.IsCA || caCert.Subject.CommonName != "Aegis Root CA (example.com)" {
		t.Fatalf("unexpected CA cert: IsCA=%v CN=%q", caCert.IsCA, caCert.Subject.CommonName)
	}

	issued, err := IssueClientCert(root.CertPEM, root.KeyPEM, "example.com", "alice", 90, nil, now)
	if err != nil {
		t.Fatalf("IssueClientCert: %v", err)
	}
	if len(issued.P12Password) != 23 { // 20 chars + 3 hyphens
		t.Fatalf("expected 23-char grouped passphrase, got %q", issued.P12Password)
	}
	if len(issued.Fingerprint) != 64 {
		t.Fatalf("expected 64-hex SHA-256 fingerprint, got %q", issued.Fingerprint)
	}

	// Verify PKCS#12 decodes cleanly and chains to Root CA.
	_, leaf, chain, err := pkcs12.DecodeChain(issued.P12Bytes, issued.P12Password)
	if err != nil {
		t.Fatalf("pkcs12.DecodeChain: %v", err)
	}
	if leaf.Subject.CommonName != "alice" || leaf.IsCA {
		t.Fatalf("unexpected leaf cert: CN=%q IsCA=%v", leaf.Subject.CommonName, leaf.IsCA)
	}
	if len(chain) != 1 {
		t.Fatalf("expected 1 CA cert in p12 chain, got %d", len(chain))
	}

	roots := x509.NewCertPool()
	roots.AddCert(caCert)
	if _, err := leaf.Verify(x509.VerifyOptions{
		Roots:       roots,
		KeyUsages:   []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth},
		CurrentTime: now,
	}); err != nil {
		t.Fatalf("leaf.Verify failed: %v", err)
	}

	// Verify passwordless PKCS#12 option.
	empty := ""
	pwless, err := IssueClientCert(root.CertPEM, root.KeyPEM, "example.com", "bob", 30, &empty, now)
	if err != nil {
		t.Fatalf("IssueClientCert(passwordless): %v", err)
	}
	if pwless.P12Password != "" {
		t.Fatalf("expected empty password, got %q", pwless.P12Password)
	}
	if _, _, _, err := pkcs12.DecodeChain(pwless.P12Bytes, ""); err != nil {
		t.Fatalf("decode passwordless p12: %v", err)
	}
}
