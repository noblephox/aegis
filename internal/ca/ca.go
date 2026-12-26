package ca

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"fmt"
	"math/big"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	pkcs12 "software.sslmate.com/src/go-pkcs12"
)

const (
	DefaultCADays     = 3650
	DefaultClientDays = 90
	MinCertDays       = 1
	MaxCertDays       = 36500

	// Unambiguous base32-like alphabet (32 chars => 5 bits/char; 20 chars = 100 bits).
	passAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
)

// GeneratedCA holds a freshly created ECDSA P-256 Root CA certificate and key.
type GeneratedCA struct {
	CertPEM     []byte
	KeyPEM      []byte
	Serial      string
	Fingerprint string
	NotBefore   time.Time
	NotAfter    time.Time
}

// IssuedClientCert holds a freshly issued ECDSA P-256 client certificate bundle.
// The private key and PKCS#12 bytes are never persisted by Aegis.
type IssuedClientCert struct {
	CertPEM     []byte
	KeyPEM      []byte
	P12Bytes    []byte
	P12Password string
	Serial      string
	Fingerprint string
	NotBefore   time.Time
	NotAfter    time.Time
}

// GenerateCA creates a new self-signed ECDSA P-256 Root CA for a single Aegis server domain.
func GenerateCA(domain string, days int, now time.Time) (*GeneratedCA, error) {
	if days == 0 {
		days = DefaultCADays
	}
	if days < MinCertDays || days > MaxCertDays {
		return nil, fmt.Errorf("ca validity days must be %d..%d", MinCertDays, MaxCertDays)
	}
	if now.IsZero() {
		now = time.Now().UTC()
	} else {
		now = now.UTC()
	}

	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, fmt.Errorf("generate CA key: %w", err)
	}

	serial, err := randomSerial()
	if err != nil {
		return nil, err
	}

	notBefore := now.Add(-5 * time.Minute)
	notAfter := now.Add(time.Duration(days) * 24 * time.Hour)

	cn := "Aegis Root CA"
	org := "aegis"
	if domain != "" {
		cn = fmt.Sprintf("Aegis Root CA (%s)", domain)
		org = fmt.Sprintf("aegis:%s", domain)
	}

	tmpl := &x509.Certificate{
		SerialNumber: serial,
		Subject: pkix.Name{
			CommonName:   cn,
			Organization: []string{org},
		},
		NotBefore:             notBefore,
		NotAfter:              notAfter,
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageCRLSign,
		BasicConstraintsValid: true,
		IsCA:                  true,
		MaxPathLen:            0,
		MaxPathLenZero:        true,
	}

	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &priv.PublicKey, priv)
	if err != nil {
		return nil, fmt.Errorf("create CA certificate: %w", err)
	}
	parsed, err := x509.ParseCertificate(der)
	if err != nil {
		return nil, fmt.Errorf("parse generated CA certificate: %w", err)
	}

	keyDER, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		return nil, fmt.Errorf("marshal CA key: %w", err)
	}

	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyDER})

	return &GeneratedCA{
		CertPEM:     certPEM,
		KeyPEM:      keyPEM,
		Serial:      formatSerial(serial),
		Fingerprint: fingerprintDER(der),
		NotBefore:   parsed.NotBefore.UTC(),
		NotAfter:    parsed.NotAfter.UTC(),
	}, nil
}

