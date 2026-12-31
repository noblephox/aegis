package daemon

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/netip"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"sync"
	"syscall"
	"time"

	"github.com/noblephox/aegis/internal/api"
	"github.com/noblephox/aegis/internal/auth"
	"github.com/noblephox/aegis/internal/backup"
	"github.com/noblephox/aegis/internal/ca"
	"github.com/noblephox/aegis/internal/caddy"
	"github.com/noblephox/aegis/internal/logging"
	"github.com/noblephox/aegis/internal/sso"
	"github.com/noblephox/aegis/internal/store"
)

const (
	DefaultDataDir        = "/var/lib/aegis"
	DefaultLogDir         = "/var/log/aegis"
	DefaultSocketPath     = "/run/aegis/aegis.sock"
	DefaultListenAddr     = "127.0.0.1:18081"
	DefaultCaddyfilePath  = "/etc/caddy/Caddyfile"
	DefaultCaddyManaged   = "/etc/caddy/aegis"
	DefaultCaddyAdminSock = "/run/caddy/admin.sock"
	DefaultTunnelDir      = "/run/aegis-tunnel"
)

// Options configures the Aegis v2 daemon and bootstrap process.
type Options struct {
	Version        string
	DataDir        string
	LogDir         string
	SocketPath     string
	ListenAddr     string
	CaddyfilePath  string
	CaddyManaged   string
	CaddyAdminSock string
	Domain         string
	SkipCaddy      bool
	TunnelDir      string
	Running        bool // a daemon works on DataDir: leave its files alone
}

// Bootstrap initializes the SQLite database, runtime secrets, initial Root CA,
// ca.pem bundle, and initial Caddy managed files. Safe to call repeatedly (idempotent).
func Bootstrap(ctx context.Context, opts Options) (*store.Store, string, string, error) {
	if opts.DataDir == "" {
		opts.DataDir = DefaultDataDir
	}
	if err := os.MkdirAll(opts.DataDir, 0o710); err != nil {
		return nil, "", "", fmt.Errorf("create data dir: %w", err)
	}
	if err := backup.Recover(opts.DataDir); err != nil {
		return nil, "", "", fmt.Errorf("undo an unfinished restore: %w", err)
	}
	st, err := store.Open(filepath.Join(opts.DataDir, "aegis.db"))
	if err != nil {
		return nil, "", "", err
	}

	// Ensure server domain is stored if supplied.
	if opts.Domain != "" {
		cleanDomain, err := caddy.ValidateDomain(opts.Domain)
		if err != nil {
			_ = st.Close()
			return nil, "", "", err
		}
		if have, _ := st.GetDomain(ctx); have != cleanDomain {
			if err := st.SetSetting(ctx, store.SettingDomain, cleanDomain); err != nil {
				_ = st.Close()
				return nil, "", "", err
			}
		}
	}

	// Ensure internal secrets exist.
	internalSecret, ok, err := st.GetSetting(ctx, store.SettingInternalSecret)
	if err != nil {
		_ = st.Close()
		return nil, "", "", err
	}
	if !ok || internalSecret == "" {
		internalSecret, err = auth.GenerateRandomHex(32)
		if err != nil {
			_ = st.Close()
			return nil, "", "", err
		}
		if err := st.SetSetting(ctx, store.SettingInternalSecret, internalSecret); err != nil {
			_ = st.Close()
			return nil, "", "", err
		}
	}

	backendToken, ok, err := st.GetSetting(ctx, store.SettingBackendToken)
	if err != nil {
		_ = st.Close()
		return nil, "", "", err
	}
	if !ok || backendToken == "" {
		backendToken, err = auth.GenerateRandomHex(32)
		if err != nil {
			_ = st.Close()
			return nil, "", "", err
		}
		if err := st.SetSetting(ctx, store.SettingBackendToken, backendToken); err != nil {
			_ = st.Close()
			return nil, "", "", err
		}
	}

	// Ensure at least one active Root CA exists.
	if _, err := st.GetActiveCA(ctx); errors.Is(err, store.ErrNotFound) {
		domain, _ := st.GetDomain(ctx)
		if domain == "" {
			_ = st.Close()
			return nil, "", "", ErrNotInitialized
		}
		gen, err := ca.GenerateCA(domain, ca.DefaultCADays, time.Now().UTC())
		if err != nil {
			_ = st.Close()
			return nil, "", "", fmt.Errorf("generate initial CA: %w", err)
		}
		keyPath := filepath.Join(opts.DataDir, "ca.key")
		if err := ca.WriteFileAtomic(keyPath, gen.KeyPEM, 0o600); err != nil {
			_ = st.Close()
			return nil, "", "", fmt.Errorf("write ca.key: %w", err)
		}
		if _, err := st.InsertCAKey(ctx, store.CARoleActive, string(gen.CertPEM), keyPath, gen.Fingerprint, gen.Serial, gen.NotBefore, gen.NotAfter); err != nil {
			_ = st.Close()
			return nil, "", "", err
		}
	} else if err != nil {
		_ = st.Close()
		return nil, "", "", err
	}

	if opts.Running { // it may be in the middle of a CA rotation
		return st, internalSecret, backendToken, nil
	}

	// Always ensure ca.pem matches DB CA keys on disk.
	keys, err := st.ListCAKeys(ctx)
	if err != nil {
		_ = st.Close()
		return nil, "", "", err
	}
	caPem := filepath.Join(opts.DataDir, "ca.pem")
	bundle := store.CABundle(keys)
	if have, err := os.ReadFile(caPem); err != nil || !bytes.Equal(have, bundle) {
		if err := ca.WriteFileAtomic(caPem, bundle, 0o644); err != nil {
			_ = st.Close()
			return nil, "", "", fmt.Errorf("write ca.pem: %w", err)
		}
	}
	removeOrphanKeys(opts.DataDir, keys)

	return st, internalSecret, backendToken, nil
}

