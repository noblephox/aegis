package api

import (
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/noblephox/aegis/internal/auth"
	"github.com/noblephox/aegis/internal/ca"
	"github.com/noblephox/aegis/internal/caddy"
	"github.com/noblephox/aegis/internal/store"
)

func (s *Server) handleUsersList(w http.ResponseWriter, r *http.Request) {
	users, err := s.store.ListUsers(r.Context())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"users": users})
}

func (s *Server) handleUserGet(w http.ResponseWriter, r *http.Request) {
	username := strings.ToLower(strings.TrimSpace(r.PathValue("username")))
	u, err := s.store.GetUserByUsername(r.Context(), username)
	if errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, fmt.Sprintf("User %s not found.", username))
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	sessions, _ := s.store.ListUserSSOSessions(r.Context(), u.ID)
	writeJSON(w, http.StatusOK, map[string]any{"user": u, "sessions": sessions})
}

func (s *Server) handleUserCreate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Username string   `json:"username"`
		Groups   []string `json:"groups"`
		Enabled  *bool    `json:"enabled"`
		Note     string   `json:"note"`
	}
	if err := decodeJSON(r, &body, 16*1024); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	username, err := caddy.ValidateUsername(body.Username)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	groups, err := caddy.NormalizeGroups(body.Groups)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	enabled := true
	if body.Enabled != nil {
		enabled = *body.Enabled
	}
	note := strings.TrimSpace(body.Note)
	if len(note) > 500 {
		writeErr(w, http.StatusBadRequest, "note must be <= 500 characters")
		return
	}

	u, err := s.store.CreateUser(r.Context(), username, groups, enabled, note)
	if errors.Is(err, store.ErrConflict) {
		writeErr(w, http.StatusConflict, fmt.Sprintf("user %q already exists", username))
		return
	}
	if errors.Is(err, store.ErrGroupNotFound) {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	_ = s.store.RecordAudit(r.Context(), actorFrom(r), "user.create", "user", u.Username, map[string]any{"groups": u.Groups})
	writeJSON(w, http.StatusCreated, map[string]any{"user": u})
}

func (s *Server) handleUserUpdate(w http.ResponseWriter, r *http.Request) {
	username := strings.ToLower(strings.TrimSpace(r.PathValue("username")))
	existing, err := s.store.GetUserByUsername(r.Context(), username)
	if errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, fmt.Sprintf("User %s not found.", username))
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}

	var body struct {
		Groups  *[]string `json:"groups"`
		Enabled *bool     `json:"enabled"`
		Note    *string   `json:"note"`
	}
	if err := decodeJSON(r, &body, 16*1024); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}

	groups := existing.Groups
	if body.Groups != nil {
		groups, err = caddy.NormalizeGroups(*body.Groups)
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
	}
	enabled := existing.Enabled
	if body.Enabled != nil {
		enabled = *body.Enabled
	}
	note := existing.Note
	if body.Note != nil {
		note = strings.TrimSpace(*body.Note)
		if len(note) > 500 {
			writeErr(w, http.StatusBadRequest, "note must be <= 500 characters")
			return
		}
	}

	u, err := s.store.UpdateUser(r.Context(), username, groups, enabled, note)
	if errors.Is(err, store.ErrGroupNotFound) {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	_ = s.store.RecordAudit(r.Context(), actorFrom(r), "user.update", "user", u.Username, map[string]any{"groups": u.Groups, "enabled": u.Enabled})
	writeJSON(w, http.StatusOK, map[string]any{"user": u})
}

func (s *Server) handleUserDelete(w http.ResponseWriter, r *http.Request) {
	username := strings.ToLower(strings.TrimSpace(r.PathValue("username")))
	if err := s.store.DeleteUser(r.Context(), username); errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, fmt.Sprintf("User %s not found.", username))
		return
	} else if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	_ = s.store.RecordAudit(r.Context(), actorFrom(r), "user.delete", "user", username, nil)
	w.WriteHeader(http.StatusNoContent)
}

// ---------- User mTLS (0..1) ----------

func (s *Server) handleUserMTLSIssue(w http.ResponseWriter, r *http.Request) {
	s.issueOrRotateMTLS(w, r, false)
}

func (s *Server) handleUserMTLSRotate(w http.ResponseWriter, r *http.Request) {
	s.issueOrRotateMTLS(w, r, true)
}

