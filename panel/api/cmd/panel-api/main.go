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

	// Bootstrap panel + project Caddyfile snippets and reload Caddy on startup.
	if err := bootstrapCaddy(context.Background(), st, syncer); err != nil {
		log.Printf("aegis-panel-api: WARNING initial Caddy sync failed (will still serve API; click Reload Caddy once host Caddy is running): %v", err)
	} else {
		log.Printf("aegis-panel-api: synchronized Caddy snippets for %s", cfg.PanelDomain)
	}

	srv := api.NewServer(cfg, st, caddyClient, syncer)
	httpServer := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           srv,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		log.Printf("aegis-panel-api: listening on %s (panel=%s, groups=%v)", cfg.ListenAddr, cfg.PanelDomain, cfg.PanelGroups)
		if err := httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			errCh <- err
		}
		close(errCh)
	}()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)

	select {
	case sig := <-sigCh:
		log.Printf("aegis-panel-api: received %s, shutting down", sig)
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = httpServer.Shutdown(ctx)
	case err := <-errCh:
		if err != nil {
			log.Fatalf("aegis-panel-api: server error: %v", err)
		}
	}
}

func bootstrapCaddy(ctx context.Context, st *store.Store, syncer *caddy.Syncer) error {
	projects, err := st.ListProjects(ctx)
	if err != nil {
		return err
	}
	var lastErr error
	for attempt := 1; attempt <= 5; attempt++ {
		attemptCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		lastErr = syncer.Apply(attemptCtx, projects)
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
