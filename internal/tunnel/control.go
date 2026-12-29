package tunnel

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"path/filepath"
	"reflect"
	"strings"
	"time"
)

// Control is the daemon's side of the hub's socket.
type Control struct{ http *http.Client }

func NewControl(dir string) *Control {
	return &Control{&http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", filepath.Join(dir, ControlSocket))
		},
	}}}
}

func (c *Control) call(ctx context.Context, method, path string, body, result any) error {
	raw, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, method, "http://hub"+path, bytes.NewReader(raw))
	if err != nil {
		return err
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		text, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return errors.New(strings.TrimSpace(string(text)))
	}
	if result == nil {
		return nil
	}
	return json.NewDecoder(resp.Body).Decode(result)
}

func (c *Control) State(ctx context.Context) (State, error) {
	var st State
	err := c.call(ctx, http.MethodGet, "/state", nil, &st)
	return st, err
}

func (c *Control) Apply(ctx context.Context, cfg Config) error {
	return c.call(ctx, http.MethodPut, "/config", cfg, nil)
}

// Same compares two configs; an empty list is as good as none.
func (c Config) Same(d Config) bool {
	if len(c.Peers)+len(d.Peers) == 0 {
		c.Peers, d.Peers = nil, nil
	}
	if len(c.Routes)+len(d.Routes) == 0 {
		c.Routes, d.Routes = nil, nil
	}
	return reflect.DeepEqual(c, d)
}
