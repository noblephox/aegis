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
	"unicode/utf8"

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
		Groups   listPart `json:"groups"` // left out: those that new users get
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
	groups, err := caddy.NormalizeGroups(body.Groups.items)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	enabled := true
	if body.Enabled != nil {
		enabled = *body.Enabled
	}
	note := strings.TrimSpace(body.Note)
	if utf8.RuneCountInString(note) > 500 {
		writeErr(w, http.StatusBadRequest, "note can have at most 500 characters")
		return
	}

	var u *store.User
	if !s.mutate(w, r, func(t *store.Store) error {
		if !body.Groups.named {
			if groups, err = t.DefaultGroups(r.Context(), false); err != nil {
				return err
			}
		}
		u, err = t.CreateUser(r.Context(), username, groups, enabled, note)
		if errors.Is(err, store.ErrConflict) {
			return &apiError{status: http.StatusConflict, detail: fmt.Sprintf("user %q already exists", username)}
		}
		if err != nil {
			return err
		}
		return t.RecordAudit(r.Context(), actorFrom(r), "user.create", "user", u.Username, map[string]any{
			"groups": u.Groups, "enabled": u.Enabled, "note": u.Note,
		})
	}) {
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"user": u})
}

func (s *Server) handleUserUpdate(w http.ResponseWriter, r *http.Request) {
	username := strings.ToLower(strings.TrimSpace(r.PathValue("username")))
	var body struct {
		Groups  *[]string `json:"groups"`
		Enabled *bool     `json:"enabled"`
		Note    *string   `json:"note"`
		Version *int64    `json:"version"` // of the state that was edited
	}
	if err := decodeJSON(r, &body, 16*1024); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if body.Groups != nil {
		groups, err := caddy.NormalizeGroups(*body.Groups)
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		body.Groups = &groups
	}
	if body.Note != nil {
		note := strings.TrimSpace(*body.Note)
		if utf8.RuneCountInString(note) > 500 {
			writeErr(w, http.StatusBadRequest, "note can have at most 500 characters")
			return
		}
		body.Note = &note
	}

	var before, after *store.User
	shutOut := false
	if !s.mutate(w, r, func(t *store.Store) error {
		var err error
		before, after, err = t.PatchUser(r.Context(), username, store.UserPatch{
			Groups: body.Groups, Enabled: body.Enabled, Note: body.Note, Version: body.Version,
		})
		switch {
		case errors.Is(err, store.ErrNotFound):
			return userNotFound(username)
		case errors.Is(err, store.ErrChanged):
			return changedMeanwhile("user", before)
		case err != nil:
			return err
		}
		changes := diff(
			field{"enabled", before.Enabled, after.Enabled},
			field{"groups", before.Groups, after.Groups},
			field{"note", before.Note, after.Note},
		)
		if len(changes) == 0 {
			return nil
		}
		projects, err := t.ListProjects(r.Context())
		if err != nil {
			return err
		}
		shutOut = lost(doors(projects, before), doors(projects, after))
		return t.RecordAudit(r.Context(), actorFrom(r), "user.update", "user", username, changes)
	}) {
		return
	}
	if shutOut {
		s.syncSoon()
	}
	writeJSON(w, http.StatusOK, map[string]any{"user": after})
}

func userNotFound(username string) error {
	return &apiError{status: http.StatusNotFound, detail: fmt.Sprintf("User %s not found.", username)}
}

// endAccess runs fn, which takes a way to sign in from the user in the path
// ("" is all of them), writes it to the audit log and closes the connections
// that may have been opened with it.
func (s *Server) endAccess(w http.ResponseWriter, r *http.Request, method, action, missing string, fn func(t *store.Store, u *store.User) (details any, err error)) bool {
	username := strings.ToLower(strings.TrimSpace(r.PathValue("username")))
	open := false
	ok := s.mutate(w, r, func(t *store.Store) error {
		u, err := t.GetUserByUsername(r.Context(), username)
		if errors.Is(err, store.ErrNotFound) {
			return userNotFound(username)
		}
		if err != nil {
			return err
		}
		if open, err = hasDoor(r.Context(), t, u, method); err != nil {
			return err
		}
		details, err := fn(t, u)
		if errors.Is(err, store.ErrNotFound) {
			return &apiError{status: http.StatusNotFound, detail: missing}
		}
		if err != nil {
			return err
		}
		return t.RecordAudit(r.Context(), actorFrom(r), action, "user", username, details)
	})
	if ok && open {
		s.syncSoon()
	}
	return ok
}

