//go:build darwin

package peercred

import (
	"errors"
	"net"

	"golang.org/x/sys/unix"
)

// UID returns the user of the process at the other end of a Unix socket.
func UID(conn net.Conn) (uint32, error) {
	uc, ok := conn.(*net.UnixConn)
	if !ok {
		return 0, errors.New("not a unix socket connection")
	}
	raw, err := uc.SyscallConn()
	if err != nil {
		return 0, err
	}
	var (
		uid   uint32
		scErr error
	)
	if err := raw.Control(func(fd uintptr) {
		cred, err := unix.GetsockoptXucred(int(fd), unix.SOL_LOCAL, unix.LOCAL_PEERCRED)
		if err != nil {
			scErr = err
			return
		}
		uid = cred.Uid
	}); err != nil {
		return 0, err
	}
	if scErr != nil {
		return 0, scErr
	}
	return uid, nil
}
