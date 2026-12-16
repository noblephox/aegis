package main

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/noblephox/aegis/panel/api/internal/api"
	"github.com/noblephox/aegis/panel/api/internal/caddy"
	"github.com/noblephox/aegis/panel/api/internal/config"
	"github.com/noblephox/aegis/panel/api/internal/store"
)

func main() {
	log.SetFlags(log.LstdFlags | log.LUTC)

	cfg, err := config.Load()
	if err != nil {
		log.Fatalf("aegis-panel-api: config error: %v", err)
	}

	dbPath := filepath.Join(cfg.DataDir, "panel.db")
	st, err := store.Open(dbPath)
	if err != nil {
		log.Fatalf("aegis-panel-api: database error: %v", err)
	}
	defer func() { _ = st.Close() }()

	caddyClient := caddy.NewClient(cfg.CaddyAdminSock)
	syncer := &caddy.Syncer{
		Client:        caddyClient,
		CaddyfilePath: cfg.CaddyfilePath,
		PanelDir:      cfg.CaddyPanelDir,
		SkipReload:    cfg.SkipCaddySync,
		Opts: caddy.RenderOptions{
			PanelDomain:        cfg.PanelDomain,
			PanelGroups:        cfg.PanelGroups,
			PanelUpstream:      fmt.Sprintf("127.0.0.1:%d", cfg.PanelPort),
			AuthUpstream:       fmt.Sprintf("127.0.0.1:%d", cfg.AuthPort),
			ProxySecret:        cfg.Secrets.ProxySecret,
			InternalAuthSecret: cfg.Secrets.InternalAuthSecret,
			TLSMode:            cfg.TLSMode,
		},
	}

	// Query Caddy's configured aegis header_prefix BEFORE bootstrapCaddy() so that
	// 10-projects.caddy copy_headers always match /internal/verify even on custom prefixes.
	if !cfg.SkipCaddySync {
		probeCtx, probeCancel := context.WithTimeout(context.Background(), 3*time.Second)
		if appCfg, reachable := caddyClient.GetAegisAppConfig(probeCtx); reachable {
			syncer.SetHeaderPrefix(appCfg.HeaderPrefix)
		}
		probeCancel()
	}

	// Bootstrap panel + project Caddyfile snippets and reload Caddy on startup.
	if err := bootstrapCaddy(context.Background(), st, syncer); err != nil {
		log.Printf("aegis-panel-api: WARNING initial Caddy sync failed (will still serve API; click Reload Caddy once host Caddy is running): %v", err)
	} else {
		log.Printf("aegis-panel-api: synchronized Caddy snippets for %s", cfg.PanelDomain)
	}

	srv := api.NewServer(cfg, st, caddyClient, syncer)
	defer srv.Verifier.Close()

	var servers []*http.Server
	if cfg.APIListenAddr != "" {
		// Split-listener mode: ListenAddr serves only /internal/verify + /healthz
		// (published to host loopback for Caddy forward_auth), while APIListenAddr
		// serves /api/* + /healthz exclusively on the internal Docker network.
		servers = append(servers,
			&http.Server{
				Addr:              cfg.ListenAddr,
				Handler:           srv.AuthHandler(),
				ReadHeaderTimeout: 10 * time.Second,
				ReadTimeout:       30 * time.Second,
				WriteTimeout:      30 * time.Second,
				IdleTimeout:       60 * time.Second,
			},
			&http.Server{
				Addr:              cfg.APIListenAddr,
				Handler:           srv.APIHandler(),
				ReadHeaderTimeout: 10 * time.Second,
				ReadTimeout:       30 * time.Second,
				WriteTimeout:      30 * time.Second,
				IdleTimeout:       60 * time.Second,
			},
		)
	} else {
		servers = append(servers, &http.Server{
			Addr:              cfg.ListenAddr,
			Handler:           srv,
			ReadHeaderTimeout: 10 * time.Second,
			ReadTimeout:       30 * time.Second,
			WriteTimeout:      30 * time.Second,
			IdleTimeout:       60 * time.Second,
		})
	}

	errCh := make(chan error, len(servers))
	for _, s := range servers {
		s := s
		go func() {
			log.Printf("aegis-panel-api: listening on %s (panel=%s, groups=%v)", s.Addr, cfg.PanelDomain, cfg.PanelGroups)
			if err := s.ListenAndServe(); err != nil && err != http.ErrServerClosed {
				errCh <- fmt.Errorf("%s: %w", s.Addr, err)
			}
		}()
	}

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)

	select {
	case sig := <-sigCh:
		log.Printf("aegis-panel-api: received %s, shutting down", sig)
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		for _, s := range servers {
			_ = s.Shutdown(ctx)
		}
		// Drain background touchWorker before deferred st.Close() runs.
		srv.Verifier.Close()
	case err := <-errCh:
		if err != nil {
			for _, s := range servers {
				_ = s.Close()
			}
			srv.Verifier.Close()
			log.Fatalf("aegis-panel-api: server error: %v", err)
		}
	}
}

func bootstrapCaddy(ctx context.Context, st *store.Store, syncer *caddy.Syncer) error {
	var lastErr error
	for attempt := 1; attempt <= 5; attempt++ {
		attemptCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		lastErr = syncer.ApplyFromStore(attemptCtx, st)
		cancel()
		if lastErr == nil {
			return nil
		}
		if attempt < 5 {
			time.Sleep(time.Duration(attempt) * time.Second)
		}
	}
	return lastErr
}
