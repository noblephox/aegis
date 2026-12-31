package certs

import (
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/noblephox/aegis/internal/ca"
)

// Files are the certificates in the data directory:
//
//	certs/<domain>-<hash>.crt, .key   read by Caddy
//	acme/account.key, tries.json      read by Aegis alone
//
// The hash makes every certificate a file of its own. So Caddy's config
// changes with a renewal, and the former one is there until Caddy has let go.
//
// Caddy runs as another user. It gets at the keys through its group, which is
// that of the data directory: certs is 0710 and the files 0640. So Caddy opens
// the names in its config, but can neither change nor list them, and nobody
// outside the group gets that far. Nothing else in the data directory opens.
type Files struct {
	dir string
	mu  sync.Mutex // tries.json
}

func NewFiles(dataDir string) *Files { return &Files{dir: dataDir} }

// Dir is where the certificates are.
func (f *Files) Dir() string     { return filepath.Join(f.dir, "certs") }
func (f *Files) private() string { return filepath.Join(f.dir, "acme") }

// Certificate is one pair of files.
type Certificate struct {
	Domain              string
	Names               []string
	CertPath, KeyPath   string
	NotBefore, NotAfter time.Time
}

// ID tells it from every other one.
func (c Certificate) ID() string { return strings.TrimSuffix(filepath.Base(c.CertPath), ".crt") }

// Covers reports whether it is good for host.
func (c Certificate) Covers(host string) bool {
	_, parent, _ := strings.Cut(host, ".")
	return slices.Contains(c.Names, host) || slices.Contains(c.Names, "*."+parent)
}

// Usable reports whether Caddy could show it now.
func (c Certificate) Usable(now time.Time) bool {
	if !now.Before(c.NotAfter.Add(-time.Minute)) {
		return false
	}
	for _, p := range []string{c.CertPath, c.KeyPath} {
		if _, err := os.Stat(p); err != nil {
			return false
		}
	}
	return true
}

// RenewAt is when a third of its time is left.
func (c Certificate) RenewAt() time.Time {
	return c.NotAfter.Add(-c.NotAfter.Sub(c.NotBefore) / 3)
}

// List returns all pairs, the newest first.
func (f *Files) List() []Certificate {
	paths, _ := filepath.Glob(filepath.Join(f.Dir(), "*.crt"))
	var out []Certificate
	for _, p := range paths {
		if c, err := read(p); err == nil {
			out = append(out, c)
		}
	}
	slices.SortFunc(out, func(a, b Certificate) int { return b.NotBefore.Compare(a.NotBefore) })
	return out
}

func read(certPath string) (Certificate, error) {
	base := strings.TrimSuffix(certPath, ".crt")
	pair, err := tls.LoadX509KeyPair(certPath, base+".key")
	if err != nil {
		return Certificate{}, err
	}
	leaf := pair.Leaf
	name := filepath.Base(base)
	return Certificate{
		Domain: name[:max(0, strings.LastIndex(name, "-"))], Names: leaf.DNSNames,
		CertPath: certPath, KeyPath: base + ".key", NotBefore: leaf.NotBefore, NotAfter: leaf.NotAfter,
	}, nil
}

// Save writes a new pair for Caddy.
func (f *Files) Save(domain string, certPEM, keyPEM []byte) (Certificate, error) {
	pair, err := tls.X509KeyPair(certPEM, keyPEM)
	if err != nil {
		return Certificate{}, err
	}
	if err := pair.Leaf.VerifyHostname(domain); err != nil {
		return Certificate{}, err
	}
	if err := f.makeDir(); err != nil {
		return Certificate{}, err
	}
	sum := sha256.Sum256(pair.Certificate[0])
	base := filepath.Join(f.Dir(), domain+"-"+hex.EncodeToString(sum[:6]))
	// The key first: a pair counts from its .crt on.
	if err := ca.WriteFileAtomic(base+".key", keyPEM, 0o640); err != nil {
		return Certificate{}, err
	}
	if err := ca.WriteFileAtomic(base+".crt", certPEM, 0o640); err != nil {
		_ = os.Remove(base + ".key")
		return Certificate{}, err
	}
	return read(base + ".crt")
}

// Share gives what is there to Caddy's group again: init and restore, which
// run as root, hand the whole data directory to this user and its own group.
func (f *Files) Share() error {
	if _, err := os.Lstat(f.Dir()); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	if err := f.makeDir(); err != nil {
		return err
	}
	info, err := os.Stat(f.dir)
	if err != nil {
		return err
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return nil
	}
	files, err := os.ReadDir(f.Dir())
	if err != nil {
		return err
	}
	for _, file := range files {
		if err := os.Lchown(filepath.Join(f.Dir(), file.Name()), -1, int(st.Gid)); err != nil {
			return err
		}
	}
	return nil
}

