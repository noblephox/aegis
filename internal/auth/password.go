package auth

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"net/netip"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/noblephox/aegis/internal/store"
)

const (
	failureWindow   = 5 * time.Minute
	addressFailures = 15  // per address, whatever the names
	pairFailures    = 8   // per name and address together
	nameFailures    = 50  // per name, except from addresses it signed in from lately
	refusedGuesses  = 100 // see signIn.lastGuess
	rememberFor     = 8 * time.Hour
	knownAddressFor = 7 * 24 * time.Hour
	maxSignIns      = 4096
	maxWrong        = 4096
	maxNameLen      = 128
	waitForSlot     = 2 * time.Second

	// UnknownActor stands in the log for a name that matches no user: people
	// type passwords into the name field.
	UnknownActor = "unknown"
)

type PasswordStatus int

const (
	PasswordWrong PasswordStatus = iota
	PasswordOK
	PasswordLimited
	PasswordBusy
)

type PasswordResult struct {
	Status PasswordStatus
	User   *store.User   // set when Status is PasswordOK
	Wait   time.Duration // set when Status is PasswordLimited
	Actor  string        // the name for the log
	Detail string        // the reason for the log
}

// signIn is the last good sign-in of one name from one address.
type signIn struct {
	digest [32]byte // of the password
	hash   string   // the stored hash it matched
	at     time.Time
	// lastGuess is the last other password that was refused by a limit. A
	// remembered password is answered before the limits, so without a cap
	// someone at the same address could try passwords at full speed.
	// Repeating one wrong password is not guessing and does not count.
	lastGuess [32]byte
}

// wrongPassword is the last one that failed for a name from an address.
type wrongPassword struct {
	digest [32]byte
	hash   string // the stored hash it did not match, empty without a user
	at     time.Time
}

type passwordCheck struct {
	done chan struct{}
	res  PasswordResult
}

// PasswordChecker checks SSO passwords for both ways to sign in, the browser's
// password prompt and the portal's login form: it remembers proven passwords,
// limits failures and caps parallel Argon2id runs (64 MiB each).
//
// It never remembers users. The user is read from the store on every call, so
// a disabled user, a new password or changed groups count at once.
type PasswordChecker struct {
	store     *store.Store
	nowFunc   func() time.Time
	digestKey [32]byte
	slots     chan struct{}
	byAddress *FailureLimiter
	byPair    *FailureLimiter
	byName    *FailureLimiter
	guesses   *FailureLimiter
	reserve   sync.Mutex

	mu       sync.Mutex
	signIns  map[string]*signIn
	wrong    map[string]wrongPassword
	inflight map[string]*passwordCheck
}

func NewPasswordChecker(st *store.Store) *PasswordChecker {
	c := &PasswordChecker{
		store:     st,
		nowFunc:   time.Now,
		slots:     make(chan struct{}, 4),
		byAddress: NewFailureLimiter(addressFailures, failureWindow),
		byPair:    NewFailureLimiter(pairFailures, failureWindow),
		byName:    NewFailureLimiter(nameFailures, failureWindow),
		guesses:   NewFailureLimiter(refusedGuesses, failureWindow),
		signIns:   make(map[string]*signIn),
		wrong:     make(map[string]wrongPassword),
		inflight:  make(map[string]*passwordCheck),
	}
	_, _ = rand.Read(c.digestKey[:])
	return c
}