func (s *Server) issueOrRotateMTLS(w http.ResponseWriter, r *http.Request, replace bool) {
	ctx := r.Context()
	username := strings.ToLower(strings.TrimSpace(r.PathValue("username")))
	u, err := s.store.GetUserByUsername(ctx, username)
	if errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, fmt.Sprintf("User %s not found.", username))
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if !replace && u.MTLS != nil {
		writeErr(w, http.StatusConflict, "User already has an active mTLS certificate; use rotate or revoke first.")
		return
	}

	var body struct {
		Days         int     `json:"days"`
		P12Password  *string `json:"p12_password"`
		Passwordless bool    `json:"passwordless"`
	}
	if err := decodeJSON(r, &body, 8*1024); err != nil && !errors.Is(err, io.EOF) {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if body.Days < 0 {
		writeErr(w, http.StatusBadRequest, "days must be >= 0")
		return
	}

	s.syncMu.Lock()
	defer s.syncMu.Unlock()

	activeCA, err := s.store.GetActiveCA(ctx)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "Active Root CA not found.")
		return
	}
	caKeyPEM, err := os.ReadFile(activeCA.KeyPath)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "Failed to read active Root CA private key.")
		return
	}

	var p12PassPtr *string
	if body.Passwordless {
		empty := ""
		p12PassPtr = &empty
	} else if body.P12Password != nil {
		p12PassPtr = body.P12Password
	}

	domain, _ := s.store.GetDomain(ctx)
	issued, err := ca.IssueClientCert([]byte(activeCA.CertPEM), caKeyPEM, domain, u.Username, body.Days, p12PassPtr, time.Now().UTC())
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}

	if err := s.store.SetUserMTLS(ctx, u.ID, activeCA.ID, issued.Serial, issued.Fingerprint, string(issued.CertPEM), issued.NotBefore, issued.NotAfter, replace); err != nil {
		if errors.Is(err, store.ErrConflict) {
			writeErr(w, http.StatusConflict, "User already has an active mTLS certificate.")
			return
		}
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}

	action := "user.mtls.issue"
	if replace {
		action = "user.mtls.rotate"
	}
	_ = s.store.RecordAudit(ctx, actorFrom(r), action, "user", u.Username, map[string]any{
		"serial": issued.Serial, "not_after": issued.NotAfter,
	})
	updated, _ := s.store.GetUserByUsername(ctx, u.Username)
	writeJSON(w, http.StatusCreated, map[string]any{
		"user":         updated,
		"serial":       issued.Serial,
		"fingerprint":  issued.Fingerprint,
		"not_before":   issued.NotBefore,
		"not_after":    issued.NotAfter,
		"cert_pem":     string(issued.CertPEM),
		"key_pem":      string(issued.KeyPEM),
		"ca_pem":       activeCA.CertPEM,
		"p12_base64":   base64.StdEncoding.EncodeToString(issued.P12Bytes),
		"p12_password": issued.P12Password,
	})
}

func (s *Server) handleUserMTLSRevoke(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	username := strings.ToLower(strings.TrimSpace(r.PathValue("username")))
	u, err := s.store.GetUserByUsername(ctx, username)
	if errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, fmt.Sprintf("User %s not found.", username))
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if err := s.store.DeleteUserMTLS(ctx, u.ID); errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, "User does not have an active mTLS certificate.")
		return
	} else if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	_ = s.store.RecordAudit(ctx, actorFrom(r), "user.mtls.revoke", "user", u.Username, nil)
	w.WriteHeader(http.StatusNoContent)
}

// ---------- User Token (0..1) ----------

func (s *Server) handleUserTokenIssue(w http.ResponseWriter, r *http.Request) {
	s.issueOrRotateToken(w, r, false)
}

func (s *Server) handleUserTokenRotate(w http.ResponseWriter, r *http.Request) {
	s.issueOrRotateToken(w, r, true)
}

