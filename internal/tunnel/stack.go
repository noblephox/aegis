package tunnel

import (
	"context"
	"fmt"
	"net"
	"net/netip"
	"os"
	"time"

	"github.com/amnezia-vpn/amneziawg-go/v3/tun"
	"gvisor.dev/gvisor/pkg/buffer"
	"gvisor.dev/gvisor/pkg/tcpip"
	"gvisor.dev/gvisor/pkg/tcpip/adapters/gonet"
	"gvisor.dev/gvisor/pkg/tcpip/header"
	"gvisor.dev/gvisor/pkg/tcpip/link/channel"
	"gvisor.dev/gvisor/pkg/tcpip/network/ipv4"
	"gvisor.dev/gvisor/pkg/tcpip/stack"
	"gvisor.dev/gvisor/pkg/tcpip/transport/tcp"
)

// tcpStack is a network inside this program: the wire's packets on one side,
// TCP connections on the other. The library brings one of its own
// (tun/netstack), but closing that while a packet goes out panics, and an agent
// closes its end whenever it connects anew. It also allows no larger buffers.
type tcpStack struct {
	ep     *channel.Endpoint
	stack  *stack.Stack
	events chan tun.Event
	ctx    context.Context
	stop   context.CancelFunc
}

const bufferMax = 8 << 20 // enough for 500 Mbit/s over 130 ms

func newTCPStack(addr netip.Addr) (*tcpStack, error) {
	t := &tcpStack{
		ep: channel.New(1024, mtu, ""),
		stack: stack.New(stack.Options{
			NetworkProtocols:   []stack.NetworkProtocolFactory{ipv4.NewProtocol},
			TransportProtocols: []stack.TransportProtocolFactory{tcp.NewProtocol},
		}),
		events: make(chan tun.Event, 1),
	}
	t.ctx, t.stop = context.WithCancel(context.Background())
	sack := tcpip.TCPSACKEnabled(true)
	control := tcpip.CongestionControlOption("cubic")
	receive := tcpip.TCPReceiveBufferSizeRangeOption{Min: 4 << 10, Default: 1 << 20, Max: bufferMax}
	send := tcpip.TCPSendBufferSizeRangeOption{Min: 4 << 10, Default: 1 << 20, Max: bufferMax}
	for _, opt := range []tcpip.SettableTransportProtocolOption{&sack, &control, &receive, &send} {
		if err := t.stack.SetTransportProtocolOption(tcp.ProtocolNumber, opt); err != nil {
			return nil, fmt.Errorf("set up TCP: %v", err)
		}
	}
	if err := t.stack.CreateNIC(1, t.ep); err != nil {
		return nil, fmt.Errorf("set up the network: %v", err)
	}
	if err := t.stack.AddProtocolAddress(1, tcpip.ProtocolAddress{
		Protocol:          ipv4.ProtocolNumber,
		AddressWithPrefix: tcpip.AddrFromSlice(addr.AsSlice()).WithPrefix(),
	}, stack.AddressProperties{}); err != nil {
		return nil, fmt.Errorf("set up the network: %v", err)
	}
	t.stack.AddRoute(tcpip.Route{Destination: header.IPv4EmptySubnet, NIC: 1})
	t.events <- tun.EventUp
	return t, nil
}

func full(a netip.AddrPort) tcpip.FullAddress {
	return tcpip.FullAddress{NIC: 1, Addr: tcpip.AddrFromSlice(a.Addr().AsSlice()), Port: a.Port()}
}

func (t *tcpStack) listen(port uint16) (net.Listener, error) {
	ln, err := gonet.ListenTCP(t.stack, tcpip.FullAddress{NIC: 1, Port: port}, ipv4.ProtocolNumber)
	if err != nil {
		return nil, err
	}
	return ln, nil
}

func (t *tcpStack) dial(ctx context.Context, to netip.AddrPort) (net.Conn, error) {
	c, err := gonet.DialContextTCP(ctx, t.stack, full(to), ipv4.ProtocolNumber)
	if err != nil {
		return nil, err
	}
	return c, nil
}

// ---------- tun.Device ----------

func (t *tcpStack) Name() (string, error)    { return "aegis", nil }
func (t *tcpStack) File() *os.File           { return nil }
func (t *tcpStack) Events() <-chan tun.Event { return t.events }
func (t *tcpStack) MTU() (int, error)        { return mtu, nil }
func (t *tcpStack) BatchSize() int           { return 1 }

func (t *tcpStack) Read(bufs [][]byte, sizes []int, offset int) (int, error) {
	pkt := t.ep.ReadContext(t.ctx)
	if pkt == nil {
		return 0, os.ErrClosed
	}
	view := pkt.ToView()
	pkt.DecRef()
	defer view.Release()
	sizes[0] = copy(bufs[0][offset:], view.AsSlice())
	return 1, nil
}

func (t *tcpStack) Write(bufs [][]byte, offset int) (int, error) {
	for _, b := range bufs {
		if packet := b[offset:]; len(packet) > 0 && packet[0]>>4 == 4 {
			pkb := stack.NewPacketBuffer(stack.PacketBufferOptions{Payload: buffer.MakeWithData(packet)})
			t.ep.InjectInbound(header.IPv4ProtocolNumber, pkb)
			pkb.DecRef()
		}
	}
	return len(bufs), nil
}

func (t *tcpStack) Close() error {
	if t.ctx.Err() != nil {
		return nil
	}
	t.stop()
	close(t.events)
	// The device waits for Read, and connections still say goodbye.
	time.AfterFunc(time.Second, func() {
		t.stack.Close()
		t.ep.Close()
	})
	return nil
}
