package cli

import (
	"os"
	"os/exec"
	"path/filepath"
	"syscall"

	"github.com/spf13/cobra"
)

// The full-screen app is a program of its own, aegis-ui (tui/ in this repo).
// It uses the same API over the same socket, and runs this program for
// modules. Without it, `aegis` opens the plain menus.

const uiProgram = "aegis-ui"

// findUI looks next to this program first, so both are of the same version.
func findUI() string {
	if self, err := os.Executable(); err == nil {
		if real, err := filepath.EvalSymlinks(self); err == nil {
			self = real
		}
		if p := filepath.Join(filepath.Dir(self), uiProgram); isProgram(p) {
			return p
		}
	}
	p, _ := exec.LookPath(uiProgram)
	return p
}

func isProgram(path string) bool {
	fi, err := os.Stat(path)
	return err == nil && fi.Mode().IsRegular() && fi.Mode()&0o111 != 0
}

// wantsPlain: a terminal that can't draw, or somebody who can't see drawing.
func wantsPlain() bool {
	return os.Getenv("TERM") == "dumb" || os.Getenv("AEGIS_ACCESSIBLE") != ""
}

// openUI replaces this process with the app. It returns only on failure.
func openUI(f *appFlags, path string) error {
	env := os.Environ()
	if self, err := os.Executable(); err == nil {
		env = append(env, "AEGIS_BIN="+self)
	}
	return syscall.Exec(path, []string{uiProgram, "--socket", f.socket}, env)
}

func newMenuCmd(f *appFlags) *cobra.Command {
	return &cobra.Command{
		Use:         "menu",
		Short:       "Open the plain menus instead of the full-screen app",
		Annotations: map[string]string{annoNoJSON: "1"},
		RunE: func(cmd *cobra.Command, _ []string) error {
			if !canMenu(f) {
				return cmd.Help()
			}
			return mainMenu(cmd, f)
		},
	}
}
