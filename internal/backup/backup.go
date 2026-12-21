package backup

import (
	"bytes"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/crypto/argon2"
	"golang.org/x/crypto/chacha20poly1305"
	_ "modernc.org/sqlite"

	"github.com/noblephox/aegis/internal/ca"
	"github.com/noblephox/aegis/internal/store"
)

const (
	magicHeader = "AEGBKP1"
	formatVer   = 1

	defaultMemKiB uint32 = 64 * 1024 // 64 MiB
	defaultTime   uint32 = 3
	defaultPar    uint8  = 1

	minMemKiB uint32 = 1024
	maxMemKiB uint32 = 1024 * 1024
	maxTime   uint32 = 64
	maxPar    uint8  = 16
)

type envelopeHeader struct {
	Version  int    `json:"v"`
	MemKiB   uint32 `json:"m"`
	Time     uint32 `json:"t"`
	Par      uint8  `json:"p"`
	SaltB64  string `json:"salt"`
	NonceB64 string `json:"nonce"`
}

// Payload holds the decrypted contents of an Aegis v2 server backup.
type Payload struct {
	CreatedAt time.Time         `json:"created_at"`
	Domain    string            `json:"domain"`
	DBBytes   []byte            `json:"db_bytes"`
	CAPem     []byte            `json:"ca_pem"`
	CAKeys    map[string][]byte `json:"ca_keys"` // basename -> key PEM bytes
}

// Create produces an encrypted AEAD backup blob from the live store and dataDir.
func Create(ctx context.Context, st *store.Store, dataDir string, passphrase string) ([]byte, error) {
	if len(passphrase) < 8 {
		return nil, errors.New("backup passphrase must be at least 8 characters")
	}

	tmpDir, err := os.MkdirTemp("", "aegis-backup-*")
	if err != nil {
		return nil, err
	}
	defer func() { _ = os.RemoveAll(tmpDir) }()

	snapPath := filepath.Join(tmpDir, "aegis.db")
	if err := st.VacuumInto(ctx, snapPath); err != nil {
		return nil, fmt.Errorf("snapshot sqlite: %w", err)
	}
	// Read ca_keys from the snapshot itself so archived key files match the
	// exact SQLite state in DBBytes even under concurrent CA rotations.
	snapDB, err := sql.Open("sqlite", fmt.Sprintf("file:%s?mode=ro", snapPath))
	if err != nil {
		return nil, fmt.Errorf("open sqlite snapshot: %w", err)
	}
	rows, err := snapDB.QueryContext(ctx, `SELECT key_path FROM ca_keys`)
	if err != nil {
		_ = snapDB.Close()
		return nil, fmt.Errorf("read ca_keys from snapshot: %w", err)
	}
	var keyPaths []string
	for rows.Next() {
		var kp string
		if err := rows.Scan(&kp); err != nil {
			_ = rows.Close()
			_ = snapDB.Close()
			return nil, fmt.Errorf("scan ca_keys from snapshot: %w", err)
		}
		if kp != "" {
			keyPaths = append(keyPaths, kp)
		}
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		_ = snapDB.Close()
		return nil, fmt.Errorf("iterate ca_keys from snapshot: %w", err)
	}
	_ = rows.Close()
	_ = snapDB.Close()

	dbBytes, err := os.ReadFile(snapPath)
	if err != nil {
		return nil, fmt.Errorf("read sqlite snapshot: %w", err)
	}

	caPemPath := filepath.Join(dataDir, "ca.pem")
	caPem, err := os.ReadFile(caPemPath)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("read ca.pem: %w", err)
	}

	caKeys := make(map[string][]byte, len(keyPaths))
	for _, kp := range keyPaths {
		raw, err := os.ReadFile(kp)
		if err != nil {
			return nil, fmt.Errorf("read CA key %s: %w", filepath.Base(kp), err)
		}
		caKeys[filepath.Base(kp)] = raw
	}

	domain, _ := st.GetDomain(ctx)
	payload := Payload{
		CreatedAt: time.Now().UTC(),
		Domain:    domain,
		DBBytes:   dbBytes,
		CAPem:     caPem,
		CAKeys:    caKeys,
	}
	pt, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}

	return Encrypt(pt, passphrase)
}

