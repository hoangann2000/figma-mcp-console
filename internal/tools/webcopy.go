package tools

import (
	"cmp"
	"context"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/mail"
	"regexp"
	"strings"
	"sync"
	"time"
)

// Reading a page means resizing it, scrolling it and hiding parts of it: all seen by somebody using it. So a recorded
// page is only copied where it is, which shows nothing, and the copy is opened and read in a Chrome nobody sees.

//go:embed webcopy.js
var webCopyJS string

// recordActs matches what can be pressed on a page.
const recordActs = `a, button, summary, label, select, [role=button], [role=link], [role=menuitem], [role=tab], [role=option], input[type=submit], input[type=button], input[type=image], input[type=checkbox], input[type=radio], [onclick]`

type copyPart struct {
	kind string
	data []byte
}

type pageCopy struct {
	At struct {
		W     int    `json:"w"`
		H     int    `json:"h"`
		Dark  bool   `json:"dark"`
		Href  string `json:"href"`
		Title string `json:"title"`
	} `json:"at"`
	K     string          `json:"k"`     // which page, and what was pressed on it last
	Marks json.RawMessage `json:"marks"` // what the copy's HTML does not say: words typed, places scrolled to…
	// Sheets is the page's style sheets in order, each its address or null for a <style>: the copy changes that order.
	Sheets json.RawMessage `json:"sheets"`
	parts  map[string]copyPart
	html   []byte
	live   *browser
	sess   string
	frame  string
}

// takeCopy copies the page open in sess as it stands. asked: the user asked for it, so what the pointer opened counts.
func takeCopy(ctx context.Context, live *browser, sess string, asked bool) (*pageCopy, error) {
	p := &pageCopy{live: live, sess: sess}
	acts, _ := json.Marshal(recordActs)
	defer live.eval(context.Background(), sess, "("+webCopyJS+").unmark()", nil)
	if err := live.eval(ctx, sess, fmt.Sprintf("(%s).mark(%s, %v)", webCopyJS, acts, asked), p); err != nil {
		return nil, err
	}
	var snap struct {
		Data string `json:"data"`
	}
	if err := live.send(ctx, sess, "Page.captureSnapshot", map[string]any{"format": "mhtml"}, &snap); err != nil {
		return nil, err
	}
	var tree struct {
		FrameTree struct {
			Frame struct {
				ID string `json:"id"`
			} `json:"frame"`
		} `json:"frameTree"`
	}
	_ = live.send(ctx, sess, "Page.getFrameTree", nil, &tree)
	p.frame = tree.FrameTree.Frame.ID
	return p, p.unpack(snap.Data)
}

// copyHost stands for the parts of a copy that have no address of their own.
const copyHost = "https://copy.invalid/"

var copyDrops = regexp.MustCompile(`(?i)<meta[^>]+http-equiv="?(content-security-policy|refresh)[^>]*>| integrity="[^"]*"| loading="lazy"`)

func (p *pageCopy) unpack(mhtml string) error {
	m, err := mail.ReadMessage(strings.NewReader(mhtml))
	if err != nil {
		return err
	}
	_, params, err := mime.ParseMediaType(m.Header.Get("Content-Type"))
	if err != nil {
		return err
	}
	p.parts = map[string]copyPart{}
	for r := multipart.NewReader(m.Body, params["boundary"]); ; {
		part, err := r.NextPart() // decodes quoted-printable
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		var body io.Reader = part
		if strings.EqualFold(part.Header.Get("Content-Transfer-Encoding"), "base64") {
			body = base64.NewDecoder(base64.StdEncoding, part)
		}
		data, err := io.ReadAll(body)
		if err != nil {
			return err
		}
		c := copyPart{kind: part.Header.Get("Content-Type"), data: data}
		if strings.HasPrefix(c.kind, "text/") {
			text := strings.ReplaceAll(string(data), "cid:", copyHost)
			if strings.HasPrefix(c.kind, "text/html") {
				text = strings.ReplaceAll(copyDrops.ReplaceAllString(text, ""), "<template shadowmode=", "<template shadowrootmode=")
			}
			c.kind, c.data = strings.Split(c.kind, ";")[0]+"; charset=utf-8", []byte(text)
		}
		if p.html == nil && strings.HasPrefix(c.kind, "text/html") {
			p.html = c.data
		}
		at, _, _ := strings.Cut(part.Header.Get("Content-Location"), "#")
		p.parts[strings.Replace(at, "cid:", copyHost, 1)] = c
		if id := strings.Trim(part.Header.Get("Content-ID"), "<>"); id != "" {
			p.parts[copyHost+id] = c
		}
	}
	if p.html == nil {
		return errors.New("the page could not be copied")
	}
	return nil
}

