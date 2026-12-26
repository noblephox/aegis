package backup

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/noblephox/aegis/internal/ca"
	"github.com/noblephox/aegis/internal/store"
)

func TestBackupAndRestoreRoundTrip(t *testing.T) {
	ctx := context.Background()
	srcDir := t.TempDir()
	st, err := store.Open(filepath.Join(srcDir, "aegis.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer st.Close()

	_ = st.SetSetting(ctx, store.SettingDomain, "example.com")
	gen, err := ca.GenerateCA("example.com", 365, time.Now().UTC())
	if err != nil {
		t.Fatalf("GenerateCA: %v", err)
	}
	keyPath := filepath.Join(srcDir, "ca.key")
	if err := ca.WriteFileAtomic(keyPath, gen.KeyPEM, 0o600); err != nil {
		t.Fatalf("write ca.key: %v", err)
	}
	if err := ca.WriteFileAtomic(filepath.Join(srcDir, "ca.pem"), gen.CertPEM, 0o644); err != nil {
		t.Fatalf("write ca.pem: %v", err)
	}
	if _, err := st.InsertCAKey(ctx, store.CARoleActive, string(gen.CertPEM), keyPath, gen.Fingerprint, gen.Serial, gen.NotBefore, gen.NotAfter); err != nil {
		t.Fatalf("InsertCAKey: %v", err)
	}
	if _, err := st.CreateGroup(ctx, "sudo", "Admins"); err != nil {
		t.Fatalf("CreateGroup: %v", err)
	}
	if _, err := st.CreateUser(ctx, "alice", []string{"sudo"}, true, "owner"); err != nil {
		t.Fatalf("CreateUser: %v", err)
	}

	blob, err := Create(ctx, st, srcDir, "super-secret-backup-pass")
	if err != nil {
		t.Fatalf("Create backup: %v", err)
	}

	// Wrong passphrase fails.
	if _, err := Decrypt(blob, "wrong-passphrase"); err == nil {
		t.Fatal("expected decryption failure with wrong passphrase")
	}

	// Restore into a fresh directory.
	dstDir := t.TempDir()
	payload, err := Restore(blob, "super-secret-backup-pass", dstDir)
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}
	if payload.Domain != "example.com" {
		t.Fatalf("expected domain example.com, got %q", payload.Domain)
	}

	restoredKey, err := os.ReadFile(filepath.Join(dstDir, "ca.key"))
	if err != nil || string(restoredKey) != string(gen.KeyPEM) {
		t.Fatalf("restored ca.key mismatch: %v", err)
	}
	st2, err := store.Open(filepath.Join(dstDir, "aegis.db"))
	if err != nil {
		t.Fatalf("open restored db: %v", err)
	}
	defer st2.Close()
	u, err := st2.GetUserByUsername(ctx, "alice")
	if err != nil || !u.IsSudo() {
		t.Fatalf("restored user mismatch: %v, %+v", err, u)
	}
	// Verify ca_keys.key_path was rewritten to dstDir (not pointing to old srcDir).
	activeCA, err := st2.GetActiveCA(ctx)
	if err != nil {
		t.Fatalf("GetActiveCA after restore: %v", err)
	}
	absDst, _ := filepath.Abs(dstDir)
	wantKeyPath := filepath.Join(absDst, "ca.key")
	if activeCA.KeyPath != wantKeyPath {
		t.Fatalf("restored activeCA.KeyPath = %q, want %q", activeCA.KeyPath, wantKeyPath)
	}
}

// newData makes a data directory with a CA and returns its open store.
func newData(t *testing.T, dir string) *store.Store {
	t.Helper()
	ctx := context.Background()
	st, err := store.Open(filepath.Join(dir, "aegis.db"))
	if err != nil {
		t.Fatal(err)
	}
	gen, err := ca.GenerateCA("example.com", 365, time.Now().UTC())
	if err != nil {
		t.Fatal(err)
	}
	keyPath := filepath.Join(dir, "ca.key")
	for path, raw := range map[string][]byte{keyPath: gen.KeyPEM, filepath.Join(dir, "ca.pem"): gen.CertPEM} {
		if err := os.WriteFile(path, raw, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := st.InsertCAKey(ctx, store.CARoleActive, string(gen.CertPEM), keyPath, gen.Fingerprint, gen.Serial, gen.NotBefore, gen.NotAfter); err != nil {
		t.Fatal(err)
	}
	return st
}

func TestRestoreBringsNoSessionsBack(t *testing.T) {
	ctx := context.Background()
	src := t.TempDir()
	st := newData(t, src)
	defer st.Close()
	u, err := st.CreateUser(ctx, "bob", nil, true, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.CreateSSOSession(ctx, u.ID, "hash", "", "", time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	blob, err := Create(ctx, st, src, "long-enough")
	if err != nil {
		t.Fatal(err)
	}
	dst := t.TempDir()
	if _, err := Restore(blob, "long-enough", dst); err != nil {
		t.Fatal(err)
	}
	st2, err := store.Open(filepath.Join(dst, "aegis.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st2.Close()
	if s, err := st2.ListUserSSOSessions(ctx, u.ID); err != nil || len(s) != 0 {
		t.Fatalf("sessions %v %v", s, err)
	}
	if names, _ := filepath.Glob(filepath.Join(dst, ".restore*")); len(names) != 0 {
		t.Fatalf("leftovers %v", names)
	}
}

// snapshot is every file under dir with its content.
func snapshot(t *testing.T, dir string) map[string]string {
	t.Helper()
	out := map[string]string{}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		raw, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil {
			t.Fatal(err)
		}
		out[e.Name()] = string(raw)
	}
	return out
}

func TestStoppedOrFailedRestoreLeavesTheFormerData(t *testing.T) {
	ctx := context.Background()
	src := t.TempDir()
	st := newData(t, src)
	defer st.Close()
	good, err := Create(ctx, st, src, "long-enough")
	if err != nil {
		t.Fatal(err)
	}

	dst := t.TempDir()
	want := map[string]string{"aegis.db": "db", "aegis.db-wal": "newest changes", "aegis.db-shm": "shm", "ca.pem": "pem", "ca.key": "k", "ca-12.key": "k2"}
	for name, raw := range want {
		if err := os.WriteFile(filepath.Join(dst, name), []byte(raw), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	check := func(when string) {
		t.Helper()
		if got := snapshot(t, dst); !maps.Equal(got, want) {
			t.Fatalf("%s: %v", when, got)
		}
	}

	// A backup that opens but holds a CA key that is not the CA's.
	payload, err := Decrypt(good, "long-enough")
	if err != nil {
		t.Fatal(err)
	}
	other, _ := ca.GenerateCA("example.com", 365, time.Now().UTC())
	payload.CAKeys["ca.key"] = other.KeyPEM
	raw, _ := json.Marshal(payload)
	bad, _ := Encrypt(raw, "long-enough")
	if _, err := Restore(bad, "long-enough", dst); err == nil {
		t.Fatal("restored a CA key that does not fit")
	}
	check("bad backup")

	// Killed at every step of the swap.
	payload, _ = Decrypt(good, "long-enough")
	staging, moving, former := filepath.Join(dst, stagingDir), filepath.Join(dst, movingDir), filepath.Join(dst, formerDir)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	for step := range 5 {
		must(stage(payload, dst, staging))
		must(os.Mkdir(moving, 0o700))
		if step == 1 {
			must(os.Rename(filepath.Join(dst, "aegis.db"), filepath.Join(moving, "aegis.db")))
		}
		if step >= 2 {
			must(moveData(dst, moving))
			must(os.Rename(moving, former))
		}
		if step == 3 {
			must(os.Rename(filepath.Join(staging, "aegis.db"), filepath.Join(dst, "aegis.db")))
		}
		if step == 4 {
			must(moveData(staging, dst))
		}
		must(Recover(dst))
		check(fmt.Sprintf("killed at step %d", step))
	}

	if _, err := Restore(good, "long-enough", dst); err != nil {
		t.Fatal(err)
	}
	if got := snapshot(t, dst); len(got) != 3 || got["ca-12.key"] != "" {
		t.Fatalf("after a good restore: %v", got)
	}
}
