package auth

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"unicode/utf8"

	"golang.org/x/crypto/argon2"
)

const (
	argonMemoryKiB uint32 = 64 * 1024 // 64 MiB
	argonTime      uint32 = 3
	argonThreads   uint8  = 1
	argonKeyLen    uint32 = 32
	argonSaltLen          = 16

	MinPasswordLen    = 8
	MaxPasswordLen    = 256
	MinCustomTokenLen = 24
	MaxCustomTokenLen = 256
)

// DummyHash is used on unknown usernames during login to prevent timing enumeration.
var DummyHash string

func init() {
	// Precomputed Argon2id dummy hash (m=65536,t=3,p=1) for constant-work unknown-user rejection.
	DummyHash = "$argon2id$v=19$m=65536,t=3,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
}

// HashPassword hashes a plaintext password with Argon2id (64 MiB, t=3, p=1) in PHC format.
func HashPassword(password string) (string, error) {
	if n := utf8.RuneCountInString(password); n < MinPasswordLen || n > MaxPasswordLen {
		return "", fmt.Errorf("password must have %d to %d characters", MinPasswordLen, MaxPasswordLen)
	}
	salt := make([]byte, argonSaltLen)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	hash := argon2.IDKey([]byte(password), salt, argonTime, argonMemoryKiB, argonThreads, argonKeyLen)
	return fmt.Sprintf("$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s",
		argon2.Version,
		argonMemoryKiB, argonTime, argonThreads,
		base64.RawStdEncoding.EncodeToString(salt),
		base64.RawStdEncoding.EncodeToString(hash),
	), nil
}

// VerifyPassword compares a plaintext password against a PHC Argon2id hash in constant time.
func VerifyPassword(password, encoded string) bool {
	parts := strings.Split(encoded, "$")
	if len(parts) != 6 || parts[1] != "argon2id" {
		return false
	}
	var version int
	if _, err := fmt.Sscanf(parts[2], "v=%d", &version); err != nil || version != argon2.Version {
		return false
	}
	var memory, iterations uint32
	var threads uint8
	for _, kv := range strings.Split(parts[3], ",") {
		pair := strings.SplitN(kv, "=", 2)
		if len(pair) != 2 {
			return false
		}
		v, err := strconv.ParseUint(pair[1], 10, 32)
		if err != nil {
			return false
		}
		switch pair[0] {
		case "m":
			memory = uint32(v)
		case "t":
			iterations = uint32(v)
		case "p":
			if v == 0 || v > 16 {
				return false
			}
			threads = uint8(v)
		default:
			return false
		}
	}
	if memory < 1024 || memory > 256*1024 || iterations < 1 || iterations > 16 || threads == 0 {
		return false
	}
	salt, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil || len(salt) < 8 {
		return false
	}
	expected, err := base64.RawStdEncoding.DecodeString(parts[5])
	if err != nil || len(expected) < 16 || len(expected) > 64 {
		return false
	}
	computed := argon2.IDKey([]byte(password), salt, iterations, memory, threads, uint32(len(expected)))
	return subtle.ConstantTimeCompare(computed, expected) == 1
}

// GenerateToken creates a high-entropy token: aeg_<8-hex>_<32-url-safe-chars> (>=192 bits).
func GenerateToken() (plaintext string, prefix string, hashHex string, err error) {
	prefixBytes := make([]byte, 4)
	if _, err = rand.Read(prefixBytes); err != nil {
		return "", "", "", err
	}
	secretBytes := make([]byte, 24)
	if _, err = rand.Read(secretBytes); err != nil {
		return "", "", "", err
	}
	prefixHex := hex.EncodeToString(prefixBytes)
	secretStr := base64.RawURLEncoding.EncodeToString(secretBytes)
	plaintext = "aeg_" + prefixHex + "_" + secretStr
	prefix = "aeg_" + prefixHex
	hashHex = HashToken(plaintext)
	return plaintext, prefix, hashHex, nil
}

// GenerateSessionToken creates a 256-bit opaque session cookie value and its SHA-256 hash.
func GenerateSessionToken() (plaintext string, hashHex string, err error) {
	b := make([]byte, 32)
	if _, err = rand.Read(b); err != nil {
		return "", "", err
	}
	plaintext = base64.RawURLEncoding.EncodeToString(b)
	return plaintext, HashToken(plaintext), nil
}

// GenerateRandomHex creates n random bytes encoded as lowercase hex.
func GenerateRandomHex(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

// ValidateCustomToken validates a user-pasted custom token and returns its display prefix and SHA-256 hash.
func ValidateCustomToken(raw string) (plaintext string, prefix string, hashHex string, err error) {
	tok := strings.TrimSpace(raw)
	if len(tok) < MinCustomTokenLen || len(tok) > MaxCustomTokenLen {
		return "", "", "", fmt.Errorf("custom token must have %d to %d characters", MinCustomTokenLen, MaxCustomTokenLen)
	}
	for _, r := range tok {
		if r <= 0x20 || r >= 0x7f {
			return "", "", "", errors.New("custom token must contain only printable ASCII characters without spaces")
		}
	}
	prefixLen := 8
	if strings.HasPrefix(tok, "aeg_") && len(tok) >= 12 {
		prefixLen = 12
	}
	return tok, tok[:prefixLen], HashToken(tok), nil
}

// HashToken returns the lowercase hex SHA-256 digest of a token or session ID.
func HashToken(plaintext string) string {
	sum := sha256.Sum256([]byte(plaintext))
	return hex.EncodeToString(sum[:])
}

// ConstantTimeEqual compares two non-empty strings in constant time via SHA-256 digests.
func ConstantTimeEqual(a, b string) bool {
	if a == "" || b == "" {
		return false
	}
	ha := sha256.Sum256([]byte(a))
	hb := sha256.Sum256([]byte(b))
	return subtle.ConstantTimeCompare(ha[:], hb[:]) == 1
}
