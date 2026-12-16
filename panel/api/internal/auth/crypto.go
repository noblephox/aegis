package auth

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"strconv"
	"strings"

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

// HashPassword hashes a plaintext password with Argon2id (64 MiB, t=3, p=1) in PHC format.
func HashPassword(password string) (string, error) {
	if len(password) < MinPasswordLen || len(password) > MaxPasswordLen {
		return "", fmt.Errorf("password must be %d..%d characters", MinPasswordLen, MaxPasswordLen)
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

// ValidateCustomToken validates a user-pasted custom token and returns its display prefix and SHA-256 hash.
func ValidateCustomToken(raw string) (plaintext string, prefix string, hashHex string, err error) {
	tok := strings.TrimSpace(raw)
	if len(tok) < MinCustomTokenLen || len(tok) > MaxCustomTokenLen {
		return "", "", "", fmt.Errorf("custom token must be %d..%d characters", MinCustomTokenLen, MaxCustomTokenLen)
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

// HashToken returns the lowercase hex SHA-256 digest of a token.
func HashToken(plaintext string) string {
	sum := sha256.Sum256([]byte(plaintext))
	return hex.EncodeToString(sum[:])
}

// ConstantTimeEqual compares two strings in constant time (using SHA-256 digests so lengths never leak).
func ConstantTimeEqual(a, b string) bool {
	if a == "" || b == "" {
		return false
	}
	ha := sha256.Sum256([]byte(a))
	hb := sha256.Sum256([]byte(b))
	return subtle.ConstantTimeCompare(ha[:], hb[:]) == 1
}

func vaultKeyBytes(vaultKeyHex string) []byte {
	key, err := hex.DecodeString(vaultKeyHex)
	if err == nil && len(key) == 32 {
		return key
	}
	sum := sha256.Sum256([]byte(vaultKeyHex))
	return sum[:]
}

// SealSecret encrypts a stored credential using AES-256-GCM with a random 12-byte nonce
// and domain-separated AAD so the panel can display/copy stored credentials on demand
// while keeping SQLite secrets encrypted at rest.
func SealSecret(vaultKeyHex, aad, plaintext string) (string, error) {
	block, err := aes.NewCipher(vaultKeyBytes(vaultKeyHex))
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	ct := gcm.Seal(nonce, nonce, []byte(plaintext), []byte(aad))
	return "v1:" + base64.RawURLEncoding.EncodeToString(ct), nil
}

// OpenSecret decrypts a value produced by SealSecret.
func OpenSecret(vaultKeyHex, aad, encoded string) (string, error) {
	if encoded == "" {
		return "", nil
	}
	if !strings.HasPrefix(encoded, "v1:") {
		return "", errors.New("unsupported sealed secret format")
	}
	raw, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(encoded, "v1:"))
	if err != nil {
		return "", err
	}
	block, err := aes.NewCipher(vaultKeyBytes(vaultKeyHex))
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	ns := gcm.NonceSize()
	if len(raw) < ns+gcm.Overhead() {
		return "", errors.New("truncated sealed secret")
	}
	pt, err := gcm.Open(nil, raw[:ns], raw[ns:], []byte(aad))
	if err != nil {
		return "", err
	}
	return string(pt), nil
}
