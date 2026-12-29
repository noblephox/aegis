package daemon

import (
	"context"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/noblephox/aegis/internal/store"
)

func TestSecondServeLeavesTheFirstAlone(t *testing.T) {
	sockDir, err := os.MkdirTemp("/tmp", "aegis-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(sockDir)
	dir := t.TempDir()
	opts := Options{
		DataDir: filepath.Join(dir, "data"), LogDir: filepath.Join(dir, "log"), SocketPath: filepath.Join(sockDir, "a.sock"),
		ListenAddr: "127.0.0.1:0", CaddyManaged: filepath.Join(dir, "caddy"), Domain: "example.com", SkipCaddy: true,
	}
	ctx, stop := context.WithCancel(context.Background())
	first := make(chan error, 1)
	go func() { first <- Run(ctx, opts) }()
	answers := func() bool {
		c, err := net.Dial("unix", opts.SocketPath)
		if err == nil {
			_ = c.Close()
		}
		return err == nil
	}
	for i := 0; i < 200 && !answers(); i++ {
		time.Sleep(20 * time.Millisecond)
	}
	orphan := filepath.Join(opts.DataDir, "ca-000000000000.key")
	if err := os.WriteFile(orphan, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := Run(context.Background(), opts); err == nil || !strings.Contains(err.Error(), "already running") {
		t.Fatalf("second serve: %v", err)
	}
	if _, err := os.Stat(orphan); err != nil {
		t.Fatal("the second serve touched the data")
	}
	if !answers() {
		t.Fatal("the first daemon lost its socket")
	}
	stop()
	if err := <-first; err != nil {
		t.Fatal(err)
	}

	st, _, _, err := Bootstrap(context.Background(), opts)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if _, err := os.Stat(orphan); err == nil {
		t.Fatal("the key of no CA is still there")
	}
	if _, err := os.Stat(filepath.Join(opts.DataDir, "ca.key")); err != nil {
		t.Fatal(err)
	}
}

func TestOnlyLocalAddresses(t *testing.T) {
	for address, want := range map[string]bool{
		"127.0.0.1:18081": true, "127.0.0.5:1": true, "[::1]:18081": true, "localhost:18081": true,
		"0.0.0.0:18081": false, ":18081": false, "[::]:18081": false, "10.0.0.1:18081": false, "example.com:1": false, "127.0.0.1": false, "": false,
	} {
		if got := isLoopback(address); got != want {
			t.Errorf("%q: %v", address, got)
		}
	}
}

func TestOldKeysGoAndTheOneInUseStays(t *testing.T) {
	dir := t.TempDir()
	touch := func(names ...string) {
		for _, n := range names {
			if err := os.WriteFile(filepath.Join(dir, n), nil, 0o600); err != nil {
				t.Fatal(err)
			}
		}
	}
	left := func() string {
		files, _ := filepath.Glob(filepath.Join(dir, "*"))
		for i := range files {
			files[i] = filepath.Base(files[i])
		}
		return strings.Join(files, " ")
	}
	touch("ca.key", "ca-old.key", "ca-new.key", "aegis.db")
	removeOrphanKeys(dir, nil)
	removeOrphanKeys(dir, []store.CAKey{{Role: store.CARoleActive, KeyPath: "/elsewhere/ca-gone.key"}})
	if got := left(); got != "aegis.db ca-new.key ca-old.key ca.key" {
		t.Fatalf("without the key in use nothing may go: %s", got)
	}
	removeOrphanKeys(dir, []store.CAKey{{Role: store.CARoleActive, KeyPath: "/elsewhere/ca-new.key"}, {Role: store.CARoleRetiring, KeyPath: "/x/ca.key"}})
	if got := left(); got != "aegis.db ca-new.key ca.key" {
		t.Fatal(got)
	}
	removeOrphanKeys(dir, []store.CAKey{{Role: store.CARoleActive, KeyPath: "/elsewhere/ca-new.key"}})
	if got := left(); got != "aegis.db ca-new.key" {
		t.Fatal(got)
	}
}

func TestBootstrapWhileADaemonRuns(t *testing.T) {
	ctx := context.Background()
	opts := Options{DataDir: t.TempDir(), Domain: "example.com", SkipCaddy: true}
	st, _, _, err := Bootstrap(ctx, opts)
	if err != nil {
		t.Fatal(err)
	}
	_ = st.Close()
	if info, err := os.Stat(filepath.Join(opts.DataDir, "ca.key")); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("%v %v", info, err)
	}
	coming := filepath.Join(opts.DataDir, "ca-coming.key") // of a rotation that is not saved yet
	if err := os.WriteFile(coming, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	for _, running := range []bool{true, false} {
		opts.Running = running
		if st, _, _, err = Bootstrap(ctx, opts); err != nil {
			t.Fatal(err)
		}
		_ = st.Close()
		if _, err := os.Stat(coming); (err == nil) != running {
			t.Fatalf("running %v: %v", running, err)
		}
	}
}
