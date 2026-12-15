package tools

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
)

// A headless Chrome driven over the DevTools protocol, just enough to load a
// page at a size and read it. The installed Chrome is used: nothing is
// downloaded.

// chromePaths are where Chrome and its kin live per platform; FIGMA_MCP_CHROME wins.
var chromePaths = map[string][]string{
	"darwin": {
		"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
		"/Applications/Chromium.app/Contents/MacOS/Chromium",
		"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
		"/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
	},
	"linux": {"google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"},
	"windows": {
		`C:\Program Files\Google\Chrome\Application\chrome.exe`,
		`C:\Program Files (x86)\Google\Chrome\Application\chrome.exe`,
		`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`,
	},
}

func findChrome() (string, error) {
	if p := os.Getenv("FIGMA_MCP_CHROME"); p != "" {
		return p, nil
	}
	for _, p := range chromePaths[runtime.GOOS] {
		if filepath.IsAbs(p) {
			if _, err := os.Stat(p); err == nil {
				return p, nil
			}
		} else if found, err := exec.LookPath(p); err == nil {
			return found, nil
		}
	}
	return "", errors.New("Chrome was not found on this computer: install Google Chrome, or set FIGMA_MCP_CHROME to the browser's path")
}

type cdpMsg struct {
	ID        int64           `json:"id,omitempty"`
	Method    string          `json:"method,omitempty"`
	SessionID string          `json:"sessionId,omitempty"`
	Params    json.RawMessage `json:"params,omitempty"`
	Result    json.RawMessage `json:"result,omitempty"`
	Error     *struct {
		Message string `json:"message"`
	} `json:"error,omitempty"`
}

// browser is one running Chrome and its DevTools connection.
type browser struct {
	cmd     *exec.Cmd
	dir     string
	closing sync.Once
	conn    *websocket.Conn
	nextID  atomic.Int64
	mu      sync.Mutex
	pending map[int64]chan cdpMsg
	waiters map[string][]chan cdpMsg // "sessionId|method" -> who waits for that event
	done    chan struct{}
	events  chan cdpMsg // tabs, requests, and what a page's script sends; nil when nobody listens
	// Held while a tab is photographed, in front: a tab behind another may not be painted.
	shooting sync.Mutex
}

// launchBrowser starts a Chrome nobody sees.
func launchBrowser(ctx context.Context) (*browser, error) {
	// Tabs read side by side: none is held back for being out of sight.
	return startBrowser(ctx, nil, "--headless=new", "--mute-audio", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows")
}

func startBrowser(ctx context.Context, events chan cdpMsg, more ...string) (*browser, error) {
	bin, err := findChrome()
	if err != nil {
		return nil, err
	}
	dir, err := os.MkdirTemp("", "figma-mcp-chrome-")
	if err != nil {
		return nil, err
	}
	args := []string{"--remote-debugging-port=0", "--user-data-dir=" + dir,
		"--no-first-run", "--no-default-browser-check", "--disable-extensions", "--hide-scrollbars",
		"--force-color-profile=srgb", "--disable-features=Translate"}
	cmd := exec.Command(bin, append(append(args, more...), "about:blank")...)
	if err := cmd.Start(); err != nil {
		os.RemoveAll(dir)
		return nil, fmt.Errorf("start Chrome: %w", err)
	}
	b := &browser{cmd: cmd, dir: dir, pending: map[int64]chan cdpMsg{}, waiters: map[string][]chan cdpMsg{}, done: make(chan struct{}), events: events}
	// Chrome writes the port it picked, and the browser's path, into DevToolsActivePort.
	var wsURL string
	for deadline := time.Now().Add(15 * time.Second); time.Now().Before(deadline); time.Sleep(100 * time.Millisecond) {
		if f, err := os.Open(filepath.Join(dir, "DevToolsActivePort")); err == nil {
			sc := bufio.NewScanner(f)
			var lines []string
			for sc.Scan() {
				lines = append(lines, strings.TrimSpace(sc.Text()))
			}
			f.Close()
			if len(lines) >= 2 && lines[0] != "" && lines[1] != "" {
				wsURL = "ws://127.0.0.1:" + lines[0] + lines[1]
				break
			}
		}
	}
	if wsURL == "" {
		b.Close()
		return nil, errors.New("Chrome started but did not open its DevTools port within 15 seconds")
	}
	conn, _, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		b.Close()
		return nil, fmt.Errorf("connect to Chrome: %w", err)
	}
	conn.SetReadLimit(256 << 20) // a page's whole layer tree comes back in one message
	b.conn = conn
	go b.read()
	return b, nil
}