// fill puts other words in the copy's fields, given in the order of the page. It says whether anything changed; a page
// that has other fields by now is left alone.
func (p *pageCopy) fill(values []string) bool {
	var marks []map[string]any
	if json.Unmarshal(p.Marks, &marks) != nil {
		return false
	}
	var fields []map[string]any
	for _, m := range marks {
		if _, ok := m["value"]; ok {
			fields = append(fields, m)
		}
	}
	if len(fields) != len(values) {
		return false
	}
	changed := false
	for i, m := range fields {
		changed = changed || m["value"] != values[i]
		m["value"] = values[i]
	}
	if changed {
		p.Marks, _ = json.Marshal(marks)
	}
	return changed
}

// copyReader is the hidden Chrome that copies are read in, one at a time.
type copyReader struct {
	br *browser
	mu sync.Mutex
	on *pageCopy
	ok bool // the page itself is given; what it asks for comes next
}

func newCopyReader(ctx context.Context) (*copyReader, error) {
	br, err := startBrowser(ctx, make(chan cdpMsg, 4096), "--headless=new", "--mute-audio")
	if err != nil {
		return nil, err
	}
	c := &copyReader{br: br}
	go func() {
		for {
			select {
			case <-br.done:
				return
			case m := <-br.events:
				if m.Method == "Fetch.requestPaused" {
					go c.answer(m)
				}
			}
		}
	}()
	return c, nil
}

// answer gives the copy what it asks for, out of the copy or out of what the user's page loaded. Only a font or
// a picture found in neither is fetched, such as one the user has not scrolled to: nothing else reaches the site, which
// would see it as a second visit.
func (c *copyReader) answer(m cdpMsg) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	var q struct {
		RequestID    string `json:"requestId"`
		ResourceType string `json:"resourceType"`
		Request      struct {
			URL string `json:"url"`
		} `json:"request"`
	}
	_ = json.Unmarshal(m.Params, &q)
	c.mu.Lock()
	p := c.on
	var part copyPart
	ok := false
	if p != nil {
		if q.ResourceType == "Document" && !c.ok {
			part, ok, c.ok = copyPart{"text/html; charset=utf-8", p.html}, true, true
		} else {
			part, ok = p.parts[q.Request.URL]
		}
	}
	c.mu.Unlock()
	if !ok && p != nil && q.ResourceType != "Document" {
		var res struct {
			Content       string `json:"content"`
			Base64Encoded bool   `json:"base64Encoded"`
		}
		if p.live.send(ctx, p.sess, "Page.getResourceContent", map[string]any{"frameId": p.frame, "url": q.Request.URL}, &res) == nil && res.Content != "" {
			part.data, ok = []byte(res.Content), true
			if res.Base64Encoded {
				part.data, _ = base64.StdEncoding.DecodeString(res.Content)
			}
		}
	}
	switch {
	case ok:
		// The page's own scripts have run already: what they made is in the copy.
		head := []map[string]string{{"name": "Access-Control-Allow-Origin", "value": "*"}, {"name": "Content-Security-Policy", "value": "script-src 'none'"}}
		if part.kind != "" {
			head = append(head, map[string]string{"name": "Content-Type", "value": part.kind})
		}
		c.br.post(ctx, m.SessionID, "Fetch.fulfillRequest", map[string]any{"requestId": q.RequestID, "responseCode": 200, "responseHeaders": head, "body": part.data})
	case q.ResourceType == "Font" || q.ResourceType == "Image":
		c.br.post(ctx, m.SessionID, "Fetch.continueRequest", map[string]any{"requestId": q.RequestID})
	default:
		c.br.post(ctx, m.SessionID, "Fetch.failRequest", map[string]any{"requestId": q.RequestID, "errorReason": "Failed"})
	}
}

