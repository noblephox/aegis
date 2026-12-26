package cli

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/spf13/cobra"

	"github.com/noblephox/aegis/internal/backup"
	"github.com/noblephox/aegis/internal/daemon"
)

func newRestoreCmd(f *appFlags) *cobra.Command {
	var dataDir, passFile string
	var yes, noStart bool
	cmd := &cobra.Command{
		Use:   "restore <backup-file>",
		Short: "Replace this server's data with an encrypted backup (stop aegis first)",
		Long: `Puts the database and the CA of a backup in place of the present ones, then
starts aegis.service. The present data is not deleted: it is kept in a dated
folder beside the data directory.

On a new server, install Aegis and restore; no init is needed before it.`,
		Example:     "  sudo systemctl stop aegis\n  sudo aegis restore aegis-backup.enc",
		Annotations: map[string]string{annoNoDaemon: "1"},
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx := cmd.Context()
			dir, err := filepath.Abs(dataDir)
			if err != nil {
				return err
			}
			if inUse(ctx, dir) {
				return errAegisRuns
			}
			blob, err := os.ReadFile(args[0])
			if err != nil {
				return err
			}
			pass, err := readSecret(secretPrompt{label: "Backup passphrase", noun: "passphrases"}, passFile)
			if err != nil {
				return err
			}
			payload, err := backup.Decrypt(blob, pass)
			if err != nil {
				return err
			}

			real := dir
			if r, err := filepath.EvalSymlinks(dir); err == nil {
				real = r // a link to another disk stays one
			}
			kept := ""
			if changed, ok := dataChanged(dir); ok {
				kept = fmt.Sprintf("%s-before-restore-%s", real, time.Now().UTC().Format("20060102-150405"))
				question := fmt.Sprintf("Replace the data of %s (last changed %s) with the backup of %s (made %s)?",
					orDash(existingDomain(dir)), fmtTime(changed), orDash(payload.Domain), fmtTime(payload.CreatedAt))
				if !yes && !stdinIsTerminal() {
					return fmt.Errorf("%s Nothing was changed; pass --yes to do it", question)
				}
				if err := confirm(yes, question+" The present data is kept in "+kept+"."); err != nil {
					return err
				}
				if inUse(ctx, dir) { // started while the question was open
					return errAegisRuns
				}
			}
			if err := replaceData(blob, pass, dir, real, kept); err != nil {
				return err
			}

			started := false
			if dir == daemon.DefaultDataDir && !noStart {
				if started, err = startAegis(ctx); err != nil {
					return fmt.Errorf("the backup is restored, but %w", err)
				}
			}
			// Caddy reads ca.pem only when it loads its config.
			reloaded := started && exec.Command("systemctl", "reload", "caddy.service").Run() == nil

			if f.asJSON {
				return printJSON(map[string]any{"domain": payload.Domain, "data_dir": dir, "restored_at": payload.CreatedAt,
					"kept_in": kept, "started": started, "caddy_reloaded": reloaded})
			}
			fmt.Printf("Restored the backup of %s (made %s) into %s\n", payload.Domain, fmtTime(payload.CreatedAt), dir)
			if kept != "" {
				fmt.Printf("  Former data:  kept in %s (it holds a CA key; delete it when you are sure)\n", kept)
			}
			if started {
				fmt.Println("  Service:      aegis.service running, also after a reboot")
			} else {
				fmt.Println("\nStart it: sudo systemctl enable --now aegis")
			}
			if !reloaded {
				fmt.Println("Then let Caddy read the restored CA: sudo systemctl reload caddy")
			}
			fmt.Println("\nOn a new server, write the .env of the parts you use again:")
			fmt.Println("  sudo aegis init webpanel")
			fmt.Println("  sudo aegis init sso")
			return nil
		},
	}
	cmd.Flags().StringVar(&dataDir, "data-dir", envOr("AEGIS_DATA_DIR", daemon.DefaultDataDir), "Data directory to restore into")
	cmd.Flags().StringVar(&passFile, "passphrase-file", "", "Read the passphrase from this file (use - for stdin)")
	cmd.Flags().BoolVar(&noStart, "no-start", false, "Don't start aegis.service")
	addYesFlag(cmd, &yes)
	return cmd
}

var errAegisRuns = errors.New("aegis is running; stop it first: sudo systemctl stop aegis")

// replaceData moves the data directory (real: dir with links followed) to kept,
// when given, and restores the backup into a new one. If that fails, the former
// data is back in its place.
func replaceData(blob []byte, pass, dir, real, kept string) error {
	if kept != "" {
		if err := os.Rename(real, kept); err != nil {
			return fmt.Errorf("cannot move the present data aside, so nothing was changed: %w. Move the files in %s elsewhere yourself, then run this again", err, dir)
		}
		if err := os.Mkdir(real, 0o710); err != nil {
			return errors.Join(err, os.Rename(kept, real))
		}
	}
	_, err := backup.Restore(blob, pass, dir)
	if err == nil {
		_, err = handToServiceUser(dir)
	}
	if err != nil && kept != "" {
		_ = os.RemoveAll(real) // only what this run has written
		if back := os.Rename(kept, real); back != nil {
			return fmt.Errorf("%w; the former data is in %s", err, kept)
		}
		return fmt.Errorf("nothing was changed: %w", err)
	}
	return err
}

// dataChanged returns when the data in dir was last written, and false when
// there is none.
func dataChanged(dir string) (time.Time, bool) {
	var last time.Time
	files, _ := filepath.Glob(filepath.Join(dir, "aegis.db*"))
	keys, _ := filepath.Glob(filepath.Join(dir, "*.key"))
	for _, p := range append(files, keys...) {
		if fi, err := os.Stat(p); err == nil && fi.ModTime().After(last) {
			last = fi.ModTime()
		}
	}
	return last, !last.IsZero()
}

// inUse reports whether a daemon works on dir: the service (also while systemd
// is starting it again), or any process that has its database open.
func inUse(ctx context.Context, dir string) bool {
	if dir == daemon.DefaultDataDir {
		if NewClient(defaultSocket()).DoJSON(ctx, http.MethodGet, "/api/v1/status", nil, nil) == nil {
			return true
		}
		out, err := exec.Command("systemctl", "show", "-p", "ActiveState", "--value", "aegis.service").Output()
		if s := strings.TrimSpace(string(out)); err == nil && s != "" && s != "inactive" && s != "failed" {
			return true
		}
	}
	db, err := os.Stat(filepath.Join(dir, "aegis.db"))
	if err != nil {
		return false
	}
	self := fmt.Sprintf("/proc/%d/", os.Getpid())
	fds, _ := filepath.Glob("/proc/[0-9]*/fd/*")
	for _, fd := range fds {
		if strings.HasPrefix(fd, self) {
			continue
		}
		if fi, err := os.Stat(fd); err == nil && os.SameFile(fi, db) {
			return true
		}
	}
	return false
}