// IssueClientCert mints an ECDSA P-256 client certificate for username signed by the active Root CA.
// Groups are intentionally NOT embedded in the certificate; Aegis evaluates groups live from SQLite.
// If p12Password is nil, a high-entropy 100-bit passphrase is generated.
// If p12Password points to "", a passwordless PKCS#12 is produced.
func IssueClientCert(caCertPEM, caKeyPEM []byte, domain, username string, days int, p12Password *string, now time.Time) (*IssuedClientCert, error) {
	if days == 0 {
		days = DefaultClientDays
	}
	if days < MinCertDays || days > MaxCertDays {
		return nil, fmt.Errorf("certificate validity days must be %d..%d", MinCertDays, MaxCertDays)
	}
	if username == "" {
		return nil, errors.New("username must not be empty")
	}
	if now.IsZero() {
		now = time.Now().UTC()
	} else {
		now = now.UTC()
	}

	caCert, err := ParseCertPEM(caCertPEM)
	if err != nil {
		return nil, fmt.Errorf("parse CA cert: %w", err)
	}
	caKey, err := ParsePrivateKeyPEM(caKeyPEM)
	if err != nil {
		return nil, fmt.Errorf("parse CA key: %w", err)
	}

	if now.Before(caCert.NotBefore) || now.After(caCert.NotAfter) {
		return nil, fmt.Errorf("active Root CA is outside its validity window (%s .. %s)", caCert.NotBefore.Format(time.RFC3339), caCert.NotAfter.Format(time.RFC3339))
	}

	leafKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, fmt.Errorf("generate client key: %w", err)
	}

	serial, err := randomSerial()
	if err != nil {
		return nil, err
	}

	notBefore := now.Add(-5 * time.Minute)
	if notBefore.Before(caCert.NotBefore) {
		notBefore = caCert.NotBefore
	}
	notAfter := now.Add(time.Duration(days) * 24 * time.Hour)
	if notAfter.After(caCert.NotAfter) {
		notAfter = caCert.NotAfter
	}
	if !notAfter.After(now) {
		return nil, errors.New("active Root CA expires too soon to issue client certificates")
	}

	org := "aegis"
	if domain != "" {
		org = fmt.Sprintf("aegis:%s", domain)
	}

	tmpl := &x509.Certificate{
		SerialNumber: serial,
		Subject: pkix.Name{
			CommonName:   username,
			Organization: []string{org},
		},
		NotBefore:             notBefore,
		NotAfter:              notAfter,
		KeyUsage:              x509.KeyUsageDigitalSignature,
		ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth},
		BasicConstraintsValid: true,
		IsCA:                  false,
	}

	der, err := x509.CreateCertificate(rand.Reader, tmpl, caCert, &leafKey.PublicKey, caKey)
	if err != nil {
		return nil, fmt.Errorf("sign client certificate: %w", err)
	}
	parsed, err := x509.ParseCertificate(der)
	if err != nil {
		return nil, fmt.Errorf("parse signed client certificate: %w", err)
	}

	leafKeyDER, err := x509.MarshalPKCS8PrivateKey(leafKey)
	if err != nil {
		return nil, fmt.Errorf("marshal client key: %w", err)
	}

	var pass string
	if p12Password == nil {
		pass, err = GenerateP12Password()
		if err != nil {
			return nil, err
		}
	} else {
		pass = *p12Password
	}

	var p12Bytes []byte
	if pass == "" {
		p12Bytes, err = pkcs12.Passwordless.Encode(leafKey, parsed, []*x509.Certificate{caCert}, "")
	} else {
		p12Bytes, err = pkcs12.Modern2023.Encode(leafKey, parsed, []*x509.Certificate{caCert}, pass)
	}
	if err != nil {
		return nil, fmt.Errorf("encode PKCS#12: %w", err)
	}

	return &IssuedClientCert{
		CertPEM:     pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}),
		KeyPEM:      pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: leafKeyDER}),
		P12Bytes:    p12Bytes,
		P12Password: pass,
		Serial:      formatSerial(serial),
		Fingerprint: fingerprintDER(der),
		NotBefore:   parsed.NotBefore.UTC(),
		NotAfter:    parsed.NotAfter.UTC(),
	}, nil
}

// GenerateP12Password produces a 20-char grouped unambiguous alphanumeric passphrase (100 bits of entropy).
func GenerateP12Password() (string, error) {
	buf := make([]byte, 20)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("generate PKCS#12 passphrase: %w", err)
	}
	var b strings.Builder
	b.Grow(23)
	for i, v := range buf {
		if i > 0 && i%5 == 0 {
			b.WriteByte('-')
		}
		b.WriteByte(passAlphabet[int(v)%len(passAlphabet)])
	}
	return b.String(), nil
}