func (s *Server) issueOrRotateToken(w http.ResponseWriter, r *http.Request, replace bool) {
	ctx := r.Context()
	username := strings.ToLower(strings.TrimSpace(r.PathValue("username")))
	u, err := s.store.GetUserByUsername(ctx, username)
	if errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, fmt.Sprintf("User %s not found.", username))
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if !replace && u.Token != nil {
		writeErr(w, http.StatusConflict, "User already has an active token; use rotate or revoke first.")
		return
	}

	var body struct {
		CustomToken string  `json:"custom_token"`
		ExpiresAt   *string `json:"expires_at"`
		ExpiresDays int     `json:"expires_days"`
	}
	if err := decodeJSON(r, &body, 8*1024); err != nil && !errors.Is(err, io.EOF) {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}

	var plaintext, prefix, hashHex string
	if strings.TrimSpace(body.CustomToken) != "" {
		plaintext, prefix, hashHex, err = auth.ValidateCustomToken(body.CustomToken)
	} else {
		plaintext, prefix, hashHex, err = auth.GenerateToken()
	}
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}

	if body.ExpiresDays < 0 {
		writeErr(w, http.StatusBadRequest, "expires_days must be >= 0")
		return
	}

	var expiresAt *time.Time
	if body.ExpiresAt != nil && strings.TrimSpace(*body.ExpiresAt) != "" {
		t, pErr := time.Parse(time.RFC3339, strings.TrimSpace(*body.ExpiresAt))
		if pErr != nil {
			writeErr(w, http.StatusBadRequest, "token expiry must be an RFC3339 timestamp")
			return
		}
		if !t.After(time.Now().UTC()) {
			writeErr(w, http.StatusBadRequest, "token expiry must be in the future")
			return
		}
		expiresAt = &t
	} else if body.ExpiresDays > 0 {
		if body.ExpiresDays > 3650 {
			writeErr(w, http.StatusBadRequest, "token expiry must be at most 3650 days")
			return
		}
		t := time.Now().UTC().Add(time.Duration(body.ExpiresDays) * 24 * time.Hour)
		expiresAt = &t
	}

	if err := s.store.SetUserToken(ctx, u.ID, prefix, hashHex, expiresAt, replace); err != nil {
		if errors.Is(err, store.ErrConflict) {
			writeErr(w, http.StatusConflict, "Token conflict (already exists).")
			return
		}
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}

	action := "user.token.issue"
	if replace {
		action = "user.token.rotate"
	}
	_ = s.store.RecordAudit(ctx, actorFrom(r), action, "user", u.Username, map[string]any{"prefix": prefix})
	updated, _ := s.store.GetUserByUsername(ctx, u.Username)
	writeJSON(w, http.StatusCreated, map[string]any{
		"user":       updated,
		"token":      plaintext,
		"prefix":     prefix,
		"expires_at": expiresAt,
	})
}

func (s *Server) handleUserTokenRevoke(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	username := strings.ToLower(strings.TrimSpace(r.PathValue("username")))
	u, err := s.store.GetUserByUsername(ctx, username)
	if errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, fmt.Sprintf("User %s not found.", username))
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if err := s.store.DeleteUserToken(ctx, u.ID); errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, "User does not have an active token.")
		return
	} else if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	_ = s.store.RecordAudit(ctx, actorFrom(r), "user.token.revoke", "user", u.Username, nil)
	w.WriteHeader(http.StatusNoContent)
}

// ---------- User SSO (0..1) & Sessions ----------

func (s *Server) handleUserSSOSet(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	username := strings.ToLower(strings.TrimSpace(r.PathValue("username")))
	u, err := s.store.GetUserByUsername(ctx, username)
	if errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, fmt.Sprintf("User %s not found.", username))
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}

	var body struct {
		Password string `json:"password"`
	}
	if err := decodeJSON(r, &body, 8*1024); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	hash, err := auth.HashPassword(body.Password)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := s.store.SetUserSSO(ctx, u.ID, hash); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	_ = s.store.RecordAudit(ctx, actorFrom(r), "user.sso.set_password", "user", u.Username, nil)
	updated, _ := s.store.GetUserByUsername(ctx, u.Username)
	writeJSON(w, http.StatusOK, map[string]any{"user": updated})
}

func (s *Server) handleUserSSODelete(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	username := strings.ToLower(strings.TrimSpace(r.PathValue("username")))
	u, err := s.store.GetUserByUsername(ctx, username)
	if errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, fmt.Sprintf("User %s not found.", username))
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if err := s.store.DeleteUserSSO(ctx, u.ID); errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, "User does not have SSO enabled.")
		return
	} else if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	_ = s.store.RecordAudit(ctx, actorFrom(r), "user.sso.disable", "user", u.Username, nil)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleUserSessionsList(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	username := strings.ToLower(strings.TrimSpace(r.PathValue("username")))
	u, err := s.store.GetUserByUsername(ctx, username)
	if errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, fmt.Sprintf("User %s not found.", username))
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	sessions, err := s.store.ListUserSSOSessions(ctx, u.ID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"sessions": sessions})
}

func (s *Server) handleUserSessionsRevoke(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	username := strings.ToLower(strings.TrimSpace(r.PathValue("username")))
	u, err := s.store.GetUserByUsername(ctx, username)
	if errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, fmt.Sprintf("User %s not found.", username))
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	revoked, err := s.store.DeleteUserSSOSessions(ctx, u.ID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	_ = s.store.RecordAudit(ctx, actorFrom(r), "user.sso.logout", "user", u.Username, map[string]any{"revoked": revoked})
	writeJSON(w, http.StatusOK, map[string]any{"revoked": revoked})
}
