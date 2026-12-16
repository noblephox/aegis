package auth

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"sync"
	"time"
)

const (
	defaultCacheTTL = 60 * time.Second
	maxCacheEntries = 4096
)

// VerifiedCache caches verified HTTP Basic Auth credentials for a short TTL
// keyed by HMAC-SHA256(runtimeKey, projectID || userID || passwordHash || password).
// Plaintext passwords are never stored in memory, and any user/project mutation
// calls Flush() to revoke cached entries immediately.
type VerifiedCache struct {
	key []byte
	ttl time.Duration

	mu      sync.RWMutex
	entries map[[32]byte]time.Time
}

func NewVerifiedCache(hmacKeyHex string, ttl time.Duration) *VerifiedCache {
	key, err := hex.DecodeString(hmacKeyHex)
	if err != nil || len(key) < 16 {
		sum := sha256.Sum256([]byte(hmacKeyHex))
		key = sum[:]
	}
	if ttl <= 0 {
		ttl = defaultCacheTTL
	}
	return &VerifiedCache{
		key:     key,
		ttl:     ttl,
		entries: make(map[[32]byte]time.Time),
	}
}

func (c *VerifiedCache) digest(projectID, userID, passwordHash, password string) [32]byte {
	mac := hmac.New(sha256.New, c.key)
	writeField := func(s string) {
		var lenBuf [4]byte
		n := len(s)
		lenBuf[0] = byte(n >> 24)
		lenBuf[1] = byte(n >> 16)
		lenBuf[2] = byte(n >> 8)
		lenBuf[3] = byte(n)
		_, _ = mac.Write(lenBuf[:])
		_, _ = mac.Write([]byte(s))
	}
	writeField(projectID)
	writeField(userID)
	writeField(passwordHash)
	writeField(password)
	var out [32]byte
	copy(out[:], mac.Sum(nil))
	return out
}

func (c *VerifiedCache) Has(projectID, userID, passwordHash, password string, now time.Time) bool {
	k := c.digest(projectID, userID, passwordHash, password)
	c.mu.RLock()
	exp, ok := c.entries[k]
	c.mu.RUnlock()
	if !ok {
		return false
	}
	if now.After(exp) {
		c.mu.Lock()
		delete(c.entries, k)
		c.mu.Unlock()
		return false
	}
	return true
}

func (c *VerifiedCache) Put(projectID, userID, passwordHash, password string, now time.Time) {
	k := c.digest(projectID, userID, passwordHash, password)
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.entries) >= maxCacheEntries {
		// Evict expired entries first; if still full, reset map.
		for ek, exp := range c.entries {
			if now.After(exp) {
				delete(c.entries, ek)
			}
		}
		if len(c.entries) >= maxCacheEntries {
			c.entries = make(map[[32]byte]time.Time)
		}
	}
	c.entries[k] = now.Add(c.ttl)
}

func (c *VerifiedCache) Flush() {
	c.mu.Lock()
	c.entries = make(map[[32]byte]time.Time)
	c.mu.Unlock()
}
