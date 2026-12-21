package api

import (
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/noblephox/aegis/internal/caddy"
	"github.com/noblephox/aegis/internal/logging"
	"github.com/noblephox/aegis/internal/store"
)

// ---------- Groups ----------

func (s *Server) handleGroupsList(w http.ResponseWriter, r *http.Request) {
	groups, err := s.store.ListGroups(r.Context())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"groups": groups})
}

func (s *Server) handleGroupGet(w http.ResponseWriter, r *http.Request) {
	name := strings.ToLower(strings.TrimSpace(r.PathValue("name")))
	detail, err := s.store.GetGroup(r.Context(), name)
	if errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, fmt.Sprintf("Group %s not found.", name))
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"group": detail})
}

func (s *Server) handleGroupCreate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name        string `json:"name"`
		Description string `json:"description"`
	}
	if err := decodeJSON(r, &body, 8*1024); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	name, err := caddy.ValidateGroup(body.Name)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	desc := strings.TrimSpace(body.Description)
	if len(desc) > 200 {
		writeErr(w, http.StatusBadRequest, "description must be <= 200 characters")
		return
	}

	g, err := s.store.CreateGroup(r.Context(), name, desc)
	if errors.Is(err, store.ErrConflict) {
		writeErr(w, http.StatusConflict, fmt.Sprintf("group %q already exists", name))
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	_ = s.store.RecordAudit(r.Context(), actorFrom(r), "group.create", "group", g.Name, map[string]any{"description": g.Description})
	writeJSON(w, http.StatusCreated, map[string]any{"group": g})
}

func (s *Server) handleGroupUpdate(w http.ResponseWriter, r *http.Request) {
	name := strings.ToLower(strings.TrimSpace(r.PathValue("name")))
	var body struct {
		Description string `json:"description"`
	}
	if err := decodeJSON(r, &body, 8*1024); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	desc := strings.TrimSpace(body.Description)
	if len(desc) > 200 {
		writeErr(w, http.StatusBadRequest, "description must be <= 200 characters")
		return
	}

	g, err := s.store.UpdateGroup(r.Context(), name, desc)
	if errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, fmt.Sprintf("Group %s not found.", name))
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	_ = s.store.RecordAudit(r.Context(), actorFrom(r), "group.update", "group", g.Name, map[string]any{"description": g.Description})
	writeJSON(w, http.StatusOK, map[string]any{"group": g})
}

func (s *Server) handleGroupDelete(w http.ResponseWriter, r *http.Request) {
	name := strings.ToLower(strings.TrimSpace(r.PathValue("name")))
	force := r.URL.Query().Get("force") == "1" || strings.EqualFold(r.URL.Query().Get("force"), "true")
	s.syncMu.Lock()
	defer s.syncMu.Unlock()
	err := s.store.DeleteGroup(r.Context(), name, force)
	if errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, fmt.Sprintf("Group %s not found.", name))
		return
	}
	if errors.Is(err, store.ErrGroupInUse) {
		writeErr(w, http.StatusConflict, err.Error())
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	_ = s.store.RecordAudit(r.Context(), actorFrom(r), "group.delete", "group", name, map[string]any{"force": force})
	w.WriteHeader(http.StatusNoContent)
}

// ---------- Log Policy, Stats, Prune, Events ----------

func (s *Server) buildLogPolicyResponse(ctx *http.Request) (map[string]any, error) {
	policy, err := s.store.GetLogPolicy(ctx.Context())
	if err != nil {
		return nil, err
	}
	auditStats, err := s.store.AuditStats(ctx.Context())
	if err != nil {
		return nil, err
	}
	var daemonStats, caddyStats logging.FileStats
	logDir := s.cfg.LogDir
	if s.logger != nil {
		daemonStats, caddyStats = s.logger.Stats()
		if s.logger.Dir() != "" {
			logDir = s.logger.Dir()
		}
	}
	return map[string]any{
		"policy":      policy,
		"log_dir":     logDir,
		"audit_stats": auditStats,
		"daemon_logs": daemonStats,
		"caddy_logs":  caddyStats,
	}, nil
}

