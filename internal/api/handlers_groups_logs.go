package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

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
		Name            string `json:"name"`
		Description     string `json:"description"`
		DefaultUsers    bool   `json:"default_users"`
		DefaultProjects bool   `json:"default_projects"`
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
	if utf8.RuneCountInString(desc) > 200 {
		writeErr(w, http.StatusBadRequest, "description can have at most 200 characters")
		return
	}

	var g *store.Group
	if !s.mutate(w, r, func(t *store.Store) error {
		g, err = t.CreateGroup(r.Context(), name, desc)
		if errors.Is(err, store.ErrConflict) {
			return &apiError{status: http.StatusConflict, detail: fmt.Sprintf("group %q already exists", name)}
		}
		if err != nil {
			return err
		}
		if body.DefaultUsers || body.DefaultProjects {
			if err := t.SetGroupDefaults(r.Context(), g.Name, body.DefaultUsers, body.DefaultProjects); err != nil {
				return err
			}
			g.DefaultUsers, g.DefaultProjects = body.DefaultUsers, body.DefaultProjects
		}
		return t.RecordAudit(r.Context(), actorFrom(r), "group.create", "group", g.Name, map[string]any{
			"description": g.Description, "default_users": g.DefaultUsers, "default_projects": g.DefaultProjects,
		})
	}) {
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"group": g})
}

func (s *Server) handleGroupUpdate(w http.ResponseWriter, r *http.Request) {
	name := strings.ToLower(strings.TrimSpace(r.PathValue("name")))
	var body struct {
		Description     *string `json:"description"`
		DefaultUsers    *bool   `json:"default_users"`
		DefaultProjects *bool   `json:"default_projects"`
	}
	if err := decodeJSON(r, &body, 8*1024); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if body.Description != nil && utf8.RuneCountInString(strings.TrimSpace(*body.Description)) > 200 {
		writeErr(w, http.StatusBadRequest, "description can have at most 200 characters")
		return
	}

	var g *store.Group
	if !s.mutate(w, r, func(t *store.Store) error {
		old, err := t.GetGroup(r.Context(), name)
		if errors.Is(err, store.ErrNotFound) {
			return groupNotFound(name)
		}
		if err != nil {
			return err
		}
		desc, users, projects := old.Description, old.DefaultUsers, old.DefaultProjects
		setIf(&desc, body.Description)
		setIf(&users, body.DefaultUsers)
		setIf(&projects, body.DefaultProjects)
		if err := t.SetGroupDefaults(r.Context(), name, users, projects); err != nil {
			return err
		}
		if g, err = t.UpdateGroup(r.Context(), name, desc); err != nil {
			return err
		}
		changes := diff(field{"description", old.Description, g.Description},
			field{"default_users", old.DefaultUsers, g.DefaultUsers}, field{"default_projects", old.DefaultProjects, g.DefaultProjects})
		if len(changes) == 0 {
			return nil
		}
		return t.RecordAudit(r.Context(), actorFrom(r), "group.update", "group", g.Name, changes)
	}) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"group": g})
}

func (s *Server) handleGroupDelete(w http.ResponseWriter, r *http.Request) {
	name := strings.ToLower(strings.TrimSpace(r.PathValue("name")))
	force := r.URL.Query().Get("force") == "1" || strings.EqualFold(r.URL.Query().Get("force"), "true")
	if !s.lockSync(w) {
		return
	}
	defer s.syncMu.Unlock()
	var old *store.GroupDetail
	opened := false // the group let somebody in somewhere
	if !s.mutate(w, r, func(t *store.Store) error {
		var err error
		if old, err = t.GetGroup(r.Context(), name); errors.Is(err, store.ErrNotFound) {
			return groupNotFound(name)
		} else if err != nil {
			return err
		}
		if opened, err = groupOpens(r.Context(), t, old); err != nil {
			return err
		}
		err = t.DeleteGroup(r.Context(), name, force)
		if errors.Is(err, store.ErrGroupInUse) {
			return &apiError{status: http.StatusConflict, detail: err.Error()}
		}
		if err != nil {
			return err
		}
		return t.RecordAudit(r.Context(), actorFrom(r), "group.delete", "group", name, map[string]any{
			"force": force, "users": old.Users, "projects": old.Projects,
		})
	}) {
		return
	}
	if opened {
		s.syncSoon()
	}
	w.WriteHeader(http.StatusNoContent)
}

func groupOpens(ctx context.Context, t *store.Store, g *store.GroupDetail) (bool, error) {
	projects, err := t.ListProjects(ctx)
	if err != nil {
		return false, err
	}
	projects = slices.DeleteFunc(projects, func(p store.Project) bool { return !slices.Contains(g.Projects, p.Name) })
	if len(projects) == 0 {
		return false, nil
	}
	for _, name := range g.Users {
		u, err := t.GetUserByUsername(ctx, name)
		if err != nil {
			return false, err
		}
		if len(doors(projects, u)) > 0 {
			return true, nil
		}
	}
	return false, nil
}

func groupNotFound(name string) error {
	return &apiError{status: http.StatusNotFound, detail: fmt.Sprintf("Group %s not found.", name)}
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
	if !s.lockSync(w) {
		return
	}
	defer s.syncMu.Unlock()

	prev, err := s.store.GetLogPolicy(ctx) // syncMu keeps it from changing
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

	if !s.change(w, r, func(t *store.Store) error {
		if err := t.SetLogPolicy(ctx, next); err != nil {
			return err
		}
		changes := diff(
			field{"audit_ttl_days", prev.AuditTTLDays, next.AuditTTLDays},
			field{"audit_max_mb", prev.AuditMaxMB, next.AuditMaxMB},
			field{"log_ttl_days", prev.LogTTLDays, next.LogTTLDays},
			field{"log_max_size_mb", prev.LogMaxSizeMB, next.LogMaxSizeMB},
			field{"log_max_total_mb", prev.LogMaxTotalMB, next.LogMaxTotalMB},
			field{"caddy_access_logs", prev.CaddyAccessLogs, next.CaddyAccessLogs},
		)
		if len(changes) == 0 {
			return nil
		}
		return t.RecordAudit(ctx, actorFrom(r), "logs.policy.update", "logs", "policy", changes)
	}) {
		return
	}
	if s.logger != nil {
		s.logger.SetPolicy(logging.Policy{
			MaxSizeMB:  next.LogMaxSizeMB,
			MaxTotalMB: next.LogMaxTotalMB,
			TTLDays:    next.LogTTLDays,
		})
	}
	deleted, _ := s.store.PruneAudit(ctx, time.Now().UTC(), next.AuditTTLDays, next.AuditMaxMB)
	if deleted > 0 {
		_ = s.store.RecordAudit(ctx, actorFrom(r), "logs.prune", "logs", "prune", map[string]any{"audit_deleted": deleted})
	}
	resp, err := s.buildLogPolicyResponse(r)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	resp["audit_deleted"] = deleted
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
