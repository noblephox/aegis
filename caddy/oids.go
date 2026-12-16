package aegis

import (
	"crypto/x509"
	"encoding/asn1"
	"errors"
	"fmt"
	"math/big"
	"strings"
	"unicode/utf8"
)

// Fixed Aegis X.509 v3 extension OIDs (must stay synchronized with cli/src/pki.rs
// and docs/STORAGE_AND_CRYPTO.md §4.5).
var (
	OIDAegisGroups = asn1.ObjectIdentifier{1, 3, 6, 1, 4, 1, 157479520, 1}
	OIDAegisScope  = asn1.ObjectIdentifier{1, 3, 6, 1, 4, 1, 157479520, 2}
	oidCommonName  = asn1.ObjectIdentifier{2, 5, 4, 3}
)

// CertClaims holds the verified Aegis identity extracted from a client certificate.
type CertClaims struct {
	Username  string
	Scope     string
	Groups    []string
	SerialHex string
}

// ExtractClaims strictly parses `aegisScope`, `aegisGroups`, `Subject.CommonName`,
// and `SerialNumber` from an X.509 client certificate. It rejects missing extensions,
// duplicate OIDs, duplicate group claims, malformed ASN.1 encodings, trailing bytes,
// non-positive serials, and invalid usernames.
func ExtractClaims(cert *x509.Certificate) (*CertClaims, error) {
	if cert == nil {
		return nil, errors.New("nil certificate")
	}

	if cert.SerialNumber == nil || cert.SerialNumber.Sign() <= 0 {
		return nil, errors.New("certificate has missing or non-positive serial number")
	}

	cnCount := 0
	for _, atv := range cert.Subject.Names {
		if atv.Type.Equal(oidCommonName) {
			cnCount++
		}
	}
	if cnCount != 1 {
		return nil, fmt.Errorf("certificate must have exactly one Subject CommonName, found %d", cnCount)
	}

	username := cert.Subject.CommonName
	if err := ValidateUsername(username); err != nil {
		return nil, fmt.Errorf("invalid certificate Subject CommonName: %w", err)
	}

	var (
		hasScope   bool
		scopeVal   string
		hasGroups  bool
		groupsList []string
		seenOIDs   = make(map[string]struct{}, len(cert.Extensions))
	)

	for _, ext := range cert.Extensions {
		oidKey := ext.Id.String()
		if _, dup := seenOIDs[oidKey]; dup {
			return nil, fmt.Errorf("duplicate X.509 extension OID %s", oidKey)
		}
		seenOIDs[oidKey] = struct{}{}

		switch {
		case ext.Id.Equal(OIDAegisScope):
			s, err := decodeStrictUTF8String(ext.Value)
			if err != nil {
				return nil, fmt.Errorf("invalid aegisScope extension: %w", err)
			}
			hasScope = true
			scopeVal = s

		case ext.Id.Equal(OIDAegisGroups):
			gs, err := decodeStrictUTF8Sequence(ext.Value)
			if err != nil {
				return nil, fmt.Errorf("invalid aegisGroups extension: %w", err)
			}
			hasGroups = true
			groupsList = gs
		}
	}

	if !hasScope {
		return nil, errors.New("missing aegisScope X.509 extension")
	}
	if !hasGroups {
		return nil, errors.New("missing aegisGroups X.509 extension")
	}

	return &CertClaims{
		Username:  username,
		Scope:     scopeVal,
		Groups:    groupsList,
		SerialHex: FormatSerialHex(cert.SerialNumber),
	}, nil
}

func decodeStrictUTF8String(der []byte) (string, error) {
	var raw asn1.RawValue
	rest, err := asn1.Unmarshal(der, &raw)
	if err != nil {
		return "", err
	}
	if len(rest) != 0 {
		return "", errors.New("unexpected trailing bytes")
	}
	if raw.Class != asn1.ClassUniversal || raw.Tag != asn1.TagUTF8String || raw.IsCompound {
		return "", fmt.Errorf("expected ASN.1 UTF8String, got class=%d tag=%d", raw.Class, raw.Tag)
	}
	if !utf8.Valid(raw.Bytes) {
		return "", errors.New("invalid UTF-8 bytes in UTF8String")
	}
	return string(raw.Bytes), nil
}