// Encrypt encrypts plaintext using Argon2id + XChaCha20-Poly1305 with header-bound AAD.
func Encrypt(plaintext []byte, passphrase string) ([]byte, error) {
	if len(passphrase) < 8 {
		return nil, errors.New("passphrase must be at least 8 characters")
	}
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return nil, err
	}
	nonce := make([]byte, chacha20poly1305.NonceSizeX)
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	hdr := envelopeHeader{
		Version:  formatVer,
		MemKiB:   defaultMemKiB,
		Time:     defaultTime,
		Par:      defaultPar,
		SaltB64:  base64.RawStdEncoding.EncodeToString(salt),
		NonceB64: base64.RawStdEncoding.EncodeToString(nonce),
	}
	hdrBytes, err := json.Marshal(hdr)
	if err != nil {
		return nil, err
	}

	key := argon2.IDKey([]byte(passphrase), salt, hdr.Time, hdr.MemKiB, hdr.Par, chacha20poly1305.KeySize)
	defer func() {
		for i := range key {
			key[i] = 0
		}
	}()

	aead, err := chacha20poly1305.NewX(key)
	if err != nil {
		return nil, err
	}
	aad := append([]byte(magicHeader+"\n"), hdrBytes...)
	ct := aead.Seal(nil, nonce, plaintext, aad)

	var out bytes.Buffer
	out.WriteString(magicHeader)
	out.WriteByte('\n')
	out.Write(hdrBytes)
	out.WriteByte('\n')
	out.WriteString(base64.StdEncoding.EncodeToString(ct))
	out.WriteByte('\n')
	return out.Bytes(), nil
}

// Decrypt authenticates and decrypts a backup blob created by Encrypt/Create.
func Decrypt(blob []byte, passphrase string) (*Payload, error) {
	lines := strings.SplitN(strings.TrimSpace(string(blob)), "\n", 3)
	if len(lines) != 3 || lines[0] != magicHeader {
		return nil, errors.New("invalid backup format")
	}
	var hdr envelopeHeader
	if err := json.Unmarshal([]byte(lines[1]), &hdr); err != nil {
		return nil, errors.New("invalid backup header")
	}
	if hdr.Version != formatVer {
		return nil, fmt.Errorf("unsupported backup version %d", hdr.Version)
	}
	if hdr.MemKiB < minMemKiB || hdr.MemKiB > maxMemKiB || hdr.Time < 1 || hdr.Time > maxTime || hdr.Par < 1 || hdr.Par > maxPar {
		return nil, errors.New("invalid backup KDF parameters")
	}
	salt, err := base64.RawStdEncoding.DecodeString(hdr.SaltB64)
	if err != nil || len(salt) != 16 {
		return nil, errors.New("invalid backup salt")
	}
	nonce, err := base64.RawStdEncoding.DecodeString(hdr.NonceB64)
	if err != nil || len(nonce) != chacha20poly1305.NonceSizeX {
		return nil, errors.New("invalid backup nonce")
	}
	ct, err := base64.StdEncoding.DecodeString(strings.TrimSpace(lines[2]))
	if err != nil {
		return nil, errors.New("invalid backup ciphertext")
	}

	key := argon2.IDKey([]byte(passphrase), salt, hdr.Time, hdr.MemKiB, hdr.Par, chacha20poly1305.KeySize)
	defer func() {
		for i := range key {
			key[i] = 0
		}
	}()

	aead, err := chacha20poly1305.NewX(key)
	if err != nil {
		return nil, err
	}
	aad := []byte(lines[0] + "\n" + lines[1])
	pt, err := aead.Open(nil, nonce, ct, aad)
	if err != nil {
		return nil, errors.New("failed to decrypt backup (wrong passphrase or corrupted file)")
	}

	var payload Payload
	if err := json.Unmarshal(pt, &payload); err != nil {
		return nil, fmt.Errorf("decode backup payload: %w", err)
	}
	return &payload, nil
}