func (s *Server) handleLogsPolicyGet(w http.ResponseWriter, r *http.Request) {
	resp, err := s.buildLogPolicyResponse(r)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleLogsPolicyPut(w http.ResponseWriter, r *http.Request) {
	var body struct {
		AuditTTLDays    *int  `json:"audit_ttl_days"`
		AuditMaxMB      *int  `json:"audit_max_mb"`
		LogTTLDays      *int  `json:"log_ttl_days"`
		LogMaxSizeMB    *int  `json:"log_max_size_mb"`
		LogMaxTotalMB   *int  `json:"log_max_total_mb"`
		CaddyAccessLogs *bool `json:"caddy_access_logs"`
	}
	if err := decodeJSON(r, &body, 8*1024); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}

	ctx := r.Context()
	s.syncMu.Lock()
	defer s.syncMu.Unlock()

	prev, err := s.store.GetLogPolicy(ctx)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	next := prev
	if body.AuditTTLDays != nil {
		next.AuditTTLDays = *body.AuditTTLDays
	}
	if body.AuditMaxMB != nil {
		next.AuditMaxMB = *body.AuditMaxMB
	}
	if body.LogTTLDays != nil {
		next.LogTTLDays = *body.LogTTLDays
	}
	if body.LogMaxSizeMB != nil {
		next.LogMaxSizeMB = *body.LogMaxSizeMB
	}
	if body.LogMaxTotalMB != nil {
		next.LogMaxTotalMB = *body.LogMaxTotalMB
	}
	if body.CaddyAccessLogs != nil {
		next.CaddyAccessLogs = *body.CaddyAccessLogs
	}

	if next.AuditTTLDays < 0 || next.AuditTTLDays > 3650 {
		writeErr(w, http.StatusBadRequest, "audit_ttl_days must be between 0 (unlimited) and 3650")
		return
	}
	if next.AuditMaxMB < 1 || next.AuditMaxMB > 10240 {
		writeErr(w, http.StatusBadRequest, "audit_max_mb must be between 1 and 10240 MB")
		return
	}
	if next.LogTTLDays < 1 || next.LogTTLDays > 3650 {
		writeErr(w, http.StatusBadRequest, "log_ttl_days must be between 1 and 3650 days")
		return
	}
	if next.LogMaxSizeMB < 1 || next.LogMaxSizeMB > 1024 {
		writeErr(w, http.StatusBadRequest, "log_max_size_mb must be between 1 and 1024 MB")
		return
	}
	if next.LogMaxTotalMB < next.LogMaxSizeMB || next.LogMaxTotalMB > 51200 {
		writeErr(w, http.StatusBadRequest, "log_max_total_mb must be >= log_max_size_mb and <= 51200 MB")
		return
	}

	if err := s.store.SetLogPolicy(ctx, next); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if err := s.syncCaddy(ctx); err != nil {
		_ = s.store.SetLogPolicy(ctx, prev)
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	if s.logger != nil {
		s.logger.SetPolicy(logging.Policy{
			MaxSizeMB:  next.LogMaxSizeMB,
			MaxTotalMB: next.LogMaxTotalMB,
			TTLDays:    next.LogTTLDays,
		})
	}
	_, _ = s.store.PruneAudit(ctx, time.Now().UTC(), next.AuditTTLDays, next.AuditMaxMB)
	_ = s.store.RecordAudit(ctx, actorFrom(r), "logs.policy.update", "logs", "policy", next)
	resp, err := s.buildLogPolicyResponse(r)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleLogsPrune(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	policy, err := s.store.GetLogPolicy(ctx)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	auditDeleted, err := s.store.PruneAudit(ctx, time.Now().UTC(), policy.AuditTTLDays, policy.AuditMaxMB)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	filesRemoved := 0
	if s.logger != nil {
		filesRemoved = s.logger.Prune()
	}
	_ = s.store.RecordAudit(ctx, actorFrom(r), "logs.prune", "logs", "prune", map[string]any{
		"audit_deleted": auditDeleted,
		"files_removed": filesRemoved,
	})
	resp, err := s.buildLogPolicyResponse(r)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	resp["audit_deleted"] = auditDeleted
	resp["files_removed"] = filesRemoved
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleLogsEvents(w http.ResponseWriter, r *http.Request) {
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	var events []logging.Event
	var err error
	if s.logger != nil {
		events, err = s.logger.Tail(limit)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
	} else {
		events = []logging.Event{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"events": events})
}
