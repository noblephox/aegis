package logging

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestLoggerWriteTailRotateAndPrune(t *testing.T) {
	dir := t.TempDir()
	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)

	l, err := Open(dir, Policy{MaxSizeMB: 1, MaxTotalMB: 2, TTLDays: 7})
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer l.Close()
	l.nowFunc = func() time.Time { return now }

	l.Write(Event{Level: "info", Component: "daemon", Event: "daemon.start", Detail: "first"})
	l.Write(Event{Level: "warn", Component: "auth", Event: "verify.deny", Actor: "bob", Host: "app.example.com"})

	events, err := l.Tail(10)
	if err != nil || len(events) != 2 {
		t.Fatalf("Tail: %v, len=%d", err, len(events))
	}
	// Newest first.
	if events[0].Event != "verify.deny" || events[1].Event != "daemon.start" {
		t.Fatalf("unexpected order: %+v", events)
	}

	// Create one expired rotated file (> 7 days old) and two large recent rotated files
	// (> 2 MB total) to verify both TTL and total-size cap pruning.
	oldFile := filepath.Join(dir, "aegis-20261201-000000.log")
	if err := os.WriteFile(oldFile, []byte("old\n"), 0o640); err != nil {
		t.Fatal(err)
	}
	oldTime := now.Add(-10 * 24 * time.Hour)
	_ = os.Chtimes(oldFile, oldTime, oldTime)

	bigLine := strings.Repeat("x", 1024*1024+100)
	rot1 := filepath.Join(dir, "aegis-20261218-000000.log")
	rot2 := filepath.Join(dir, "aegis-20261219-000000.log")
	rot3 := filepath.Join(dir, "aegis-20261220-000000.log")
	_ = os.WriteFile(rot1, []byte(bigLine), 0o640)
	_ = os.WriteFile(rot2, []byte(bigLine), 0o640)
	_ = os.WriteFile(rot3, []byte(bigLine), 0o640)
	t1 := now.Add(-2 * 24 * time.Hour)
	t2 := now.Add(-1 * 24 * time.Hour)
	t3 := now.Add(-1 * time.Hour)
	_ = os.Chtimes(rot1, t1, t1)
	_ = os.Chtimes(rot2, t2, t2)
	_ = os.Chtimes(rot3, t3, t3)

	removed := l.Prune()
	if removed < 2 {
		t.Fatalf("expected at least 2 files pruned (1 expired + >=1 over max total), got %d", removed)
	}
	if _, err := os.Stat(oldFile); !os.IsNotExist(err) {
		t.Fatal("expected expired rotated file to be removed")
	}
	if _, err := os.Stat(rot1); !os.IsNotExist(err) {
		t.Fatal("expected oldest oversized rotated file to be removed")
	}
	if _, err := os.Stat(rot3); err != nil {
		t.Fatal("expected newest rotated file to remain")
	}

	dStats, _ := l.Stats()
	if dStats.Files == 0 || dStats.Bytes == 0 {
		t.Fatalf("expected non-zero daemon log stats, got %+v", dStats)
	}
}

func TestTailGoesOnInRotatedFiles(t *testing.T) {
	l, err := Open(t.TempDir(), Policy{})
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	now := time.Now().UTC()
	for i := range 9 {
		l.Write(Event{Event: fmt.Sprint(i)})
		if i%3 == 2 && i < 8 {
			l.mu.Lock()
			err := l.rotateLocked(now.Add(time.Duration(i) * time.Second))
			l.mu.Unlock()
			if err != nil {
				t.Fatal(err)
			}
			time.Sleep(15 * time.Millisecond)
		}
	}
	events, err := l.Tail(8)
	if err != nil {
		t.Fatal(err)
	}
	got := ""
	for _, e := range events {
		got += e.Event
	}
	if got != "87654321" {
		t.Fatalf("events %q", got)
	}
}