// Check answers whether password signs name in from clientIP. report gets
// every result worth a log line once; for a check shared by several requests
// it may run after the first of them has gone away.
func (c *PasswordChecker) Check(ctx context.Context, name, password, clientIP string, report func(PasswordResult)) PasswordResult {
	name = strings.ToLower(strings.TrimSpace(name))
	if name == "" || password == "" || len(name) > maxNameLen || utf8.RuneCountInString(password) > MaxPasswordLen {
		return PasswordResult{Status: PasswordWrong, Actor: UnknownActor}
	}
	address := addressKey(clientIP)
	pair := name + "\x00" + address
	digest := c.digest(name, password)
	now := c.nowFunc()

	user, err := c.loadUser(ctx, name)
	if err != nil {
		return PasswordResult{Status: PasswordBusy}
	}
	remembered := c.remembered(pair, digest, passwordHash(user), now)
	if remembered {
		if guessed, _ := c.guesses.RetryAfter(pair, now); !guessed {
			return PasswordResult{Status: PasswordOK, User: user, Actor: user.Username}
		}
	}
	// A program with an old password sends it again and again. That is no
	// guessing: it is refused, but must not use up its owner's tries.
	if !remembered && c.knownWrong(pair, digest, passwordHash(user), now) {
		return PasswordResult{Status: PasswordWrong, Actor: actorName(user)}
	}
	if res, limited := c.limited(name, address, pair, user, now); limited {
		if !remembered {
			c.countGuess(pair, digest, now)
		}
		report(res)
		return res
	}
	if remembered {
		return PasswordResult{Status: PasswordOK, User: user, Actor: user.Username}
	}

	// A page and its files arrive as many requests at once: check them once.
	// The check has a life of its own, so a request that goes away does not
	// take the others with it.
	key := pair + "\x00" + string(digest[:])
	c.mu.Lock()
	check, running := c.inflight[key]
	if !running {
		check = &passwordCheck{done: make(chan struct{})}
		c.inflight[key] = check
		go func() {
			check.res = c.run(name, password, address, pair, digest)
			if check.res.Status != PasswordBusy {
				report(check.res)
			}
			c.mu.Lock()
			delete(c.inflight, key)
			c.mu.Unlock()
			close(check.done)
		}()
	}
	c.mu.Unlock()

	select {
	case <-check.done:
		return check.res
	case <-ctx.Done():
		return PasswordResult{Status: PasswordBusy}
	}
}

func (c *PasswordChecker) run(name, password, address, pair string, digest [32]byte) PasswordResult {
	timer := time.NewTimer(waitForSlot)
	defer timer.Stop()
	select {
	case c.slots <- struct{}{}:
		defer func() { <-c.slots }()
	case <-timer.C:
		return PasswordResult{Status: PasswordBusy}
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	user, err := c.loadUser(ctx, name)
	if err != nil {
		return PasswordResult{Status: PasswordBusy}
	}
	// Ask again: others may have failed while this one waited for its turn.
	// It counts as a failure until it is none: those that run at the same time
	// must not all pass as the last one allowed.
	c.reserve.Lock()
	began := c.nowFunc()
	if res, limited := c.limited(name, address, pair, user, began); limited {
		c.reserve.Unlock()
		return res
	}
	c.byAddress.RecordFailure(address, began)
	c.byPair.RecordFailure(pair, began)
	c.byName.RecordFailure(name, began)
	c.reserve.Unlock()
	failed := false
	defer func() {
		if !failed {
			c.byAddress.Forget(address, began)
			c.byPair.Forget(pair, began)
			c.byName.Forget(name, began)
		}
	}()

	// The user can change during the check. The answer counts only for the
	// record as it is afterwards; with another password by then, check again.
	for range 3 {
		hash := passwordHash(user)
		good := false
		if hash == "" {
			VerifyPassword(password, DummyHash) // takes as long as for a real user
		} else {
			good = VerifyPassword(password, hash)
		}
		if user, err = c.loadUser(ctx, name); err != nil {
			return PasswordResult{Status: PasswordBusy}
		}
		if passwordHash(user) != hash {
			continue
		}
		now := c.nowFunc()
		if !good {
			failed = true
			c.byPair.Ensure(pair, began)
			c.rememberWrong(pair, digest, hash, now)
			return PasswordResult{Status: PasswordWrong, Actor: actorName(user), Detail: "invalid credentials"}
		}
		c.byPair.Reset(pair)
		c.remember(pair, digest, hash, now)
		return PasswordResult{Status: PasswordOK, User: user, Actor: user.Username}
	}
	return PasswordResult{Status: PasswordBusy}
}

// loadUser returns nil without an error when there is no such user.
func (c *PasswordChecker) loadUser(ctx context.Context, name string) (*store.User, error) {
	user, err := c.store.GetUserByUsername(ctx, name)
	if errors.Is(err, store.ErrNotFound) {
		return nil, nil
	}
	return user, err
}

// passwordHash is empty for a user who cannot sign in with a password.
func passwordHash(u *store.User) string {
	if u == nil || !u.Enabled || u.SSO == nil {
		return ""
	}
	return u.SSO.PasswordHash
}

func actorName(u *store.User) string {
	if u == nil {
		return UnknownActor
	}
	return u.Username
}

func (c *PasswordChecker) limited(name, address, pair string, user *store.User, now time.Time) (PasswordResult, bool) {
	res := PasswordResult{Status: PasswordLimited, Actor: actorName(user), Detail: "ip rate limit"}
	limited, wait := c.byAddress.RetryAfter(address, now)
	if !limited {
		res.Detail = "user rate limit"
		limited, wait = c.byPair.RetryAfter(pair, now)
	}
	if !limited && !c.knownAddress(pair, now) {
		limited, wait = c.byName.RetryAfter(name, now)
	}
	res.Wait = wait
	return res, limited
}

func (c *PasswordChecker) digest(name, password string) (out [32]byte) {
	mac := hmac.New(sha256.New, c.digestKey[:])
	mac.Write([]byte(name))
	mac.Write([]byte{0})
	mac.Write([]byte(password))
	copy(out[:], mac.Sum(nil))
	return out
}

func (c *PasswordChecker) remembered(pair string, digest [32]byte, hash string, now time.Time) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	s := c.signIns[pair]
	if s == nil || hash == "" || s.hash != hash || now.Sub(s.at) >= rememberFor || !hmac.Equal(s.digest[:], digest[:]) {
		return false
	}
	s.at = now
	return true
}

