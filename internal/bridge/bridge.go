// Package bridge implements the local WebSocket bridge between MCP server
// sessions and the Figma plugin windows running inside Figma Desktop.
//
// Exactly one bridge owner exists per machine: the first MCP session to bind
// the bridge port. It accepts every plugin connection (one per open Figma
// file, on /ws) and every other MCP session (peers, on /peer), and routes
// each tool call to the right file's plugin. See Router for the election.
package bridge

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

// ErrNotConnected is returned by calls when no Figma plugin is connected.
var ErrNotConnected = errors.New(
	"no Figma plugin is connected. In Figma Desktop, open your design file, " +
		"run Plugins → Development → Figma MCP Console, and keep its window open. " +
		"Run it in every file you want to work with")

// Request is sent from the bridge owner to a Figma plugin.
type Request struct {
	ID      string          `json:"id"`
	Command string          `json:"command"`
	Params  json.RawMessage `json:"params,omitempty"`
}

// Response is sent from a Figma plugin back to the bridge owner.
type Response struct {
	ID     string          `json:"id"`
	Result json.RawMessage `json:"result,omitempty"`
	Error  string          `json:"error,omitempty"`
}

// FileInfo identifies one connected Figma file (one plugin window).
type FileInfo struct {
	Key  string `json:"key,omitempty"`
	Name string `json:"name"`
	// ReadOnly mirrors the plugin window's switch: while set, the plugin
	// refuses every command that would change the file.
	ReadOnly bool `json:"read_only"`
	// DiagramType is the type the user picked in the plugin's Diagram style
	// tab, empty when they picked none: what create_diagram should draw when
	// the request itself names no type.
	DiagramType string `json:"diagram_type,omitempty"`
	// Protocol is the plugin build's wire protocol. Plugins before 0.6.0 do
	// not send it, which reads as 0: older than any server.
	Protocol int `json:"protocol,omitempty"`
}

// pluginFrame is anything a plugin may send: a command response, or a
// register frame announcing which file the plugin runs in.
type pluginFrame struct {
	ID       string          `json:"id"`
	Result   json.RawMessage `json:"result"`
	Error    string          `json:"error"`
	Register *FileInfo       `json:"register"`
	// Checkpoint is a request the plugin window makes of the server (its
	// checkpoint buttons), answered with a checkpointResult frame.
	Checkpoint json.RawMessage `json:"checkpoint"`
}

// PluginHook answers a request made by a plugin window. call runs a command
// in that same window, e.g. to read the node the request is about.
type PluginHook func(ctx context.Context, file FileInfo, req json.RawMessage,
	call func(command string, params any) (json.RawMessage, error)) any

// ProtocolVersion is the plugin↔server wire-protocol version. The plugin
// (ui.html) carries a matching constant and warns in its status line when the
// two differ, so a stale plugin imported into Figma running against a newer
// server is diagnosed up front instead of failing later with a cryptic
// "unknown command". Bump it on any breaking change to the command set or
// message shape the plugin must understand.
const ProtocolVersion = 7

// Keepalive tuning for plugin connections. A dead Figma window (asleep,
// crashed tab, sleeping machine) may never send a TCP FIN, so the owner
// pings each plugin and drops it the moment a ping goes unanswered rather
// than letting every call to it stall until the per-call timeout.
const (
	pingInterval = 15 * time.Second
	pingTimeout  = 10 * time.Second
	busyGrace    = 60 * time.Second // how long a busy plugin may stay silent before it is pinged anyway
)

// maxMessageSize accommodates large base64 screenshot payloads; the
// coder/websocket default of 32 KiB would kill the connection.
const maxMessageSize = 50 << 20

// DefaultTimeout applies to ordinary tool calls; slow operations like
// screenshot export pass a larger timeout.
const DefaultTimeout = 15 * time.Second

// hookTimeout bounds a command a plugin window's own request runs back in it:
// drawing a whole web page there takes longer than any single tool call.
const hookTimeout = 10 * time.Minute // ten pages at four widths are drawn in one go

// maxPeerTimeout bounds the timeout a peer may request from the owner.
const maxPeerTimeout = 10 * time.Minute

// cmdListFiles is the peer-protocol pseudo-command answered by the owner
// itself instead of being forwarded to a plugin.
const cmdListFiles = "_list_files"

// pluginConn is one attached plugin window.
type pluginConn struct {
	id       uint64
	c        *websocket.Conn
	writeMu  sync.Mutex
	mu       sync.Mutex
	info     FileInfo
	lastRead time.Time
	// turn serializes commands to this window. The plugin's onmessage is async
	// and does not queue, so two sessions driving one file interleave at every
	// await: one resolves node handles while the other deletes those nodes.
	// Capacity 1 is a lock that still honours ctx.
	turn    chan struct{}
	waiting atomic.Int32
}