func (f *Files) makeDir() error {
	info, err := os.Stat(f.dir)
	if err != nil {
		return err
	}
	if err := os.Mkdir(f.Dir(), 0o700); err != nil && !errors.Is(err, os.ErrExist) {
		return err
	}
	if st, ok := info.Sys().(*syscall.Stat_t); ok {
		_ = os.Chown(f.Dir(), -1, int(st.Gid)) // if not, Caddy says what it cannot read
	}
	return os.Chmod(f.Dir(), 0o710)
}

// Prune deletes every file that keep does not name, by ID.
func (f *Files) Prune(keep func(id string) bool) {
	entries, _ := os.ReadDir(f.Dir())
	for _, e := range entries {
		id := strings.TrimSuffix(strings.TrimSuffix(e.Name(), ".crt"), ".key")
		if !keep(id) {
			_ = os.Remove(filepath.Join(f.Dir(), e.Name()))
		}
	}
}

// ---------- Not asking too often ----------

// Let's Encrypt takes five failures an hour for a name, and five certificates
// a week for the same names. Aegis stays one below both.
const (
	triesPerHour = 4
	samePerWeek  = 4
	week         = 7 * 24 * time.Hour
)

// Tries is what became of asking for the certificate of a domain. It is on
// disk before Let's Encrypt is asked, so a daemon that keeps dying does not
// ask again and again.
type Tries struct {
	At       []time.Time `json:"at,omitempty"`       // in the last hour
	Issued   []Issued    `json:"issued,omitempty"`   // in the last week
	Failures int         `json:"failures,omitempty"` // in a row
	Next     time.Time   `json:"next,omitzero"`
	Detail   string      `json:"detail,omitempty"` // of the last failure
	// Untried is a certificate that Caddy has not taken, by ID.
	Untried string `json:"untried,omitempty"`
}

type Issued struct {
	At    time.Time `json:"at"`
	Names string    `json:"names"`
}

// After is when Let's Encrypt may be asked for names again.
func (t Tries) After(names []string) time.Time {
	next := t.Next
	if n := len(t.At); n >= triesPerHour {
		next = latest(next, t.At[n-triesPerHour].Add(time.Hour))
	}
	var same []time.Time
	for _, i := range t.Issued {
		if i.Names == strings.Join(names, " ") {
			same = append(same, i.At)
		}
	}
	if n := len(same); n >= samePerWeek {
		next = latest(next, same[n-samePerWeek].Add(week))
	}
	return next
}

func latest(a, b time.Time) time.Time {
	if a.After(b) {
		return a
	}
	return b
}

// pause grows from 15 minutes to 12 hours.
func pause(failures int) time.Duration {
	return min(12*time.Hour, 15*time.Minute<<min(max(failures, 1)-1, 6))
}

// Began notes a try, for now as a failure. asks: Let's Encrypt is asked in it.
func (t *Tries) Began(now time.Time, asks bool) {
	t.Failures++
	t.Failed(now, errors.New("Aegis was stopped while it asked for the certificate"))
	if !asks {
		return
	}
	t.At = append(slices.DeleteFunc(t.At, func(at time.Time) bool { return now.Sub(at) >= time.Hour }), now)
	t.Issued = slices.DeleteFunc(t.Issued, func(i Issued) bool { return now.Sub(i.At) >= week })
}

// Failed notes why the try that began last came to nothing, and when the next
// one may be.
func (t *Tries) Failed(now time.Time, err error) {
	t.Detail = err.Error()
	t.Next = now.Add(pause(t.Failures))
	var f *Failure
	if errors.As(err, &f) && f.Wait > 0 {
		t.Next = latest(t.Next, now.Add(f.Wait))
	}
}

// Forget has the next try come soon: something was changed. What was asked in
// the last hour and week still counts.
func (t *Tries) Forget() { t.Failures, t.Next, t.Detail = 0, time.Time{}, "" }

// Tries reads what is noted for every domain.
func (f *Files) Tries() map[string]Tries {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.tries()
}

func (f *Files) tries() map[string]Tries {
	out := map[string]Tries{}
	if raw, err := os.ReadFile(filepath.Join(f.private(), "tries.json")); err == nil {
		_ = json.Unmarshal(raw, &out)
	}
	return out
}

// Note changes what is noted for a domain.
func (f *Files) Note(domain string, change func(*Tries)) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	all := f.tries()
	t := all[domain]
	change(&t)
	all[domain] = t
	raw, err := json.Marshal(all)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(f.private(), 0o700); err != nil {
		return err
	}
	return ca.WriteFileAtomic(filepath.Join(f.private(), "tries.json"), raw, 0o600)
}