// recordBox is where something that can be pressed stood on the user's page, and where it is drawn.
type recordBox struct {
	Live  [4]float64 `json:"live"`
	Drawn [4]float64 `json:"drawn"`
}

// read opens a copy at the width asked for and reads it.
// shortcut: the page's scripts do not see that width, or the scroll back to the top; a list that draws only the rows in
// sight comes out with those rows alone. Reload the page at that width if this matters.
func (c *copyReader) read(ctx context.Context, p *pageCopy, width int) (shot webShot, thumb string, boxes []recordBox, err error) {
	c.mu.Lock()
	c.on, c.ok = p, false
	c.mu.Unlock()
	sess, err := c.br.newPage(ctx)
	if err != nil {
		return
	}
	defer c.br.send(context.Background(), sess, "Page.close", nil, nil)
	scheme := "light"
	if p.At.Dark {
		scheme = "dark"
	}
	for _, s := range []struct {
		m string
		p any
	}{
		{"Page.enable", nil},
		{"Fetch.enable", nil},
		{"Emulation.setDeviceMetricsOverride", map[string]any{"width": width, "height": p.At.H, "deviceScaleFactor": 1, "mobile": width < 600}},
		{"Emulation.setEmulatedMedia", map[string]any{"features": []map[string]string{{"name": "prefers-color-scheme", "value": scheme}}}},
	} {
		if err = c.br.send(ctx, sess, s.m, s.p, nil); err != nil {
			return
		}
	}
	loaded := c.br.waitFor(sess, "Page.loadEventFired")
	if err = c.br.send(ctx, sess, "Page.navigate", map[string]any{"url": p.At.Href}, nil); err != nil {
		return
	}
	select {
	case <-loaded:
	case <-time.After(15 * time.Second): // read what there is
	case <-ctx.Done():
		err = ctx.Err()
		return
	}
	var states []string
	if err = c.br.eval(ctx, sess, fmt.Sprintf("(%s).restore(%s, %s)", webCopyJS, p.Marks, cmp.Or(string(p.Sheets), "null")), &states); err != nil {
		return
	}
	c.force(ctx, sess, states)
	if err = c.br.eval(ctx, sess, fmt.Sprintf("(%s).settle(%s)", webCopyJS, p.Marks), &boxes); err != nil {
		return
	}
	var pic struct {
		Data string `json:"data"`
	}
	c.br.send(ctx, sess, "Page.captureScreenshot", map[string]any{"format": "jpeg", "quality": 70, "clip": map[string]any{"x": 0, "y": 0, "width": width, "height": p.At.H, "scale": 240 / float64(width)}}, &pic)
	shot, err = readPage(ctx, c.br, sess, width)
	return shot, pic.Data, boxes, err
}

// force keeps open what the page's style shows under the pointer or the focus.
func (c *copyReader) force(ctx context.Context, sess string, states []string) {
	if len(states) == 0 {
		return
	}
	var doc struct {
		Root struct {
			NodeID int `json:"nodeId"`
		} `json:"root"`
	}
	c.br.send(ctx, sess, "DOM.enable", nil, nil)
	c.br.send(ctx, sess, "CSS.enable", nil, nil)
	c.br.send(ctx, sess, "DOM.getDocument", map[string]any{"depth": 0}, &doc)
	for _, s := range states {
		var found struct {
			NodeIDs []int `json:"nodeIds"`
		}
		c.br.send(ctx, sess, "DOM.querySelectorAll", map[string]any{"nodeId": doc.Root.NodeID, "selector": `[data-fmc-f="` + s + `"]`}, &found)
		for _, id := range found.NodeIDs {
			c.br.send(ctx, sess, "CSS.forcePseudoState", map[string]any{"nodeId": id, "forcedPseudoClasses": strings.Fields(s)}, nil)
		}
	}
}