// maxQueueWait bounds how long a call waits for its turn, not how long it runs.
const maxQueueWait = 5 * time.Minute

// acquire takes this window's turn, or reports that the command never ran.
func (pc *pluginConn) acquire(ctx context.Context, command string) error {
	select {
	case pc.turn <- struct{}{}:
		return nil
	default:
	}
	pc.waiting.Add(1)
	defer pc.waiting.Add(-1)
	t := time.NewTimer(maxQueueWait)
	defer t.Stop()
	select {
	case pc.turn <- struct{}{}:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return fmt.Errorf("figma plugin %q stayed busy for %s, so %q never reached it and nothing was applied — "+
			"safe to retry, but run fewer sessions against this file at once",
			pc.label(), maxQueueWait, command)
	}
}

func (pc *pluginConn) release() { <-pc.turn }

func (pc *pluginConn) sawFrame() {
	pc.mu.Lock()
	pc.lastRead = time.Now()
	pc.mu.Unlock()
}

func (pc *pluginConn) quietFor() time.Duration {
	pc.mu.Lock()
	defer pc.mu.Unlock()
	if pc.lastRead.IsZero() {
		return 0
	}
	return time.Since(pc.lastRead)
}

func (pc *pluginConn) file() FileInfo {
	pc.mu.Lock()
	defer pc.mu.Unlock()
	return pc.info
}

func (pc *pluginConn) write(ctx context.Context, v any) error {
	pc.writeMu.Lock()
	defer pc.writeMu.Unlock()
	return wsjson.Write(ctx, pc.c, v)
}

// label names the connection in logs and errors even before registration.
func (pc *pluginConn) label() string {
	if fi := pc.file(); fi.Name != "" {
		return fi.Name
	}
	return fmt.Sprintf("unregistered plugin #%d", pc.id)
}

type pendingCall struct {
	ch     chan Response
	connID uint64
}

// Bridge is the owner side: it serves plugin and peer connections and
// correlates plugin responses back to pending calls.
type Bridge struct {
	mu       sync.Mutex
	conns    map[uint64]*pluginConn
	pending  map[string]pendingCall
	nextConn atomic.Uint64
	nextID   atomic.Uint64
	peers    atomic.Int64 // other MCP sessions forwarding through this one
	project  string
	version  string
	port     int
	hook     PluginHook
}

// SetPluginHook sets who answers requests made by plugin windows.
func (b *Bridge) SetPluginHook(h PluginHook) { b.hook = h }

func New() *Bridge {
	return &Bridge{
		conns:   make(map[uint64]*pluginConn),
		pending: make(map[string]pendingCall),
	}
}

// SetProject names the project of the owning session; it is shown in the
// plugin UI status line.
func (b *Bridge) SetProject(name string) { b.project = name }

// SetVersion names the server build; the plugin shows it so a stale binary
// is visible without digging through logs.
func (b *Bridge) SetVersion(v string) { b.version = v }

// listen binds the bridge port on loopback. Both IPv4 (127.0.0.1) and IPv6
// (::1) are bound: the plugin connects to ws://localhost, and on macOS
// /etc/hosts maps localhost to both. Chromium inside Figma Desktop may pick
// ::1 first and not fall back, so an IPv4-only server would leave the plugin
// stuck searching. The IPv4 bind decides whether the port is free; IPv6 is
// best-effort.
func (b *Bridge) listen(port int) ([]net.Listener, error) {
	v4, err := net.Listen("tcp4", fmt.Sprintf("127.0.0.1:%d", port))
	if err != nil {
		return nil, err
	}
	lns := []net.Listener{v4}
	if v6, err6 := net.Listen("tcp6", fmt.Sprintf("[::1]:%d", port)); err6 == nil {
		lns = append(lns, v6)
	} else {
		log.Printf("bridge: IPv6 loopback bind on port %d skipped: %v", port, err6)
	}
	b.port = port
	return lns, nil
}

// serve runs the WebSocket endpoints on the bound listeners and blocks until
// one fails, then tears everything down so a re-election can start clean.
func (b *Bridge) serve(lns []net.Listener) error {
	mux := http.NewServeMux()
	mux.HandleFunc("/ws", b.handlePlugin)
	mux.HandleFunc("/peer", b.handlePeer)
	mux.HandleFunc("/status", b.handleStatus)
	errCh := make(chan error, len(lns))
	for _, ln := range lns {
		go func(l net.Listener) { errCh <- http.Serve(l, mux) }(ln)
	}
	err := <-errCh
	for _, ln := range lns {
		ln.Close()
	}
	b.closeAll()
	return err
}