func decodeStrictUTF8Sequence(der []byte) ([]string, error) {
	var seq asn1.RawValue
	rest, err := asn1.Unmarshal(der, &seq)
	if err != nil {
		return nil, err
	}
	if len(rest) != 0 {
		return nil, errors.New("unexpected trailing bytes after sequence")
	}
	if seq.Class != asn1.ClassUniversal || seq.Tag != asn1.TagSequence || !seq.IsCompound {
		return nil, fmt.Errorf("expected ASN.1 SEQUENCE, got class=%d tag=%d", seq.Class, seq.Tag)
	}

	groups := make([]string, 0)
	seen := make(map[string]struct{})
	cur := seq.Bytes
	for len(cur) > 0 {
		var elem asn1.RawValue
		var err error
		cur, err = asn1.Unmarshal(cur, &elem)
		if err != nil {
			return nil, fmt.Errorf("malformed group element: %w", err)
		}
		if elem.Class != asn1.ClassUniversal || elem.Tag != asn1.TagUTF8String || elem.IsCompound {
			return nil, fmt.Errorf("expected UTF8String in aegisGroups, got tag=%d", elem.Tag)
		}
		if !utf8.Valid(elem.Bytes) {
			return nil, errors.New("invalid UTF-8 bytes in aegisGroups element")
		}
		g := string(elem.Bytes)
		if err := ValidateGroupName(g); err != nil {
			return nil, fmt.Errorf("invalid group claim %q: %w", g, err)
		}
		if _, dup := seen[g]; dup {
			return nil, fmt.Errorf("duplicate group claim %q in aegisGroups", g)
		}
		seen[g] = struct{}{}
		groups = append(groups, g)
	}
	return groups, nil
}

// FormatSerialHex formats a positive certificate serial number as lowercase hex
// padded to an even number of digits (32 chars for 128-bit Aegis serials).
func FormatSerialHex(serial *big.Int) string {
	if serial == nil {
		return ""
	}
	h := serial.Text(16)
	if len(h)%2 == 1 {
		h = "0" + h
	}
	return strings.ToLower(h)
}

// CanonicalSerialKey returns a normalized key for CRL serial lookup independent
// of leading-zero hex padding.
func CanonicalSerialKey(serial *big.Int) string {
	if serial == nil {
		return ""
	}
	return strings.ToLower(serial.Text(16))
}

// ValidateScopeName matches Rust CLI rule: `^[a-z0-9][a-z0-9._-]{0,62}$` without `..`.
func ValidateScopeName(scope string) error {
	if len(scope) == 0 || len(scope) > 63 {
		return fmt.Errorf("scope must be 1..63 characters, got %d", len(scope))
	}
	if !isLowerAlnum(scope[0]) {
		return fmt.Errorf("scope %q must start with a lowercase letter or digit", scope)
	}
	if strings.Contains(scope, "..") {
		return fmt.Errorf("scope %q must not contain \"..\"", scope)
	}
	for i := 0; i < len(scope); i++ {
		c := scope[i]
		if !isLowerAlnum(c) && c != '.' && c != '_' && c != '-' {
			return fmt.Errorf("scope %q contains invalid character %q", scope, c)
		}
	}
	return nil
}

// ValidateUsername matches Rust CLI rule: `^[a-zA-Z0-9][a-zA-Z0-9._@-]{0,127}$`.
func ValidateUsername(username string) error {
	if len(username) == 0 || len(username) > 128 {
		return fmt.Errorf("username must be 1..128 characters, got %d", len(username))
	}
	if !isASCIIAlnum(username[0]) {
		return fmt.Errorf("username %q must start with an ASCII letter or digit", username)
	}
	for i := 0; i < len(username); i++ {
		c := username[i]
		if !isASCIIAlnum(c) && c != '.' && c != '_' && c != '@' && c != '-' {
			return fmt.Errorf("username %q contains invalid character %q", username, c)
		}
	}
	return nil
}

// ValidateGroupName matches Rust CLI rule: `^[a-z0-9][a-z0-9._-]{0,63}$`.
func ValidateGroupName(group string) error {
	if len(group) == 0 || len(group) > 64 {
		return fmt.Errorf("group must be 1..64 characters, got %d", len(group))
	}
	if !isLowerAlnum(group[0]) {
		return fmt.Errorf("group %q must start with a lowercase letter or digit", group)
	}
	for i := 0; i < len(group); i++ {
		c := group[i]
		if !isLowerAlnum(c) && c != '.' && c != '_' && c != '-' {
			return fmt.Errorf("group %q contains invalid character %q", group, c)
		}
	}
	return nil
}

// ValidateHeaderPrefix restricts header_prefix to `[A-Za-z0-9-]` with alphanumeric
// start and end. Underscores are rejected to prevent CGI/WSGI/PHP/nginx header
// normalization collisions (e.g. `X_Aegis-User` vs `X-Aegis-User`).
func ValidateHeaderPrefix(prefix string) error {
	if len(prefix) == 0 || len(prefix) > 64 {
		return fmt.Errorf("header_prefix must be 1..64 characters")
	}
	if !isASCIIAlnum(prefix[0]) || !isASCIIAlnum(prefix[len(prefix)-1]) {
		return fmt.Errorf("header_prefix %q must start and end with an ASCII letter or digit", prefix)
	}
	for i := 0; i < len(prefix); i++ {
		c := prefix[i]
		if !isASCIIAlnum(c) && c != '-' {
			return fmt.Errorf("header_prefix %q contains invalid character %q (only A-Z, a-z, 0-9, '-' allowed)", prefix, c)
		}
	}
	return nil
}

func isLowerAlnum(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= '0' && b <= '9')
}

func isASCIIAlnum(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') || (b >= '0' && b <= '9')
}
