package ca

import (
	"crypto/x509"
	"os"
	"path/filepath"
	"syscall"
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

func TestWriteFileAtomicOnlyReplacesRegularFiles(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "a")
	for _, text := range []string{"one", "two"} {
		if err := WriteFileAtomic(file, []byte(text), 0o600); err != nil {
			t.Fatalf("WriteFileAtomic: %v", err)
		}
	}
	pipe := filepath.Join(dir, "pipe")
	if err := syscall.Mkfifo(pipe, 0o600); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(dir, "link")
	if err := os.Symlink(pipe, link); err != nil {
		t.Fatal(err)
	}
	for _, target := range []string{pipe, link} {
		if err := WriteFileAtomic(target, []byte("x"), 0o600); err == nil {
			t.Fatalf("%s was replaced", target)
		}
	}
	if fi, err := os.Lstat(pipe); err != nil || fi.Mode()&os.ModeNamedPipe == 0 {
		t.Fatalf("pipe is gone: %v %v", fi, err)
	}
}

func TestCertificateFields(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Second)
	root, err := GenerateCA("example.com", 100, now)
	if err != nil {
		t.Fatal(err)
	}
	ca, _ := ParseCertPEM(root.CertPEM)
	if ca.KeyUsage != x509.KeyUsageCertSign|x509.KeyUsageCRLSign || !ca.MaxPathLenZero || ca.MaxPathLen != 0 || ca.SerialNumber.BitLen() < 64 {
		t.Errorf("CA: usage %v, path %d, serial %v", ca.KeyUsage, ca.MaxPathLen, ca.SerialNumber)
	}
	leaf := func(days int, at time.Time) (*x509.Certificate, error) {
		got, err := IssueClientCert(root.CertPEM, root.KeyPEM, "example.com", "alice", days, nil, at)
		if err != nil {
			return nil, err
		}
		return ParseCertPEM(got.CertPEM)
	}
	a, err := leaf(0, now)
	if err != nil {
		t.Fatal(err)
	}
	if a.KeyUsage != x509.KeyUsageDigitalSignature || len(a.ExtKeyUsage) != 1 || a.ExtKeyUsage[0] != x509.ExtKeyUsageClientAuth || a.IsCA {
		t.Errorf("client: usage %v %v, CA %v", a.KeyUsage, a.ExtKeyUsage, a.IsCA)
	}
	if days := a.NotAfter.Sub(now).Hours() / 24; days < 89 || days > 91 {
		t.Errorf("%v days by default", days)
	}
	b, _ := leaf(30, now)
	if a.SerialNumber.Cmp(b.SerialNumber) == 0 || a.SerialNumber.BitLen() < 64 {
		t.Errorf("serials %v and %v", a.SerialNumber, b.SerialNumber)
	}
	if long, err := leaf(3000, now); err != nil || long.NotAfter.After(ca.NotAfter) {
		t.Errorf("longer than its CA: %+v %v", long, err)
	}
	if _, err := leaf(1, ca.NotAfter.Add(time.Hour)); err == nil {
		t.Error("an expired CA still signs")
	}
}