func (b *Bridge) closeAll() {
	b.mu.Lock()
	conns := make([]*pluginConn, 0, len(b.conns))
	for _, pc := range b.conns {
		conns = append(conns, pc)
	}
	b.conns = make(map[uint64]*pluginConn)
	for id, p := range b.pending {
		p.ch <- Response{ID: id, Error: "bridge shut down"}
		delete(b.pending, id)
	}
	b.mu.Unlock()
	for _, pc := range conns {
		pc.c.CloseNow()
	}
}

func (b *Bridge) handlePlugin(w http.ResponseWriter, r *http.Request) {
	// The plugin iframe has an opaque origin ("null"), which the library's
	// same-host check can't express, so check here: any real web page sends
	// its own origin and must not pose as a plugin. A sandboxed iframe on a
	// hostile page also sends "null"; this raises the bar, it is not auth.
	switch r.Header.Get("Origin") {
	case "", "null", "https://www.figma.com", "https://figma.com":
	default:
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	c, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		log.Printf("bridge: plugin accept failed: %v", err)
		return
	}
	c.SetReadLimit(maxMessageSize)

	pc := &pluginConn{id: b.nextConn.Add(1), c: c, turn: make(chan struct{}, 1)}
	b.mu.Lock()
	b.conns[pc.id] = pc
	n := len(b.conns)
	b.mu.Unlock()
	log.Printf("bridge: figma plugin connected (%d attached)", n)

	// The hello frame is the adoption handshake and feeds the plugin UI
	// status line; the plugin answers with a register frame naming its file.
	// protocol lets the plugin flag itself as outdated against a newer server.
	_ = pc.write(context.Background(), map[string]any{
		"hello": map[string]any{"project": b.project, "port": b.port, "protocol": ProtocolVersion, "version": b.version},
	})

	// Keepalive runs alongside the read loop and stops when it returns (the
	// conn is gone). A failed ping closes the socket, which unblocks the read
	// loop so dropPlugin runs exactly once from there.
	pingCtx, stopPing := context.WithCancel(context.Background())
	defer stopPing()
	go b.pingLoop(pingCtx, pc)

	b.readPlugin(pc)
}

// inflight counts calls still waiting on one plugin.
func (b *Bridge) inflight(connID uint64) int {
	b.mu.Lock()
	defer b.mu.Unlock()
	n := 0
	for _, p := range b.pending {
		if p.connID == connID {
			n++
		}
	}
	return n
}

// pingLoop pings one plugin until ctx is cancelled (the read loop returned)
// or a ping goes unanswered. An unanswered ping means the window is gone:
// closing the socket unblocks readPlugin, which cleans up via dropPlugin.
func (b *Bridge) pingLoop(ctx context.Context, pc *pluginConn) {
	t := time.NewTicker(pingInterval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			// A pong is read by the same loop that reads replies, so it queues
			// behind a multi-megabyte screenshot and can miss its deadline on a
			// perfectly healthy window. Skip the ping when the plugin has just
			// sent something, or is still working on a command: the per-call
			// timeout covers a window that really died mid-command.
			if pc.quietFor() > 0 && pc.quietFor() < pingInterval {
				continue
			}
			// Bounded, so a window that died mid-command is still noticed
			// before a long call's own timeout.
			if b.inflight(pc.id) > 0 && pc.quietFor() < busyGrace {
				continue
			}
			pctx, cancel := context.WithTimeout(ctx, pingTimeout)
			err := pc.c.Ping(pctx)
			cancel()
			if err != nil {
				if ctx.Err() != nil {
					return // conn already being torn down elsewhere
				}
				log.Printf("bridge: figma plugin %q failed keepalive ping, dropping: %v", pc.label(), err)
				pc.c.CloseNow()
				return
			}
		}
	}
}

