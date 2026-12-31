package backup

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"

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
	if utf8.RuneCountInString(passphrase) < 8 {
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
	if utf8.RuneCountInString(passphrase) < 8 {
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

// A restore prepares everything in stagingDir, moves the present files into
// formerDir (named movingDir until all of them are there) and the new ones
// into their place. Whatever stops it halfway, Recover brings the former
// state back.
const (
	stagingDir = ".restore-new"
	movingDir  = ".restore-moving"
	formerDir  = ".restore-former"
)

// Restore replaces the data in dataDir with a backup. The backup is decrypted,
// opened, brought up to date and checked before anything is touched; after an
// error dataDir is as it was. Nobody stays signed in: a session may have been
// ended since the backup was made. The daemon must not be running.
func Restore(blob []byte, passphrase string, dataDir string) (*Payload, error) {
	payload, err := Decrypt(blob, passphrase)
	if err != nil {
		return nil, err
	}
	if len(payload.DBBytes) == 0 {
		return nil, errors.New("backup contains empty database")
	}
	for name := range payload.CAKeys {
		if name != filepath.Base(name) || strings.ContainsAny(name, `/\`) || !strings.HasPrefix(name, "ca") || !strings.HasSuffix(name, ".key") {
			return nil, fmt.Errorf("unsafe CA key filename %q in backup", name)
		}
	}
	dir, err := filepath.Abs(dataDir)
	if err != nil {
		return nil, fmt.Errorf("resolve data dir: %w", err)
	}
	if err := os.MkdirAll(dir, 0o710); err != nil {
		return nil, err
	}
	if err := Recover(dir); err != nil {
		return nil, fmt.Errorf("undo an unfinished restore: %w", err)
	}
	staging := filepath.Join(dir, stagingDir)
	defer os.RemoveAll(staging)
	if err := stage(payload, dir, staging); err != nil {
		return nil, err
	}
	if err := swap(dir); err != nil {
		return nil, errors.Join(err, Recover(dir))
	}
	return payload, nil
}

// stage builds the complete new data in staging and proves that it works.
func stage(payload *Payload, dir, staging string) error {
	if err := mkdirLike(dir, staging); err != nil {
		return err
	}
	for name, raw := range payload.CAKeys {
		if err := ca.WriteFileAtomic(filepath.Join(staging, name), raw, 0o600); err != nil {
			return fmt.Errorf("restore CA key %s: %w", name, err)
		}
	}
	dbPath := filepath.Join(staging, "aegis.db")
	if err := ca.WriteFileAtomic(dbPath, payload.DBBytes, 0o600); err != nil {
		return fmt.Errorf("restore aegis.db: %w", err)
	}
	bundle, err := prepareDB(dbPath, dir, payload.CAKeys)
	if err != nil {
		return fmt.Errorf("the database in the backup cannot be used: %w", err)
	}
	if err := ca.WriteFileAtomic(filepath.Join(staging, "ca.pem"), bundle, 0o644); err != nil {
		return fmt.Errorf("restore ca.pem: %w", err)
	}
	files, err := dataFiles(staging)
	if err != nil {
		return err
	}
	for _, f := range files {
		if err := ownLike(dir, filepath.Join(staging, f)); err != nil {
			return err
		}
	}
	return nil
}

// prepareDB brings the database up to date, points it to the CA keys in dir
// and returns the content of ca.pem.
func prepareDB(dbPath, dir string, keyFiles map[string][]byte) ([]byte, error) {
	st, err := store.Open(dbPath)
	if err != nil {
		return nil, err
	}
	defer st.Close()
	ctx := context.Background()
	if err := st.Check(ctx); err != nil {
		return nil, err
	}
	keys, err := st.ListCAKeys(ctx)
	if err != nil {
		return nil, err
	}
	active := false
	for _, k := range keys {
		name := filepath.Base(k.KeyPath)
		raw, ok := keyFiles[name]
		if !ok {
			return nil, fmt.Errorf("the CA key file %q is missing", name)
		}
		if _, err := tls.X509KeyPair([]byte(k.CertPEM), raw); err != nil {
			return nil, fmt.Errorf("the CA key file %q: %w", name, err)
		}
		if err := st.SetCAKeyPath(ctx, k.ID, filepath.Join(dir, name)); err != nil {
			return nil, err
		}
		active = active || k.Role == store.CARoleActive
	}
	if !active {
		return nil, errors.New("it has no active CA")
	}
	if _, err := st.DeleteAllSSOSessions(ctx); err != nil {
		return nil, err
	}
	// The address of the server that made the backup, which may be another one.
	_ = st.SetSetting(ctx, store.SettingPublicIPv4, "")
	_ = st.SetSetting(ctx, store.SettingPublicIPv6, "")
	if err := st.RecordAudit(ctx, store.ReservedRootActor, "backup.restore", "backup", "restore", nil); err != nil {
		return nil, err
	}
	return store.CABundle(keys), st.SingleFile(ctx)
}

func swap(dir string) error {
	moving, former, staging := filepath.Join(dir, movingDir), filepath.Join(dir, formerDir), filepath.Join(dir, stagingDir)
	if err := mkdirLike(dir, moving); err != nil {
		return err
	}
	if err := moveData(dir, moving); err != nil {
		return err
	}
	if err := os.Rename(moving, former); err != nil {
		return err
	}
	if err := moveData(staging, dir); err != nil {
		return err
	}
	if err := syncDir(dir); err != nil {
		return err
	}
	// From here on the restored data counts.
	if err := os.Rename(former, moving+"-done"); err != nil {
		return err
	}
	_ = os.RemoveAll(moving + "-done")
	return nil
}

// Recover undoes a restore that was stopped halfway. Without one it does nothing.
func Recover(dir string) error {
	moving, former := filepath.Join(dir, movingDir), filepath.Join(dir, formerDir)
	_ = os.RemoveAll(moving + "-done")
	if _, err := os.Stat(former); err == nil {
		// All former files are in there, so what is in dir is from the backup.
		files, err := dataFiles(dir)
		if err != nil {
			return err
		}
		for _, f := range files {
			if err := os.Remove(filepath.Join(dir, f)); err != nil {
				return err
			}
		}
		if err := os.Rename(former, moving); err != nil {
			return err
		}
	}
	if _, err := os.Stat(moving); err == nil {
		if err := moveData(moving, dir); err != nil {
			return err
		}
		if err := os.Remove(moving); err != nil {
			return err
		}
	}
	return os.RemoveAll(filepath.Join(dir, stagingDir))
}

// dataFiles names the files in dir that a restore replaces.
func dataFiles(dir string) ([]string, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var out []string
	for _, e := range entries {
		switch name := e.Name(); {
		case name == "aegis.db", name == "aegis.db-wal", name == "aegis.db-shm", name == "ca.pem",
			strings.HasPrefix(name, "ca") && strings.HasSuffix(name, ".key"):
			out = append(out, name)
		}
	}
	return out, nil
}

func moveData(from, to string) error {
	files, err := dataFiles(from)
	if err != nil {
		return err
	}
	for _, f := range files {
		if err := os.Rename(filepath.Join(from, f), filepath.Join(to, f)); err != nil {
			return err
		}
	}
	return nil
}

func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}

// mkdirLike makes a private directory that belongs to dir's owner: the
// service user may have to clean up after a restore run by root.
func mkdirLike(dir, path string) error {
	if err := os.Mkdir(path, 0o700); err != nil {
		return err
	}
	return ownLike(dir, path)
}

func ownLike(dir, path string) error {
	info, err := os.Stat(dir)
	if err != nil {
		return err
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok || os.Geteuid() != 0 {
		return nil
	}
	return os.Lchown(path, int(st.Uid), int(st.Gid))
}
