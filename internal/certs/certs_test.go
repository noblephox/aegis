package certs

import (
	"crypto/ecdsa"
	"crypto/rand"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"math/big"
	"os"
	"path/filepath"
	"slices"
	"syscall"
	"testing"
	"time"
)

func pair(t *testing.T, from time.Time, names ...string) (certPEM, keyPEM []byte) {
	t.Helper()
	key, keyPEM, err := newKey()
	if err != nil {
		t.Fatal(err)
	}
	serial, _ := rand.Int(rand.Reader, big.NewInt(1<<62))
	tpl := &x509.Certificate{SerialNumber: serial, DNSNames: names, NotBefore: from, NotAfter: from.Add(90 * 24 * time.Hour)}
	der, err := x509.CreateCertificate(rand.Reader, tpl, tpl, key.Public(), key)
	if err != nil {
		t.Fatal(err)
	}
	return pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), keyPEM
}

func TestFiles(t *testing.T) {
	dir := t.TempDir()
	f, now := NewFiles(dir), time.Now()
	old := now.Add(-61 * 24 * time.Hour)
	c1, k1 := pair(t, old, "my-shop.org", "*.my-shop.org")
	a, err := f.Save("my-shop.org", c1, k1)
	if err != nil {
		t.Fatal(err)
	}
	c2, k2 := pair(t, now, "my-shop.org", "*.my-shop.org", "a.b.my-shop.org")
	b, err := f.Save("my-shop.org", c2, k2)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.Save("my-shop.org", c1, k2); err == nil {
		t.Fatal("a key of another certificate was saved")
	}
	if _, err := f.Save("example.org", c1, k1); err == nil {
		t.Fatal("a certificate for another domain was saved")
	}
	list := f.List()
	if len(list) != 2 || list[0].ID() != b.ID() || list[0].Domain != "my-shop.org" || a.ID() == b.ID() {
		t.Fatalf("%+v", list)
	}
	if now.Before(a.RenewAt()) || !now.Before(b.RenewAt()) || !a.Usable(now) || a.Usable(a.NotAfter) {
		t.Fatal(a.RenewAt(), b.RenewAt())
	}
	for host, want := range map[string]bool{"my-shop.org": true, "x.my-shop.org": true, "x.y.my-shop.org": false, "a.b.my-shop.org": true, "org": false} {
		if b.Covers(host) != want {
			t.Errorf("%s: %v", host, !want)
		}
	}
	// Caddy's group opens the pair and nothing else.
	for path, want := range map[string]os.FileMode{f.Dir(): 0o710, b.KeyPath: 0o640, b.CertPath: 0o640} {
		if info, err := os.Stat(path); err != nil || info.Mode().Perm() != want {
			t.Errorf("%s: %v %v", path, info.Mode(), err)
		}
	}
	first, err := accountKey(f.private())
	if err != nil {
		t.Fatal(err)
	}
	if again, err := accountKey(f.private()); err != nil || !first.(*ecdsa.PrivateKey).Equal(again) {
		t.Fatal("another account after a restart", err)
	}
	for path, want := range map[string]os.FileMode{f.private(): 0o700, filepath.Join(f.private(), "account.key"): 0o600} {
		if info, err := os.Stat(path); err != nil || info.Mode().Perm() != want {
			t.Errorf("%s: %v %v", path, info.Mode(), err)
		}
	}
	f.Prune(func(id string) bool { return id == b.ID() })
	if entries, _ := os.ReadDir(f.Dir()); len(entries) != 2 {
		t.Fatal(entries)
	}
}

func TestNotAskingTooOften(t *testing.T) {
	f, now := NewFiles(t.TempDir()), time.Now()
	names := []string{"example.org", "*.example.org"}
	// Every try fails: at most four within any hour.
	var at []time.Time
	for next := now; len(at) < 12; next = f.Tries()["example.org"].After(names) {
		at = append(at, next)
		if err := f.Note("example.org", func(t *Tries) { t.Began(next, true); t.Failed(next, errors.New("no")) }); err != nil {
			t.Fatal(err)
		}
	}
	for i := 4; i < len(at); i++ {
		if at[i].Sub(at[i-4]) < time.Hour {
			t.Fatalf("five within an hour: %v", at[i-4:i+1])
		}
	}
	if last := at[11].Sub(at[10]); last != 12*time.Hour {
		t.Fatal(last)
	}
	// Changing the settings again and again does not get around that.
	x := Tries{}
	for i := range 4 {
		x.Began(now.Add(time.Duration(i)*time.Second), true)
		x.Forget()
	}
	if got := x.After(names); !got.Equal(now.Add(time.Hour)) {
		t.Fatal(got)
	}
	// The same names four times in a week, others at once.
	x = Tries{}
	for i := range 4 {
		x.Issued = append(x.Issued, Issued{now.Add(time.Duration(i) * time.Hour), "example.org *.example.org"})
	}
	if got := x.After(names); !got.Equal(now.Add(week)) {
		t.Fatal(got)
	}
	if got := x.After(append(names, "a.b.example.org")); !got.IsZero() {
		t.Fatal(got)
	}
	// Let's Encrypt says how long.
	x.Began(now, true)
	x.Failed(now, &Failure{msg: "too many", Wait: 30 * time.Hour})
	if !x.Next.Equal(now.Add(30 * time.Hour)) {
		t.Fatal(x.Next)
	}
}

// After a restore everything belongs to the daemon's own group.
func TestShareGivesFilesBack(t *testing.T) {
	dir := t.TempDir()
	f := NewFiles(dir)
	if err := f.Share(); err != nil { // nothing there yet
		t.Fatal(err)
	}
	if _, err := os.Stat(f.Dir()); err == nil {
		t.Fatal("made a folder that nobody needs")
	}
	groups, _ := os.Getgroups()
	i := slices.IndexFunc(groups, func(g int) bool { return g != os.Getgid() })
	if i < 0 {
		t.Skip("only one group here")
	}
	if err := os.Chown(dir, -1, groups[i]); err != nil {
		t.Skip(err)
	}
	if err := os.Mkdir(f.Dir(), 0o700); err != nil {
		t.Fatal(err)
	}
	key := filepath.Join(f.Dir(), "a-1.key")
	if err := os.WriteFile(key, nil, 0o640); err != nil {
		t.Fatal(err)
	}
	_ = os.Chown(f.Dir(), -1, os.Getgid())
	_ = os.Chown(key, -1, os.Getgid())
	if err := f.Share(); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{f.Dir(), key} {
		info, _ := os.Stat(p)
		if got := int(info.Sys().(*syscall.Stat_t).Gid); got != groups[i] {
			t.Fatalf("%s has group %d, not %d", p, got, groups[i])
		}
	}
}