func (s *Server) handleUserDelete(w http.ResponseWriter, r *http.Request) {
	if s.endAccess(w, r, "", "user.delete", "", func(t *store.Store, u *store.User) (any, error) {
		return map[string]any{"groups": u.Groups}, t.DeleteUser(r.Context(), u.Username)
	}) {
		w.WriteHeader(http.StatusNoContent)
	}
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

	if !s.lockSync(w) {
		return
	}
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

	action := "user.mtls.issue"
	if replace {
		action = "user.mtls.rotate"
	}
	open := false // with the certificate that is replaced
	if !s.mutate(w, r, func(t *store.Store) error {
		// As they are now: this may have waited for another change.
		u, err := t.GetUserByUsername(ctx, username)
		if errors.Is(err, store.ErrNotFound) {
			return &apiError{status: http.StatusNotFound, detail: fmt.Sprintf("User %s not found.", username)}
		} else if err != nil {
			return err
		}
		if open, err = hasDoor(ctx, t, u, "mtls"); err != nil {
			return err
		}
		err = t.SetUserMTLS(ctx, u.ID, activeCA.ID, issued.Serial, issued.Fingerprint, string(issued.CertPEM), issued.NotBefore, issued.NotAfter, replace)
		if errors.Is(err, store.ErrConflict) {
			return &apiError{status: http.StatusConflict, detail: "User already has an active mTLS certificate."}
		}
		if err != nil {
			return err
		}
		return t.RecordAudit(ctx, actorFrom(r), action, "user", u.Username, map[string]any{
			"serial": issued.Serial, "not_after": issued.NotAfter,
		})
	}) {
		return
	}
	if open {
		s.syncSoon()
	}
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
	if s.endAccess(w, r, "mtls", "user.mtls.revoke", "User does not have an active mTLS certificate.", func(t *store.Store, u *store.User) (any, error) {
		return nil, t.DeleteUserMTLS(r.Context(), u.ID)
	}) {
		w.WriteHeader(http.StatusNoContent)
	}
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
		ExpiresDays *int    `json:"expires_days"` // 0: never; left out when rotating: as long as before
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

	if body.ExpiresDays != nil && *body.ExpiresDays < 0 {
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
	} else if body.ExpiresDays != nil && *body.ExpiresDays > 0 {
		if *body.ExpiresDays > 3650 {
			writeErr(w, http.StatusBadRequest, "token expiry must be at most 3650 days")
			return
		}
		t := time.Now().UTC().Add(time.Duration(*body.ExpiresDays) * 24 * time.Hour)
		expiresAt = &t
	}

	action := "user.token.issue"
	if replace {
		action = "user.token.rotate"
	}
	open := false // with the token that is replaced
	if !s.mutate(w, r, func(t *store.Store) error {
		// As they are now: this may have waited for another change.
		u, err := t.GetUserByUsername(ctx, username)
		if errors.Is(err, store.ErrNotFound) {
			return &apiError{status: http.StatusNotFound, detail: fmt.Sprintf("User %s not found.", username)}
		} else if err != nil {
			return err
		}
		if open, err = hasDoor(ctx, t, u, "token"); err != nil {
			return err
		}
		if replace && body.ExpiresAt == nil && body.ExpiresDays == nil && u.Token != nil && u.Token.ExpiresAt != nil {
			at := time.Now().UTC().Add(max(u.Token.ExpiresAt.Sub(u.Token.IssuedAt), 24*time.Hour)) // as long as the one before
			expiresAt = &at
		}
		expires := "never"
		if expiresAt != nil {
			expires = expiresAt.Format(time.RFC3339)
		}
		err = t.SetUserToken(ctx, u.ID, prefix, hashHex, expiresAt, replace)
		if errors.Is(err, store.ErrConflict) {
			return &apiError{status: http.StatusConflict, detail: "Token conflict (already exists)."}
		}
		if err != nil {
			return err
		}
		return t.RecordAudit(ctx, actorFrom(r), action, "user", u.Username, map[string]any{"prefix": prefix, "expires_at": expires})
	}) {
		return
	}
	if open {
		s.syncSoon()
	}
	updated, _ := s.store.GetUserByUsername(ctx, u.Username)
	writeJSON(w, http.StatusCreated, map[string]any{
		"user":       updated,
		"token":      plaintext,
		"prefix":     prefix,
		"expires_at": expiresAt,
	})
}

func (s *Server) handleUserTokenRevoke(w http.ResponseWriter, r *http.Request) {
	if s.endAccess(w, r, "token", "user.token.revoke", "User does not have an active token.", func(t *store.Store, u *store.User) (any, error) {
		return nil, t.DeleteUserToken(r.Context(), u.ID)
	}) {
		w.WriteHeader(http.StatusNoContent)
	}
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
	open := false // with the password that is replaced
	if !s.mutate(w, r, func(t *store.Store) error {
		// As they are now: hashing takes a while.
		u, err := t.GetUserByUsername(ctx, username)
		if errors.Is(err, store.ErrNotFound) {
			return &apiError{status: http.StatusNotFound, detail: fmt.Sprintf("User %s not found.", username)}
		} else if err != nil {
			return err
		}
		if open, err = hasDoor(ctx, t, u, "sso"); err != nil {
			return err
		}
		if err := t.SetUserSSO(ctx, u.ID, hash); err != nil {
			return err
		}
		return t.RecordAudit(ctx, actorFrom(r), "user.sso.set_password", "user", u.Username, nil)
	}) {
		return
	}
	if open {
		s.syncSoon()
	}
	updated, _ := s.store.GetUserByUsername(ctx, u.Username)
	writeJSON(w, http.StatusOK, map[string]any{"user": updated})
}

func (s *Server) handleUserSSODelete(w http.ResponseWriter, r *http.Request) {
	if s.endAccess(w, r, "sso", "user.sso.disable", "User does not have SSO enabled.", func(t *store.Store, u *store.User) (any, error) {
		return nil, t.DeleteUserSSO(r.Context(), u.ID)
	}) {
		w.WriteHeader(http.StatusNoContent)
	}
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
	username := strings.ToLower(strings.TrimSpace(r.PathValue("username")))
	var revoked int64
	open := false
	if !s.mutate(w, r, func(t *store.Store) error {
		u, err := t.GetUserByUsername(r.Context(), username)
		if errors.Is(err, store.ErrNotFound) {
			return userNotFound(username)
		}
		if err != nil {
			return err
		}
		if open, err = hasDoor(r.Context(), t, u, "sso"); err != nil {
			return err
		}
		if revoked, err = t.DeleteUserSSOSessions(r.Context(), u.ID); err != nil {
			return err
		}
		return t.RecordAudit(r.Context(), actorFrom(r), "user.sso.logout", "user", username, map[string]any{"revoked": revoked})
	}) {
		return
	}
	if open && revoked > 0 {
		s.syncSoon()
	}
	writeJSON(w, http.StatusOK, map[string]any{"revoked": revoked})
}