// Restore writes a decrypted Payload into dataDir (aegis.db, ca.pem, and CA key files).
// All filenames and the SQLite snapshot are validated and staged before any file in dataDir
// is touched, and ca_keys.key_path entries are rewritten to match the target dataDir.
func Restore(blob []byte, passphrase string, dataDir string) (*Payload, error) {
	payload, err := Decrypt(blob, passphrase)
	if err != nil {
		return nil, err
	}
	if len(payload.DBBytes) == 0 {
		return nil, errors.New("backup contains empty database")
	}

	// Validate every CA key filename strictly before touching dataDir.
	for name := range payload.CAKeys {
		clean := filepath.Base(name)
		if name == "" || name != clean || clean == "." || clean == ".." ||
			strings.ContainsAny(name, `/\`) || !strings.HasSuffix(clean, ".key") {
			return nil, fmt.Errorf("unsafe CA key filename %q in backup", name)
		}
	}

	absDataDir, err := filepath.Abs(dataDir)
	if err != nil {
		return nil, fmt.Errorf("resolve data dir: %w", err)
	}

	// Stage and validate the SQLite snapshot in a temp dir, rewriting ca_keys.key_path
	// to point at absDataDir so mTLS issuance, backups, and rotation work after moving dirs.
	stageDir, err := os.MkdirTemp("", "aegis-restore-*")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(stageDir)

	stagedDB := filepath.Join(stageDir, "aegis.db")
	if err := os.WriteFile(stagedDB, payload.DBBytes, 0o600); err != nil {
		return nil, fmt.Errorf("stage restored db: %w", err)
	}

	db, err := sql.Open("sqlite", fmt.Sprintf("file:%s?_pragma=busy_timeout(5000)", stagedDB))
	if err != nil {
		return nil, fmt.Errorf("open staged db: %w", err)
	}
	if err := db.Ping(); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("invalid sqlite database in backup: %w", err)
	}
	rows, err := db.Query(`SELECT id, key_path FROM ca_keys`)
	if err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("inspect staged ca_keys: %w", err)
	}
	type caRow struct {
		id      int64
		keyPath string
	}
	var caRows []caRow
	for rows.Next() {
		var r caRow
		if err := rows.Scan(&r.id, &r.keyPath); err != nil {
			_ = rows.Close()
			_ = db.Close()
			return nil, fmt.Errorf("scan staged ca_keys: %w", err)
		}
		caRows = append(caRows, r)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		_ = db.Close()
		return nil, fmt.Errorf("iterate staged ca_keys: %w", err)
	}
	_ = rows.Close()

	for _, r := range caRows {
		base := filepath.Base(r.keyPath)
		if _, ok := payload.CAKeys[base]; !ok {
			_ = db.Close()
			return nil, fmt.Errorf("backup missing CA key file %q referenced by ca_keys", base)
		}
		newPath := filepath.Join(absDataDir, base)
		if _, err := db.Exec(`UPDATE ca_keys SET key_path = ? WHERE id = ?`, newPath, r.id); err != nil {
			_ = db.Close()
			return nil, fmt.Errorf("rewrite ca_keys.key_path: %w", err)
		}
	}
	// Ensure no WAL sidecars remain on the staged file.
	_, _ = db.Exec(`PRAGMA wal_checkpoint(TRUNCATE)`)
	_, _ = db.Exec(`PRAGMA journal_mode=DELETE`)
	if err := db.Close(); err != nil {
		return nil, fmt.Errorf("close staged db: %w", err)
	}

	finalDBBytes, err := os.ReadFile(stagedDB)
	if err != nil {
		return nil, fmt.Errorf("read staged db: %w", err)
	}

	if err := os.MkdirAll(absDataDir, 0o710); err != nil {
		return nil, err
	}
	// Remove stale SQLite WAL/SHM files before replacing aegis.db.
	dbPath := filepath.Join(absDataDir, "aegis.db")
	_ = os.Remove(dbPath + "-wal")
	_ = os.Remove(dbPath + "-shm")
	if err := ca.WriteFileAtomic(dbPath, finalDBBytes, 0o600); err != nil {
		return nil, fmt.Errorf("restore aegis.db: %w", err)
	}
	if len(payload.CAPem) > 0 {
		if err := ca.WriteFileAtomic(filepath.Join(absDataDir, "ca.pem"), payload.CAPem, 0o644); err != nil {
			return nil, fmt.Errorf("restore ca.pem: %w", err)
		}
	}
	for name, raw := range payload.CAKeys {
		if err := ca.WriteFileAtomic(filepath.Join(absDataDir, name), raw, 0o600); err != nil {
			return nil, fmt.Errorf("restore CA key %s: %w", name, err)
		}
	}
	return payload, nil
}
