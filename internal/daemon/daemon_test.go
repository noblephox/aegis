package daemon

import (
	"context"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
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