// readPlugin routes one plugin's frames until the connection dies.
func (b *Bridge) readPlugin(pc *pluginConn) {
	ctx := context.Background()
	for {
		var f pluginFrame
		if err := wsjson.Read(ctx, pc.c, &f); err != nil {
			b.dropPlugin(pc, err)
			return
		}
		pc.sawFrame()
		if f.Register != nil {
			pc.mu.Lock()
			pc.info = *f.Register
			pc.mu.Unlock()
			log.Printf("bridge: plugin registered file %q", f.Register.Name)
			continue
		}
		if len(f.Checkpoint) > 0 {
			if b.hook != nil {
				// Own goroutine: the hook calls back into this window, and
				// this loop must keep reading to deliver that answer.
				go func(req json.RawMessage) {
					file := pc.file()
					ref := file.Key
					if ref == "" {
						ref = file.Name
					}
					res := b.hook(ctx, file, req, func(command string, params any) (json.RawMessage, error) {
						return b.CallFile(ctx, ref, command, params, hookTimeout)
					})
					_ = pc.write(ctx, map[string]any{"checkpointResult": res})
				}(f.Checkpoint)
			}
			continue
		}
		if f.ID == "" {
			continue
		}
		b.mu.Lock()
		p, ok := b.pending[f.ID]
		delete(b.pending, f.ID)
		b.mu.Unlock()
		if ok {
			p.ch <- Response{ID: f.ID, Result: f.Result, Error: f.Error}
		}
	}
}

func (b *Bridge) dropPlugin(pc *pluginConn, err error) {
	b.mu.Lock()
	delete(b.conns, pc.id)
	for id, p := range b.pending {
		if p.connID == pc.id {
			p.ch <- Response{ID: id, Error: fmt.Sprintf("figma plugin %q disconnected before answering, so the command may or may not have run; "+
				"re-run Plugins → Development → Figma MCP Console in that file, then check the document before retrying", pc.label())}
			delete(b.pending, id)
		}
	}
	n := len(b.conns)
	b.mu.Unlock()
	pc.c.CloseNow()
	log.Printf("bridge: figma plugin %q disconnected (%d attached): %v", pc.label(), n, err)
}

// snapshot returns the attached plugins in connection order.
func (b *Bridge) snapshot() []*pluginConn {
	b.mu.Lock()
	conns := make([]*pluginConn, 0, len(b.conns))
	for _, pc := range b.conns {
		conns = append(conns, pc)
	}
	b.mu.Unlock()
	sort.Slice(conns, func(i, j int) bool { return conns[i].id < conns[j].id })
	return conns
}

// Files lists the connected Figma files.
func (b *Bridge) Files() []FileInfo {
	conns := b.snapshot()
	out := make([]FileInfo, 0, len(conns))
	for _, pc := range conns {
		fi := pc.file()
		if fi.Name == "" {
			fi.Name = pc.label()
		}
		out = append(out, fi)
	}
	return out
}

func nameList(conns []*pluginConn) string {
	names := make([]string, len(conns))
	for i, pc := range conns {
		names[i] = fmt.Sprintf("%q", pc.label())
	}
	return strings.Join(names, ", ")
}

// pick chooses the plugin for a call. An empty file is allowed only while a
// single plugin is attached; otherwise file must match one connected file's
// key or name (case-insensitive; a unique name substring also works).
func (b *Bridge) pick(file string) (*pluginConn, error) {
	conns := b.snapshot()
	if len(conns) == 0 {
		return nil, ErrNotConnected
	}
	if strings.TrimSpace(file) == "" {
		if len(conns) == 1 {
			return conns[0], nil
		}
		return nil, fmt.Errorf(
			"%d Figma files are connected (%s); pass the file parameter to choose one",
			len(conns), nameList(conns))
	}
	want := strings.ToLower(strings.TrimSpace(file))
	var exact, partial []*pluginConn
	for _, pc := range conns {
		fi := pc.file()
		key, name := strings.ToLower(fi.Key), strings.ToLower(fi.Name)
		switch {
		case (key != "" && key == want) || (name != "" && name == want):
			exact = append(exact, pc)
		case name != "" && strings.Contains(name, want):
			partial = append(partial, pc)
		}
	}
	m := exact
	if len(m) == 0 {
		m = partial
	}
	switch len(m) {
	case 1:
		return m[0], nil
	case 0:
		return nil, fmt.Errorf("no connected Figma file matches %q; connected: %s",
			file, nameList(conns))
	default:
		return nil, fmt.Errorf("file %q matches several connected files (%s); be more specific",
			file, nameList(m))
	}
}

