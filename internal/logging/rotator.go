package logging

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// Event is one structured daemon or authentication event written as a JSON line.
type Event struct {
	Timestamp time.Time `json:"ts"`
	Level     string    `json:"level"`               // "info" | "warn" | "error"
	Component string    `json:"component"`           // "daemon" | "auth" | "sso" | "caddy" | "api"
	Event     string    `json:"event"`               // e.g. "verify.allow", "verify.deny", "sso.login.fail"
	Actor     string    `json:"actor,omitempty"`     // username or "root"
	Host      string    `json:"host,omitempty"`      // project domain
	Method    string    `json:"method,omitempty"`    // "mtls" | "sso" | "token"
	IP        string    `json:"ip,omitempty"`        // client IP
	Detail    string    `json:"detail,omitempty"`    // short human-readable reason
}

// Policy controls per-file rotation size, total size cap, and age TTL.
type Policy struct {
	MaxSizeMB  int
	MaxTotalMB int
	TTLDays    int
}

// FileStats describes disk footprint for one log stream.
type FileStats struct {
	Files int   `json:"files"`
	Bytes int64 `json:"bytes"`
}

// Logger writes structured JSONL events to <dir>/aegis.log with automatic
// size-based rotation, total-size cap, and TTL pruning.
type Logger struct {
	mu      sync.Mutex
	dir     string
	path    string
	file    *os.File
	curSize int64
	closed  bool
	policy  Policy
	nowFunc func() time.Time
}

// Open initializes a rotating logger at dir/aegis.log.
func Open(dir string, policy Policy) (*Logger, error) {
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return nil, fmt.Errorf("create log dir %s: %w", dir, err)
	}
	l := &Logger{
		dir:     dir,
		path:    filepath.Join(dir, "aegis.log"),
		policy:  normalizePolicy(policy),
		nowFunc: func() time.Time { return time.Now().UTC() },
	}
	if err := l.openActiveLocked(); err != nil {
		return nil, err
	}
	return l, nil
}

func normalizePolicy(p Policy) Policy {
	if p.MaxSizeMB < 1 {
		p.MaxSizeMB = 25
	}
	if p.MaxTotalMB < p.MaxSizeMB {
		p.MaxTotalMB = p.MaxSizeMB
	}
	if p.TTLDays < 1 {
		p.TTLDays = 30
	}
	return p
}

func (l *Logger) openActiveLocked() error {
	f, err := os.OpenFile(l.path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o640)
	if err != nil {
		return fmt.Errorf("open log file %s: %w", l.path, err)
	}
	info, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return err
	}
	l.file = f
	l.curSize = info.Size()
	return nil
}

func (l *Logger) Dir() string {
	if l == nil {
		return ""
	}
	return l.dir
}