func isLoopback(address string) bool {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return false
	}
	ip, err := netip.ParseAddr(host)
	return host == "localhost" || err == nil && ip.Unmap().IsLoopback()
}

// removeOrphanKeys deletes the keys of CAs that are gone, left by a daemon
// that died during a rotation or could not delete them. It does nothing
// unless the key in use is there.
func removeOrphanKeys(dataDir string, keys []store.CAKey) {
	used, active := map[string]bool{}, false
	for _, k := range keys {
		used[filepath.Base(k.KeyPath)] = true
		if k.Role == store.CARoleActive {
			_, err := os.Stat(filepath.Join(dataDir, filepath.Base(k.KeyPath)))
			active = err == nil
		}
	}
	if !active {
		return
	}
	files, _ := filepath.Glob(filepath.Join(dataDir, "ca-*.key"))
	for _, f := range append(files, filepath.Join(dataDir, "ca.key")) {
		if !used[filepath.Base(f)] {
			_ = os.Remove(f)
		}
	}
}

// ErrNotInitialized means no server domain has been set yet.
var ErrNotInitialized = errors.New("aegis is not initialized yet: run `sudo aegis init`")

// Run starts the Aegis v2 daemon (Unix socket + loopback HTTP + background session pruner)
// and blocks until SIGINT/SIGTERM.
func Run(ctx context.Context, opts Options) error {
	if opts.DataDir == "" {
		opts.DataDir = DefaultDataDir
	}
	if opts.LogDir == "" {
		opts.LogDir = DefaultLogDir
	}
	if opts.SocketPath == "" {
		opts.SocketPath = DefaultSocketPath
	}
	if opts.ListenAddr == "" {
		opts.ListenAddr = DefaultListenAddr
	}
	if opts.CaddyfilePath == "" {
		opts.CaddyfilePath = DefaultCaddyfilePath
	}
	if opts.CaddyManaged == "" {
		opts.CaddyManaged = DefaultCaddyManaged
	}
	if opts.CaddyAdminSock == "" {
		opts.CaddyAdminSock = DefaultCaddyAdminSock
	}
	if opts.TunnelDir == "" {
		opts.TunnelDir = DefaultTunnelDir
	}

	// Before anything is touched: a second daemon must not disturb the first.
	if c, err := net.DialTimeout("unix", opts.SocketPath, 2*time.Second); err == nil {
		_ = c.Close()
		return fmt.Errorf("aegis is already running: it answers on %s", opts.SocketPath)
	}
	if !isLoopback(opts.ListenAddr) {
		return fmt.Errorf("--listen %s: only an address of this machine itself is allowed, like %s: Caddy and the panel reach Aegis there, and nobody else may", opts.ListenAddr, DefaultListenAddr)
	}
	tcpLn, err := net.Listen("tcp", opts.ListenAddr)
	if err != nil {
		return fmt.Errorf("listen tcp %s: %w", opts.ListenAddr, err)
	}
	defer tcpLn.Close()

	st, internalSecret, backendToken, err := Bootstrap(ctx, opts)
	if err != nil {
		return err
	}
	defer st.Close()

	listenPort := parsePort(opts.ListenAddr)
	caddyClient := caddy.NewClient(opts.CaddyAdminSock)
	syncer := caddy.NewSyncer(opts.CaddyfilePath, opts.CaddyManaged, caddyClient, opts.SkipCaddy)

	logPolicy, err := st.GetLogPolicy(ctx)
	if err != nil {
		logPolicy = store.DefaultLogPolicy()
	}
	evtLogger, logErr := logging.Open(opts.LogDir, logging.Policy{
		MaxSizeMB:  logPolicy.LogMaxSizeMB,
		MaxTotalMB: logPolicy.LogMaxTotalMB,
		TTLDays:    logPolicy.LogTTLDays,
	})
	if logErr != nil {
		// Fall back to <dataDir>/logs in unprivileged local environments.
		fallbackDir := filepath.Join(opts.DataDir, "logs")
		if fb, fbErr := logging.Open(fallbackDir, logging.Policy{
			MaxSizeMB:  logPolicy.LogMaxSizeMB,
			MaxTotalMB: logPolicy.LogMaxTotalMB,
			TTLDays:    logPolicy.LogTTLDays,
		}); fbErr == nil {
			evtLogger = fb
			opts.LogDir = fallbackDir
		} else {
			log.Printf("aegis: file logging disabled (%v)", logErr)
		}
	}
	if evtLogger != nil {
		defer evtLogger.Close()
		evtLogger.Write(logging.Event{
			Level:     "info",
			Component: "daemon",
			Event:     "daemon.start",
			Detail:    fmt.Sprintf("version=%s listen=%s log_dir=%s", opts.Version, opts.ListenAddr, evtLogger.Dir()),
		})
	}

	verifier := auth.NewVerifier(st, internalSecret)
	verifier.SetLogger(evtLogger)
	ssoH := sso.NewHandler(st, internalSecret, verifier.Passwords())
	ssoH.SetLogger(evtLogger)
	apiSrv := api.NewServer(api.Config{
		Version:        opts.Version,
		DataDir:        opts.DataDir,
		LogDir:         opts.LogDir,
		ListenAddr:     opts.ListenAddr,
		ListenPort:     listenPort,
		InternalSecret: internalSecret,
		BackendToken:   backendToken,
		TunnelDir:      opts.TunnelDir,
	}, st, caddyClient, syncer, verifier, ssoH)
	apiSrv.SetLogger(evtLogger)

	// Prepare root-only Unix domain socket (0600 aegis:aegis, peer UID == 0 verified via SO_PEERCRED).
	if err := os.MkdirAll(filepath.Dir(opts.SocketPath), 0o750); err != nil {
		return fmt.Errorf("create socket dir: %w", err)
	}
	_ = os.Remove(opts.SocketPath)
	unixLn, err := net.Listen("unix", opts.SocketPath)
	if err != nil {
		return fmt.Errorf("listen unix %s: %w", opts.SocketPath, err)
	}
	if err := os.Chmod(opts.SocketPath, 0o600); err != nil {
		_ = unixLn.Close()
		return fmt.Errorf("chmod socket: %w", err)
	}
	defer func() {
		_ = unixLn.Close()
		_ = os.Remove(opts.SocketPath)
	}()

	unixHTTP := &http.Server{
		Handler:           apiSrv.UnixHandler(),
		ConnContext:       api.ConnContext,
		ReadHeaderTimeout: 10 * time.Second,
	}
	loopHTTP := &http.Server{
		Handler:           apiSrv.LoopbackHandler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	errCh := make(chan error, 2)
	go func() {
		log.Printf("aegis: unix control socket listening on %s (root-only SO_PEERCRED)", opts.SocketPath)
		if err := unixHTTP.Serve(unixLn); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- fmt.Errorf("unix server: %w", err)
		}
	}()
	go func() {
		log.Printf("aegis: loopback HTTP listening on %s", opts.ListenAddr)
		if err := loopHTTP.Serve(tcpLn); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- fmt.Errorf("loopback server: %w", err)
		}
	}()

	// Background maintenance every 15 minutes: prune expired sessions, enforce audit TTL/size, prune rotated logs.
	last := time.Now().UTC()
	runMaintenance := func(mCtx context.Context) {
		now := time.Now().UTC()
		apiSrv.CloseExpired(mCtx, last, now)
		last = now
		st.PruneExpiredSessions(mCtx, now)
		if p, err := st.GetLogPolicy(mCtx); err == nil {
			_, _ = st.PruneAudit(mCtx, now, p.AuditTTLDays, p.AuditMaxMB)
		}
		if evtLogger != nil {
			evtLogger.Prune()
		}
	}
	runMaintenance(ctx)

	workCtx, stopWork := context.WithCancel(ctx)
	var work sync.WaitGroup
	work.Go(func() { apiSrv.RunSync(workCtx) })
	work.Go(func() { apiSrv.RunPortalWatch(workCtx) })
	work.Go(func() { apiSrv.RunDNS(workCtx) })
	work.Go(func() { apiSrv.RunCertificates(workCtx) })
	work.Go(func() { apiSrv.RunTunnel(workCtx) })
	work.Go(func() {
		ticker := time.NewTicker(15 * time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-workCtx.Done():
				return
			case <-ticker.C:
				runMaintenance(workCtx)
			}
		}
	})

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	defer signal.Stop(sigCh)

	var runErr error
	select {
	case <-ctx.Done():
	case sig := <-sigCh:
		log.Printf("aegis: received %s, shutting down...", sig)
	case err := <-errCh:
		runErr = err
	}

	stopWork()
	work.Wait()

	shutCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = unixHTTP.Shutdown(shutCtx)
	_ = loopHTTP.Shutdown(shutCtx)
	return runErr
}

func parsePort(addr string) int {
	_, portStr, err := net.SplitHostPort(addr)
	if err != nil {
		return 0
	}
	p, _ := strconv.Atoi(portStr)
	return p
}
