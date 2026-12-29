//go:build !linux && !darwin

package peercred

import (
	"errors"
	"net"
)

// UID returns the user of the process at the other end of a Unix socket.
func UID(_ net.Conn) (uint32, error) {
	return 0, errors.New("SO_PEERCRED is not supported on this platform")
}
