//go:build !linux && !darwin

package api

import (
	"errors"
	"net"
)

func peerUIDFromConn(_ net.Conn) (uint32, error) {
	return 0, errors.New("SO_PEERCRED is not supported on this platform")
}
