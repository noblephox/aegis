package cli

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"strings"
	"syscall"
	"time"

	"golang.org/x/term"

	"github.com/noblephox/aegis/internal/daemon"
)

// minCaddyVersion is the oldest Caddy that takes the generated files and the
// daemon's calls; scripts/install.sh checks for the same one.
const minCaddyVersion = "2.10"

// Client speaks HTTP over the root-only Aegis Unix socket (`/run/aegis/aegis.sock`).
type Client struct {
	sockPath   string
	httpClient *http.Client
}

func NewClient(sockPath string) *Client {
	transport := &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", sockPath)
		},
	}
	return &Client{
		sockPath: sockPath,
		httpClient: &http.Client{
			Transport: transport,
			Timeout:   30 * time.Second,
		},
	}
}

// connError turns a failed dial into advice: the raw Go error ("dial unix
// ...: connect: no such file or directory") says nothing about what to do.
func (c *Client) connError(err error) error {
	switch {
	case errors.Is(err, os.ErrPermission) || strings.Contains(strings.ToLower(err.Error()), "permission denied"):
		return fmt.Errorf("permission denied on %s (run with sudo)", c.sockPath)
	case errors.Is(err, syscall.ENOENT), errors.Is(err, syscall.ECONNREFUSED):
		return fmt.Errorf("cannot reach the aegis daemon at %s (is aegis.service running? check: systemctl status aegis)", c.sockPath)
	case errors.Is(err, context.DeadlineExceeded), errors.Is(err, os.ErrDeadlineExceeded):
		return fmt.Errorf("the aegis daemon at %s did not answer in time", c.sockPath)
	}
	return fmt.Errorf("cannot reach the aegis daemon at %s: %w", c.sockPath, err)
}

// daemonError adds what to do to the errors that say Caddy can't be used.
func daemonError(detail string) error {
	switch {
	case strings.Contains(detail, "connect to caddy admin socket"):
		return fmt.Errorf("Aegis cannot reach Caddy. Check that caddy.service runs, is version %s or newer, and that %s has this line in its global options: admin unix/%s|0660 (%s)",
			minCaddyVersion, daemon.DefaultCaddyfilePath, daemon.DefaultCaddyAdminSock, detail)
	case strings.Contains(detail, "host not allowed"):
		return fmt.Errorf("this Caddy is too old for Aegis, which needs %s or newer (%s)", minCaddyVersion, detail)
	}
	return errors.New(detail)
}

func (c *Client) DoJSON(ctx context.Context, method, path string, reqBody any, respBody any) error {
	var bodyReader io.Reader
	if reqBody != nil {
		raw, err := json.Marshal(reqBody)
		if err != nil {
			return err
		}
		bodyReader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, "http://unix"+path, bodyReader)
	if err != nil {
		return err
	}
	if reqBody != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return c.connError(err)
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 16*1024*1024))
	if err != nil {
		return err
	}
	if resp.StatusCode >= 400 {
		var errResp struct {
			Detail string `json:"detail"`
		}
		if json.Unmarshal(raw, &errResp) == nil && errResp.Detail != "" {
			return daemonError(errResp.Detail)
		}
		return fmt.Errorf("daemon returned HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	if respBody != nil && len(bytes.TrimSpace(raw)) > 0 {
		if err := json.Unmarshal(raw, respBody); err != nil {
			return fmt.Errorf("decode response: %w", err)
		}
	}
	return nil
}

func (c *Client) DoRaw(ctx context.Context, method, path string, reqBody any) ([]byte, error) {
	var bodyReader io.Reader
	if reqBody != nil {
		raw, err := json.Marshal(reqBody)
		if err != nil {
			return nil, err
		}
		bodyReader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, "http://unix"+path, bodyReader)
	if err != nil {
		return nil, err
	}
	if reqBody != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, c.connError(err)
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 256*1024*1024))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 400 {
		var errResp struct {
			Detail string `json:"detail"`
		}
		if json.Unmarshal(raw, &errResp) == nil && errResp.Detail != "" {
			return nil, daemonError(errResp.Detail)
		}
		return nil, fmt.Errorf("daemon returned HTTP %d", resp.StatusCode)
	}
	return raw, nil
}

// secretPrompt describes an interactive secret prompt.
type secretPrompt struct {
	label   string // "New SSO password for alice"
	noun    string // "passwords" / "passphrases", for the mismatch error
	confirm bool   // ask twice
}

// readSecret reads a secret from a file (or "-" for stdin), from piped stdin
// (first line, no confirmation, for scripts), or from the terminal without echo.
func readSecret(p secretPrompt, filePath string) (string, error) {
	if filePath == "-" {
		return readSecretStdin()
	}
	if filePath != "" {
		raw, err := os.ReadFile(filePath)
		if err != nil {
			return "", err
		}
		line := strings.TrimRight(strings.SplitN(string(raw), "\n", 2)[0], "\r")
		if line == "" {
			return "", fmt.Errorf("%s is empty", filePath)
		}
		return line, nil
	}
	if !term.IsTerminal(int(os.Stdin.Fd())) {
		return readSecretStdin()
	}
	fmt.Fprintf(os.Stderr, "%s: ", p.label)
	b1, err := term.ReadPassword(int(os.Stdin.Fd()))
	fmt.Fprintln(os.Stderr)
	if err != nil {
		return "", err
	}
	s1 := string(b1)
	if s1 == "" {
		return "", errors.New("empty input")
	}
	if p.confirm {
		fmt.Fprint(os.Stderr, "Repeat to confirm: ")
		b2, err := term.ReadPassword(int(os.Stdin.Fd()))
		fmt.Fprintln(os.Stderr)
		if err != nil {
			return "", err
		}
		if s1 != string(b2) {
			return "", fmt.Errorf("%s do not match", p.noun)
		}
	}
	return s1, nil
}

func readSecretStdin() (string, error) {
	raw, err := io.ReadAll(io.LimitReader(os.Stdin, 4096))
	if err != nil {
		return "", err
	}
	line := strings.TrimRight(strings.SplitN(string(raw), "\n", 2)[0], "\r")
	if line == "" {
		return "", errors.New("no secret on stdin (pipe it in, or run in a terminal)")
	}
	return line, nil
}

func printJSON(v any) error {
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	return enc.Encode(v)
}
