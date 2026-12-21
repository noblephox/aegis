package backup

import (
	"context"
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