func (b *browser) read() {
	defer close(b.done)
	for {
		_, data, err := b.conn.Read(context.Background())
		if err != nil {
			return
		}
		var m cdpMsg
		if json.Unmarshal(data, &m) != nil {
			continue
		}
		b.mu.Lock()
		if m.ID != 0 {
			if ch, ok := b.pending[m.ID]; ok {
				delete(b.pending, m.ID)
				ch <- m
			}
		} else if m.Method != "" {
			key := m.SessionID + "|" + m.Method
			for _, ch := range b.waiters[key] {
				ch <- m
			}
			delete(b.waiters, key)
			if b.events != nil && (strings.HasPrefix(m.Method, "Target.") || m.Method == "Runtime.bindingCalled" || m.Method == "Fetch.requestPaused" ||
				m.Method == "Network.requestWillBeSent" || m.Method == "Network.loadingFinished" || m.Method == "Network.loadingFailed") {
				select {
				case b.events <- m:
				default: // never hold up the answers to commands
				}
			}
		}
		b.mu.Unlock()
	}
}

// send runs one DevTools command, in a page's session or (session "") the browser's, and decodes its result into out.
func (b *browser) send(ctx context.Context, session, method string, params, out any) error {
	id := b.nextID.Add(1)
	ch := make(chan cdpMsg, 1)
	b.mu.Lock()
	b.pending[id] = ch
	b.mu.Unlock()
	raw, _ := json.Marshal(params)
	msg, _ := json.Marshal(cdpMsg{ID: id, Method: method, SessionID: session, Params: raw})
	if err := b.conn.Write(ctx, websocket.MessageText, msg); err != nil {
		return err
	}
	select {
	case m := <-ch:
		if m.Error != nil {
			return fmt.Errorf("%s: %s", method, m.Error.Message)
		}
		if out != nil {
			return json.Unmarshal(m.Result, out)
		}
		return nil
	case <-b.done:
		return errors.New("Chrome closed")
	case <-ctx.Done():
		b.mu.Lock()
		delete(b.pending, id)
		b.mu.Unlock()
		return ctx.Err()
	}
}

// post sends a command without waiting for its answer; commands are carried out in the order sent.
func (b *browser) post(ctx context.Context, session, method string, params any) {
	raw, _ := json.Marshal(params)
	msg, _ := json.Marshal(cdpMsg{ID: b.nextID.Add(1), Method: method, SessionID: session, Params: raw})
	b.conn.Write(ctx, websocket.MessageText, msg)
}

// waitFor returns a channel that receives the next event of method in session; ask before causing it.
func (b *browser) waitFor(session, method string) chan cdpMsg {
	ch := make(chan cdpMsg, 1)
	b.mu.Lock()
	b.waiters[session+"|"+method] = append(b.waiters[session+"|"+method], ch)
	b.mu.Unlock()
	return ch
}

// newPage opens a blank tab and returns its session.
func (b *browser) newPage(ctx context.Context) (string, error) {
	var t struct {
		TargetID string `json:"targetId"`
	}
	if err := b.send(ctx, "", "Target.createTarget", map[string]any{"url": "about:blank"}, &t); err != nil {
		return "", err
	}
	var s struct {
		SessionID string `json:"sessionId"`
	}
	if err := b.send(ctx, "", "Target.attachToTarget", map[string]any{"targetId": t.TargetID, "flatten": true}, &s); err != nil {
		return "", err
	}
	return s.SessionID, nil
}

// eval runs a script in the page and decodes what it returns (awaiting a promise).
func (b *browser) eval(ctx context.Context, session, expr string, out any) error {
	var r struct {
		Result struct {
			Value json.RawMessage `json:"value"`
		} `json:"result"`
		ExceptionDetails *struct {
			Text      string `json:"text"`
			Exception *struct {
				Description string `json:"description"`
			} `json:"exception"`
		} `json:"exceptionDetails"`
	}
	if err := b.send(ctx, session, "Runtime.evaluate", map[string]any{"expression": expr, "returnByValue": true, "awaitPromise": true}, &r); err != nil {
		return err
	}
	if e := r.ExceptionDetails; e != nil {
		msg := e.Text
		if e.Exception != nil && e.Exception.Description != "" {
			msg = e.Exception.Description
		}
		return errors.New("the page's script failed: " + msg)
	}
	if out == nil || len(r.Result.Value) == 0 {
		return nil
	}
	return json.Unmarshal(r.Result.Value, out)
}

// Close quits Chrome and deletes its profile, which may hold a sign-in: Chrome is asked first, since its helpers
// go on writing there for a moment after it is killed.
func (b *browser) Close() {
	b.closing.Do(func() {
		if b.conn != nil {
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			b.send(ctx, "", "Browser.close", nil, nil)
			cancel()
		}
		kill := time.AfterFunc(3*time.Second, func() { b.cmd.Process.Kill() })
		if b.conn == nil {
			b.cmd.Process.Kill()
		}
		b.cmd.Wait()
		kill.Stop()
		if b.conn != nil {
			b.conn.CloseNow()
		}
		for i := 0; i < 10 && os.RemoveAll(b.dir) != nil; i++ {
			time.Sleep(200 * time.Millisecond)
		}
	})
}