func (c *PasswordChecker) knownAddress(pair string, now time.Time) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	s := c.signIns[pair]
	return s != nil && now.Sub(s.at) < knownAddressFor
}

func (c *PasswordChecker) remember(pair string, digest [32]byte, hash string, now time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if _, ok := c.signIns[pair]; !ok && len(c.signIns) >= maxSignIns {
		oldest := ""
		for k, s := range c.signIns {
			if oldest == "" || s.at.Before(c.signIns[oldest].at) {
				oldest = k
			}
		}
		delete(c.signIns, oldest)
	}
	c.signIns[pair] = &signIn{digest: digest, hash: hash, at: now}
}

func (c *PasswordChecker) knownWrong(pair string, digest [32]byte, hash string, now time.Time) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	w, ok := c.wrong[pair]
	return ok && w.hash == hash && now.Sub(w.at) < rememberFor && hmac.Equal(w.digest[:], digest[:])
}

func (c *PasswordChecker) rememberWrong(pair string, digest [32]byte, hash string, now time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if _, ok := c.wrong[pair]; !ok && len(c.wrong) >= maxWrong {
		for k := range c.wrong { // any one: losing it costs one more check
			delete(c.wrong, k)
			break
		}
	}
	c.wrong[pair] = wrongPassword{digest: digest, hash: hash, at: now}
}

func (c *PasswordChecker) countGuess(pair string, digest [32]byte, now time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if s := c.signIns[pair]; s != nil && s.lastGuess != digest {
		s.lastGuess = digest
		c.guesses.RecordFailure(pair, now)
	}
}

// addressKey is what failures of one client count under. One IPv6 customer
// usually has a whole /64 to pick addresses from, so that counts as one.
func addressKey(raw string) string {
	ip, err := netip.ParseAddr(raw)
	if err != nil {
		return raw[:min(len(raw), 64)]
	}
	ip = ip.Unmap()
	if ip.Is4() {
		return ip.String()
	}
	return netip.PrefixFrom(ip.WithZone(""), 64).Masked().String()
}