func (l *Logger) Close() error {
	if l == nil {
		return nil
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	l.closed = true
	if l.file != nil {
		err := l.file.Close()
		l.file = nil
		return err
	}
	return nil
}

// SetPolicy updates retention settings live and immediately prunes old rotated files.
func (l *Logger) SetPolicy(policy Policy) int {
	if l == nil {
		return 0
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.closed {
		return 0
	}
	l.policy = normalizePolicy(policy)
	return l.pruneLocked(l.nowFunc())
}

// Write appends one event as a JSON line, rotating first if the active file would exceed MaxSizeMB.
func (l *Logger) Write(ev Event) {
	if l == nil {
		return
	}
	if ev.Timestamp.IsZero() {
		ev.Timestamp = l.nowFunc()
	}
	if ev.Level == "" {
		ev.Level = "info"
	}
	line, err := json.Marshal(ev)
	if err != nil {
		return
	}
	line = append(line, '\n')

	l.mu.Lock()
	defer l.mu.Unlock()
	if l.closed {
		return
	}
	if l.file == nil {
		if err := l.openActiveLocked(); err != nil {
			return
		}
	}
	maxBytes := int64(l.policy.MaxSizeMB) * 1024 * 1024
	if l.curSize > 0 && l.curSize+int64(len(line)) > maxBytes {
		_ = l.rotateLocked(ev.Timestamp)
	}
	if n, err := l.file.Write(line); err == nil {
		l.curSize += int64(n)
	}
}

func (l *Logger) rotateLocked(now time.Time) error {
	if l.file != nil {
		_ = l.file.Close()
		l.file = nil
	}
	stamp := now.UTC().Format("20060102-150405")
	rotated := filepath.Join(l.dir, fmt.Sprintf("aegis-%s.log", stamp))
	for i := 1; ; i++ {
		_, err := os.Stat(rotated)
		if os.IsNotExist(err) {
			break
		}
		if err != nil {
			_ = l.openActiveLocked()
			return err
		}
		rotated = filepath.Join(l.dir, fmt.Sprintf("aegis-%s-%d.log", stamp, i))
	}
	if err := os.Rename(l.path, rotated); err != nil && !os.IsNotExist(err) {
		_ = l.openActiveLocked()
		return err
	}
	if err := l.openActiveLocked(); err != nil {
		return err
	}
	l.pruneLocked(now)
	return nil
}

// Prune removes rotated files older than TTLDays or exceeding MaxTotalMB.
// Returns the number of rotated files removed.
func (l *Logger) Prune() int {
	if l == nil {
		return 0
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.closed {
		return 0
	}
	return l.pruneLocked(l.nowFunc())
}

type rotatedFile struct {
	path    string
	modTime time.Time
	size    int64
}

func (l *Logger) pruneLocked(now time.Time) int {
	entries, err := os.ReadDir(l.dir)
	if err != nil {
		return 0
	}
	var rotated []rotatedFile
	var totalBytes int64
	cutoff := now.UTC().Add(-time.Duration(l.policy.TTLDays) * 24 * time.Hour)
	removed := 0

	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		if !strings.HasPrefix(name, "aegis") || !strings.HasSuffix(name, ".log") {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		if name == "aegis.log" {
			totalBytes += info.Size()
			continue
		}
		full := filepath.Join(l.dir, name)
		if info.ModTime().Before(cutoff) {
			if os.Remove(full) == nil {
				removed++
			}
			continue
		}
		totalBytes += info.Size()
		rotated = append(rotated, rotatedFile{
			path:    full,
			modTime: info.ModTime(),
			size:    info.Size(),
		})
	}

	maxTotal := int64(l.policy.MaxTotalMB) * 1024 * 1024
	if totalBytes > maxTotal && len(rotated) > 0 {
		sort.Slice(rotated, func(i, j int) bool {
			return rotated[i].modTime.Before(rotated[j].modTime)
		})
		for _, rf := range rotated {
			if totalBytes <= maxTotal {
				break
			}
			if os.Remove(rf.path) == nil {
				totalBytes -= rf.size
				removed++
			}
		}
	}
	return removed
}

// Stats returns disk usage for Aegis daemon/auth logs and Caddy access logs.
func (l *Logger) Stats() (daemon FileStats, caddy FileStats) {
	if l == nil || l.dir == "" {
		return FileStats{}, FileStats{}
	}
	daemon = scanDirPrefix(l.dir, "aegis", ".log")
	caddy = scanDirPrefix(filepath.Join(l.dir, "caddy"), "access", ".log")
	return daemon, caddy
}

func scanDirPrefix(dir, prefix, suffix string) FileStats {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return FileStats{}
	}
	var st FileStats
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		if strings.HasPrefix(name, prefix) && strings.HasSuffix(name, suffix) {
			if info, err := e.Info(); err == nil {
				st.Files++
				st.Bytes += info.Size()
			}
		}
	}
	return st
}

// Tail returns up to limit most recent structured events (newest first), 100
// unless limit says otherwise and 500 at most. Rotated files are read too.
func (l *Logger) Tail(limit int) ([]Event, error) {
	if l == nil {
		return []Event{}, nil
	}
	if limit <= 0 {
		limit = 100
	}
	limit = min(limit, 500)

	// Opened together under the lock, so a rotation cannot show events twice.
	l.mu.Lock()
	files, err := l.openAllLocked()
	l.mu.Unlock()
	defer func() {
		for _, f := range files {
			_ = f.Close()
		}
	}()
	if err != nil {
		return nil, err
	}

	out := []Event{}
	for _, f := range files {
		events, err := lastEvents(f, limit-len(out))
		if err != nil {
			return nil, err
		}
		out = append(out, events...)
		if len(out) == limit {
			break
		}
	}
	return out, nil
}

// openAllLocked opens the active file and the rotated ones, newest first.
func (l *Logger) openAllLocked() ([]*os.File, error) {
	rotated, err := filepath.Glob(filepath.Join(l.dir, "aegis-*.log"))
	if err != nil {
		return nil, err
	}
	modTime := map[string]time.Time{}
	for _, path := range rotated {
		if info, err := os.Stat(path); err == nil {
			modTime[path] = info.ModTime()
		}
	}
	sort.Slice(rotated, func(i, j int) bool { return modTime[rotated[i]].After(modTime[rotated[j]]) })
	var files []*os.File
	for _, path := range append([]string{l.path}, rotated...) {
		f, err := os.Open(path)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return files, err
		}
		files = append(files, f)
	}
	return files, nil
}

// lastEvents returns the last n events of a file, newest first.
func lastEvents(f *os.File, n int) ([]Event, error) {
	var lines []string
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for sc.Scan() {
		if line := strings.TrimSpace(sc.Text()); line != "" {
			lines = append(lines, line)
		}
		if len(lines) >= 4*n+1000 {
			lines = append(lines[:0], lines[len(lines)-2*n-500:]...)
		}
	}
	var out []Event
	for i := len(lines) - 1; i >= 0 && len(out) < n; i-- {
		var ev Event
		if json.Unmarshal([]byte(lines[i]), &ev) == nil {
			out = append(out, ev)
		}
	}
	return out, sc.Err()
}