// CallFile sends a command to the plugin of the given file (see pick) and
// waits for the correlated response.
func (b *Bridge) CallFile(ctx context.Context, file, command string, params any, timeout time.Duration) (json.RawMessage, error) {
	raw, err := json.Marshal(params)
	if err != nil {
		return nil, fmt.Errorf("marshal params: %w", err)
	}
	pc, err := b.pick(file)
	if err != nil {
		return nil, err
	}
	// Wait for the window outside the timeout: a 15s call must not die because
	// another session is mid-screenshot.
	if err := pc.acquire(ctx, command); err != nil {
		return nil, err
	}
	// Released on timeout too: Figma cannot abort a running command, so holding
	// the turn would lock the file for everyone until that command finishes.
	defer pc.release()

	id := fmt.Sprintf("%d", b.nextID.Add(1))
	ch := make(chan Response, 1)
	b.mu.Lock()
	b.pending[id] = pendingCall{ch: ch, connID: pc.id}
	b.mu.Unlock()
	unregister := func() {
		b.mu.Lock()
		delete(b.pending, id)
		b.mu.Unlock()
	}

	if err := pc.write(ctx, Request{ID: id, Command: command, Params: raw}); err != nil {
		unregister()
		return nil, fmt.Errorf("send to plugin %q: %w", pc.label(), err)
	}

	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case resp := <-ch:
		if resp.Error != "" {
			msg := resp.Error
			// An outdated plugin answers new commands with "unknown command"
			// and new arguments with type errors; neither tells the AI what
			// the user has to do.
			if p := pc.file().Protocol; p < ProtocolVersion {
				msg += fmt.Sprintf(" — the Figma MCP Console plugin in %q is outdated (protocol %d, server %d), "+
					"so commands added since may fail: tell the user to re-import the plugin from the latest release "+
					"(github.com/hoangann2000/figma-mcp-console/releases/latest) and run it again",
					pc.label(), p, ProtocolVersion)
			}
			return nil, errors.New(msg)
		}
		return resp.Result, nil
	case <-ctx.Done():
		unregister()
		return nil, ctx.Err()
	case <-timer.C:
		unregister()
		// This call had the window to itself, so it is slow or stuck — and
		// Figma cannot abort it, so a blind retry of a write duplicates it.
		msg := fmt.Sprintf("figma plugin %q did not answer %q within %s; "+
			"it may still be running in Figma, so re-read the document before retrying anything that writes",
			pc.label(), command, timeout)
		if w := pc.waiting.Load(); w > 0 {
			msg += fmt.Sprintf(" (%d command(s) from other sessions are queued behind it)", w)
		}
		return nil, errors.New(msg)
	}
}

// peerRequest is one forwarded tool call from a peer MCP session.
type peerRequest struct {
	ID        string          `json:"id"`
	File      string          `json:"file,omitempty"`
	Command   string          `json:"command"`
	Params    json.RawMessage `json:"params,omitempty"`
	TimeoutMs int64           `json:"timeout_ms,omitempty"`
}

type peerResponse struct {
	ID     string          `json:"id"`
	Result json.RawMessage `json:"result,omitempty"`
	Error  string          `json:"error,omitempty"`
}

// handleStatus tells the desktop app what is connected right now. Like
// /peer it answers local programs only: a browser always sends an Origin, and
// no web page has any business reading which files are open.
func (b *Bridge) handleStatus(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Origin") != "" {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"version": b.version, "protocol": ProtocolVersion, "project": b.project,
		"sessions": b.peers.Load() + 1, // the peers, and the session that owns the bridge
		"files":    b.Files(),
	})
}

// handlePeer serves one peer MCP session: every request is handled in its
// own goroutine so a slow screenshot doesn't block the peer's other calls.
func (b *Bridge) handlePeer(w http.ResponseWriter, r *http.Request) {
	// Peers are our own Go sessions and send no Origin. A browser always does,
	// so any web page could otherwise drive the open Figma file through here.
	if r.Header.Get("Origin") != "" {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	c, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		log.Printf("bridge: peer accept failed: %v", err)
		return
	}
	c.SetReadLimit(maxMessageSize)
	log.Print("bridge: peer session connected")
	b.peers.Add(1)
	defer b.peers.Add(-1)

	ctx := context.Background()
	var writeMu sync.Mutex
	for {
		var req peerRequest
		if err := wsjson.Read(ctx, c, &req); err != nil {
			log.Printf("bridge: peer session disconnected: %v", err)
			c.CloseNow()
			return
		}
		go func(req peerRequest) {
			timeout := DefaultTimeout
			if req.TimeoutMs > 0 {
				timeout = time.Duration(req.TimeoutMs) * time.Millisecond
				if timeout > maxPeerTimeout {
					timeout = maxPeerTimeout
				}
			}
			resp := peerResponse{ID: req.ID}
			if req.Command == cmdListFiles {
				resp.Result, _ = json.Marshal(b.Files())
			} else if raw, err := b.CallFile(ctx, req.File, req.Command, req.Params, timeout); err != nil {
				resp.Error = err.Error()
			} else {
				resp.Result = raw
			}
			writeMu.Lock()
			defer writeMu.Unlock()
			_ = wsjson.Write(ctx, c, resp)
		}(req)
	}
}
