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
	"syscall"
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

			// One that was stopped halfway is undone first.
			if err := backup.Recover(dir); err != nil {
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
				if err := confirm(yes, question+" The present data is kept in "+kept+". Everybody has to sign in again, and certificates, tokens and passwords are those of the backup: what was revoked since then works again."); err != nil {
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

			if f.asJSON {
				return printJSON(map[string]any{"domain": payload.Domain, "data_dir": dir, "restored_at": payload.CreatedAt,
					"kept_in": kept, "started": started})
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
			fmt.Println("\nOn a new server, install the modules you use again:")
			fmt.Println("  sudo aegis modules install panel")
			fmt.Println("  sudo aegis modules install sso")
			fmt.Println("  sudo aegis modules install tunnel --endpoint <address of this server>")
			fmt.Println("Servers that dialled the former address need a new command: sudo aegis servers token <server>")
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

// replaceData copies the present data to kept (when given) and restores the
// backup. backup.Restore puts the former state back if anything fails.
func replaceData(blob []byte, pass, dir, real, kept string) error {
	if kept != "" {
		if err := keepData(real, kept); err != nil {
			_ = os.RemoveAll(kept)
			return fmt.Errorf("cannot keep the present data, so nothing was changed: %w", err)
		}
	}
	if _, err := backup.Restore(blob, pass, dir); err != nil {
		if kept != "" {
			_ = os.RemoveAll(kept) // still in dir
		}
		return fmt.Errorf("nothing was changed: %w", err)
	}
	_, err := handToServiceUser(dir)
	return err
}

// keepData gives the data files in dir a second name in kept, with the same
// owners and permissions, or copies them when that is another disk.
func keepData(dir, kept string) error {
	if err := copyLike(dir, kept, func() error { return os.Mkdir(kept, 0o700) }); err != nil {
		return err
	}
	for _, src := range dataFiles(dir) {
		dst := filepath.Join(kept, filepath.Base(src))
		if os.Link(src, dst) == nil {
			continue
		}
		if err := copyLike(src, dst, func() error {
			raw, err := os.ReadFile(src)
			if err != nil {
				return err
			}
			return os.WriteFile(dst, raw, 0o600)
		}); err != nil {
			return err
		}
	}
	return nil
}

// copyLike makes dst and gives it the owner and the permissions of src.
func copyLike(src, dst string, create func() error) error {
	fi, err := os.Stat(src)
	if err != nil {
		return err
	}
	if err := create(); err != nil {
		return err
	}
	if st, ok := fi.Sys().(*syscall.Stat_t); ok && os.Geteuid() == 0 {
		if err := os.Lchown(dst, int(st.Uid), int(st.Gid)); err != nil {
			return err
		}
	}
	return os.Chmod(dst, fi.Mode().Perm())
}

func dataFiles(dir string) []string {
	var out []string
	for _, pattern := range []string{"aegis.db*", "*.key", "ca.pem"} {
		m, _ := filepath.Glob(filepath.Join(dir, pattern))
		out = append(out, m...)
	}
	return out
}

// dataChanged returns when the data in dir was last written, and false when
// there is none.
func dataChanged(dir string) (time.Time, bool) {
	var last time.Time
	for _, p := range dataFiles(dir) {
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