// ParseCertPEM decodes the first CERTIFICATE PEM block into an *x509.Certificate.
func ParseCertPEM(certPEM []byte) (*x509.Certificate, error) {
	block, _ := pem.Decode(certPEM)
	if block == nil || block.Type != "CERTIFICATE" {
		return nil, errors.New("invalid certificate PEM")
	}
	return x509.ParseCertificate(block.Bytes)
}

// ParsePrivateKeyPEM decodes a PKCS#8 or SEC1 EC private key PEM block.
func ParsePrivateKeyPEM(keyPEM []byte) (*ecdsa.PrivateKey, error) {
	block, _ := pem.Decode(keyPEM)
	if block == nil {
		return nil, errors.New("invalid private key PEM")
	}
	switch block.Type {
	case "PRIVATE KEY":
		k, err := x509.ParsePKCS8PrivateKey(block.Bytes)
		if err != nil {
			return nil, err
		}
		ec, ok := k.(*ecdsa.PrivateKey)
		if !ok {
			return nil, fmt.Errorf("expected ECDSA private key, got %T", k)
		}
		return ec, nil
	case "EC PRIVATE KEY":
		return x509.ParseECPrivateKey(block.Bytes)
	default:
		return nil, fmt.Errorf("unsupported private key PEM type %q", block.Type)
	}
}

// WriteFileAtomic atomically writes data to path via a randomly named sibling file created with O_EXCL.
// It replaces only regular files: root writing to /dev/null would otherwise swap the device for a file.
func WriteFileAtomic(path string, data []byte, mode os.FileMode) error {
	if fi, err := os.Stat(path); err == nil && !fi.Mode().IsRegular() {
		return fmt.Errorf("%s exists and is not a regular file", path)
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return err
	}
	var suffix [8]byte
	if _, err := rand.Read(suffix[:]); err != nil {
		return err
	}
	tmpPath := filepath.Join(dir, fmt.Sprintf(".%s.tmp.%s", filepath.Base(path), hex.EncodeToString(suffix[:])))
	f, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode)
	if err != nil {
		return err
	}
	cleanup := func() {
		_ = f.Close()
		_ = os.Remove(tmpPath)
	}
	// Preserve existing target file's group ownership (or the parent directory's
	// group for group-readable files like ca.pem / *.caddy) so atomic renames do
	// not clobber e.g. `aegis:caddy` back to `aegis:aegis`.
	if mode&0o070 != 0 {
		var wantGID int = -1
		if fi, statErr := os.Stat(path); statErr == nil {
			if st, ok := fi.Sys().(*syscall.Stat_t); ok {
				wantGID = int(st.Gid)
			}
		} else if dfi, dErr := os.Stat(dir); dErr == nil {
			if st, ok := dfi.Sys().(*syscall.Stat_t); ok {
				wantGID = int(st.Gid)
			}
		}
		if wantGID >= 0 && wantGID != os.Getegid() {
			_ = f.Chown(-1, wantGID)
		}
	}
	if err := f.Chmod(mode); err != nil {
		cleanup()
		return err
	}
	if _, err := f.Write(data); err != nil {
		cleanup()
		return err
	}
	if err := f.Sync(); err != nil {
		cleanup()
		return err
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	if err := os.Rename(tmpPath, path); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	return nil
}

func randomSerial() (*big.Int, error) {
	// 127-bit positive random serial (MSB cleared to stay positive per RFC 5280).
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return nil, fmt.Errorf("generate serial: %w", err)
	}
	b[0] &= 0x7f
	if b[0] == 0 {
		b[0] = 0x01
	}
	return new(big.Int).SetBytes(b), nil
}

func formatSerial(n *big.Int) string {
	return strings.ToLower(fmt.Sprintf("%032x", n))
}

func fingerprintDER(der []byte) string {
	sum := sha256.Sum256(der)
	return hex.EncodeToString(sum[:])
}
