package tools

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/png"
	"io"
	"maps"
	"math"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/hoangann2000/figma-mcp-console/internal/bridge"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// Web → Figma: a page loaded in headless Chrome at each width asked for, read
// by webcapture.js, its pictures fetched here, and drawn by the plugin as
// layers. No AI is involved: the same call serves the plugin window's button.

//go:embed webcapture.js
var webCaptureJS string

type webArgs struct {
	fileArg
	URL    string `json:"url" jsonschema:"the page to bring in: an http(s) address, e.g. http://localhost:3000/login, or an HTML file on this computer, e.g. /Users/me/site/index.html"`
	Widths []int  `json:"widths,omitempty" jsonschema:"window widths to draw it at, e.g. [1440, 390]; default [1440]"`
	// A pointer: left out, it means yes.
	Components *bool    `json:"components,omitempty" jsonschema:"make parts that repeat into components in a Components frame; default true"`
	Look       *webLook `json:"look,omitempty" jsonschema:"optional: a font for all words, and whether to draw a userflow diagram of how the pages link"`
}

// webLook is how the plugin draws what was read; it is passed on as it is.
type webLook struct {
	Font    string `json:"font,omitempty" jsonschema:"a font family installed for Figma, e.g. Inter, used for every word; left out, each page's own fonts"`
	Diagram bool   `json:"diagram,omitempty" jsonschema:"also draw a userflow diagram of the pages and the links between them"`
}

// webShot is one capture: the page at one width.
type webShot struct {
	Width  int               `json:"width"`
	Row    int               `json:"row,omitempty"` // which page, when several are drawn at once
	Page   json.RawMessage   `json:"page"`
	Images map[string]string `json:"images"`
	Shots  map[string]string `json:"shots"`
	Failed []string          `json:"failed,omitempty"`
	rest   []string          // pictures Chrome did not hand over, still to be fetched
}

var localHost = regexp.MustCompile(`^(localhost|127\.\d+\.\d+\.\d+|\[::1\])([:/?#]|$)`)

func (a *webArgs) check() error {
	// An address typed without its scheme, as into a browser: this computer's is http, the web's https.
	raw := strings.Trim(strings.TrimSpace(a.URL), `"'`)
	// An HTML file on this computer, by its path (dragged into the box, it may come quoted) or a file:// address.
	if path, ok := filePath(raw); ok {
		// Only a web page: what is drawn ends up in a Figma file, and no other file of this computer should.
		if ext := strings.ToLower(filepath.Ext(path)); ext != ".html" && ext != ".htm" {
			return fmt.Errorf("%s: only an .html or .htm file can be imported", path)
		}
		info, err := os.Stat(path)
		if err != nil || info.IsDir() {
			return fmt.Errorf("no HTML file at %s", path)
		}
		a.URL = (&url.URL{Scheme: "file", Path: filepath.ToSlash(path)}).String()
		if !strings.HasPrefix(a.URL, "file:///") { // C:/site/a.html
			a.URL = "file:///" + strings.TrimPrefix(a.URL, "file://")
		}
		return a.checkWidths()
	}
	if raw != "" && !strings.Contains(raw, "://") {
		if localHost.MatchString(raw) {
			raw = "http://" + raw
		} else {
			raw = "https://" + raw
		}
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return errors.New("url must be an http(s) address, e.g. http://localhost:3000/login, or the path of an HTML file")
	}
	a.URL = u.String()
	return a.checkWidths()
}

func (a *webArgs) checkWidths() error {
	if len(a.Widths) == 0 {
		a.Widths = []int{1440}
	}
	if len(a.Widths) > 4 {
		return errors.New("widths: at most 4 at once")
	}
	for _, w := range a.Widths {
		if w < 320 || w > 2560 {
			return fmt.Errorf("width %d: use 320 to 2560", w)
		}
	}
	return nil
}

// importFiles draws pages sent from the plugin window: all read at once, then drawn in one go, a row each. One that
// fails is named, and the rest are drawn.
func importFiles(ctx context.Context, call func(command string, params any) (json.RawMessage, error), a webArgs, files map[string]string, entries []string) map[string]any {
	fail := func(err error) map[string]any { return map[string]any{"op": "import_web", "error": err.Error()} }
	if len(entries) == 0 || len(entries) > 10 {
		return fail(errors.New("choose 1 to 10 HTML pages"))
	}
	dir, err := unpackFiles(files, entries)
	if err != nil {
		return fail(err)
	}
	defer os.RemoveAll(dir)
	var urls, names, problems []string
	for _, e := range entries {
		one := webArgs{URL: filepath.Join(dir, filepath.Clean(filepath.FromSlash(e))), Widths: a.Widths}
		if err := one.check(); err != nil {
			problems = append(problems, e+": "+err.Error())
			continue
		}
		a.Widths = one.Widths
		urls, names = append(urls, one.URL), append(names, e)
	}
	if len(urls) == 0 {
		return fail(errors.New(strings.Join(problems, "; ")))
	}
	shots, errs, err := captureMany(ctx, urls, a.Widths)
	if err != nil {
		return fail(err)
	}
	// The pages of one site share pictures: each is sent once.
	var kept []webShot
	images, rows, row := map[string]string{}, map[int]int{}, -1
	for i, s := range shots {
		if errs[i] != nil {
			problems = append(problems, fmt.Sprintf("%s at %d px: %v", names[s.Row], a.Widths[i%len(a.Widths)], errs[i]))
			continue
		}
		if _, ok := rows[s.Row]; !ok {
			row++
			rows[s.Row] = row
		}
		maps.Copy(images, s.Images)
		s.Images, s.Row = nil, rows[s.Row]
		kept = append(kept, s)
	}
	if len(kept) == 0 {
		return fail(errors.New(strings.Join(problems, "; ")))
	}
	out, err := call("import_web", map[string]any{"url": urls[0], "shots": kept, "images": images, "components": a.Components == nil || *a.Components, "look": a.Look})
	if err != nil {
		return fail(err)
	}
	var res map[string]any
	if json.Unmarshal(out, &res) != nil {
		res = map[string]any{}
	}
	res["pages"] = row + 1
	if len(problems) > 0 {
		w, _ := res["warnings"].([]any)
		for _, p := range problems {
			w = append(w, p)
		}
		res["warnings"] = w
	}
	b, _ := json.Marshal(res)
	return map[string]any{"op": "import_web", "result": json.RawMessage(b)}
}

// unpackFiles writes files sent as base64, by their paths inside a folder, to a new folder.
func unpackFiles(files map[string]string, entries []string) (dir string, err error) {
	for _, e := range entries {
		if _, ok := files[e]; !ok {
			return "", fmt.Errorf("%s is not among the files", e)
		}
	}
	if dir, err = os.MkdirTemp("", "figma-mcp-html-"); err != nil {
		return "", err
	}
	total := 0
	for name, b64 := range files {
		// Inside the folder, whatever the name says: no ../ out of it.
		rel := filepath.Clean(filepath.FromSlash(name))
		if !filepath.IsLocal(rel) {
			os.RemoveAll(dir)
			return "", fmt.Errorf("%s: not a path inside the folder", name)
		}
		data, err := base64.StdEncoding.DecodeString(b64)
		if total += len(data); err != nil || total > 40<<20 {
			os.RemoveAll(dir)
			return "", fmt.Errorf("%s could not be read, or the files are over 40 MB", name)
		}
		at := filepath.Join(dir, rel)
		if os.MkdirAll(filepath.Dir(at), 0o700) != nil || os.WriteFile(at, data, 0o600) != nil {
			os.RemoveAll(dir)
			return "", fmt.Errorf("%s could not be written", name)
		}
	}
	return dir, nil
}

// filePath reads a path, ~/ for the home folder, or a file:// address, as a path on this computer.
func filePath(raw string) (string, bool) {
	if u, err := url.Parse(raw); err == nil && u.Scheme == "file" {
		p := u.Path
		if len(p) > 2 && p[0] == '/' && p[2] == ':' { // /C:/site/a.html
			p = p[1:]
		}
		return filepath.FromSlash(p), true
	}
	if strings.HasPrefix(raw, "~/") {
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, raw[2:]), true
		}
	}
	if filepath.IsAbs(raw) || (len(raw) > 2 && raw[1] == ':' && (raw[2] == '\\' || raw[2] == '/')) {
		return filepath.Clean(raw), true
	}
	return "", false
}

// captureWeb loads the page once per width, and returns what the plugin needs to draw each.
func captureWeb(ctx context.Context, a webArgs) ([]webShot, error) {
	shots, errs, err := captureMany(ctx, []string{a.URL}, a.Widths)
	if err != nil {
		return nil, err
	}
	for i, e := range errs {
		if e != nil {
			return nil, fmt.Errorf("%d px: %w", a.Widths[i], e)
		}
	}
	return shots, nil
}

// captureMany loads each page at each width, several at once in one Chrome, and returns the shots in that order, the
// row of each its page's; errs holds what went wrong with each.
func captureMany(ctx context.Context, urls []string, widths []int) (shots []webShot, errs []error, err error) {
	br, err := launchBrowser(ctx)
	if err != nil {
		return nil, nil, err
	}
	defer br.Close()
	n := len(urls) * len(widths)
	shots, errs = make([]webShot, n), make([]error, n)
	busy := make(chan struct{}, 4) // more tabs at once only wait on one another
	var wg sync.WaitGroup
	for i := range n {
		wg.Add(1)
		go func() {
			defer wg.Done()
			busy <- struct{}{}
			defer func() { <-busy }()
			shots[i], errs[i] = captureOne(ctx, br, urls[i/len(widths)], widths[i%len(widths)])
			shots[i].Row = i / len(widths)
		}()
	}
	wg.Wait()
	return shots, errs, nil
}

func captureOne(ctx context.Context, br *browser, pageURL string, width int) (webShot, error) {
	var shot webShot
	sess, err := br.newPage(ctx)
	if err != nil {
		return shot, err
	}
	defer br.send(context.Background(), sess, "Page.close", nil, nil)
	// A desktop frame is 1024 tall, a phone 844: what 100vh means in the design.
	height := 1024
	if width < 600 {
		height = 844
	}
	for _, c := range []struct {
		m string
		p any
	}{
		{"Page.enable", nil},
		{"Emulation.setDeviceMetricsOverride", map[string]any{"width": width, "height": height, "deviceScaleFactor": 1, "mobile": width < 600}},
		{"Emulation.setEmulatedMedia", map[string]any{"features": []map[string]string{{"name": "prefers-color-scheme", "value": "light"}}}},
	} {
		if err := br.send(ctx, sess, c.m, c.p, nil); err != nil {
			return shot, err
		}
	}
	loaded := br.waitFor(sess, "Page.loadEventFired")
	var nav struct {
		ErrorText string `json:"errorText"`
	}
	if err := br.send(ctx, sess, "Page.navigate", map[string]any{"url": pageURL}, &nav); err != nil {
		return shot, err
	}
	if nav.ErrorText != "" {
		return shot, fmt.Errorf("could not open %s: %s", pageURL, nav.ErrorText)
	}
	select {
	case <-loaded:
	case <-time.After(30 * time.Second):
		return shot, errors.New("the page did not finish loading within 30 seconds")
	case <-ctx.Done():
		return shot, ctx.Err()
	}
	// Scroll through once so lazy pictures load, back to the top, wait for fonts, end the fade-ins where they
	// end (an endless one cannot be ended and stays), and wait for a quiet moment.
	settle := `(async () => { if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur(); const h = document.documentElement.scrollHeight; for (let y = 0; y < h; y += innerHeight) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 120)); } scrollTo(0, 0); await document.fonts.ready; for (const a of document.getAnimations()) try { a.finish(); } catch (e) {} await new Promise((r) => setTimeout(r, 600)); return 1; })()`
	if err := br.eval(ctx, sess, settle, nil); err != nil {
		return shot, err
	}
	var at struct {
		Href     string `json:"href"`
		Password bool   `json:"password"`
	}
	// A password field in sight on a page that is not itself a sign-in or sign-up page: it asks for a sign-in in place.
	if err := br.eval(ctx, sess, `({ href: location.href, password: [...document.querySelectorAll("input[type=password]")].some((e) => e.getClientRects().length && getComputedStyle(e).visibility !== "hidden") })`, &at); err == nil {
		if needsLogin(pageURL, at.Href) {
			return shot, &loginError{At: at.Href}
		}
		if at.Password && !authPage.MatchString(mustPath(pageURL)) {
			return shot, &loginError{At: at.Href, Form: true}
		}
	}
	readHovers(ctx, br, sess)
	if shot, err = readPage(ctx, br, sess, width); err != nil {
		return shot, err
	}
	more, failed := fetchImages(ctx, shot.rest)
	maps.Copy(shot.Images, more)
	shot.Failed = failed
	shot.Failed = append(shot.Failed, toFigmaFormats(ctx, br, shot.Images)...)
	return shot, nil
}

// readPage reads the page open in sess: its layers, and its pictures as they are.
func readPage(ctx context.Context, br *browser, sess string, width int) (webShot, error) {
	shot := webShot{Width: width, Shots: map[string]string{}}
	var page struct {
		Root json.RawMessage `json:"root"`
	}
	var raw json.RawMessage
	if err := br.eval(ctx, sess, webCaptureJS, &raw); err != nil {
		return shot, err
	}
	if err := json.Unmarshal(raw, &page); err != nil || len(page.Root) == 0 || string(page.Root) == "null" {
		return shot, errors.New("the page has nothing to draw")
	}
	shot.Page = raw
	// Pictures: fetched here by address; canvas, video, checkboxes and the like are photographed from the page.
	var tree any
	_ = json.Unmarshal(page.Root, &tree)
	var urls []string
	var shots []map[string]any
	walkWeb(tree, func(n map[string]any) {
		if src, _ := n["src"].(string); src != "" {
			urls = append(urls, src)
		}
		for _, l := range asList(n["bgi"]) {
			if m, ok := l.(map[string]any); ok {
				if u, _ := m["url"].(string); u != "" {
					urls = append(urls, u)
				}
			}
		}
		if n["k"] == "shot" {
			shots = append(shots, n)
		}
	})
	// Pictures come from what Chrome already loaded, the very bytes the page shows: a CDN that turns away a
	// second download (no cookies, no browser) still gave them to the page. Only the rest is fetched here.
	fromPage := map[string]string{}
	var rest []string
	var tree2 struct {
		FrameTree struct {
			Frame struct {
				ID string `json:"id"`
			} `json:"frame"`
		} `json:"frameTree"`
	}
	_ = br.send(ctx, sess, "Page.getFrameTree", nil, &tree2)
	for _, u := range urls {
		if _, done := fromPage[u]; done || strings.HasPrefix(u, "data:") {
			if !done {
				rest = append(rest, u)
			}
			continue
		}
		var res struct {
			Content       string `json:"content"`
			Base64Encoded bool   `json:"base64Encoded"`
		}
		if tree2.FrameTree.Frame.ID == "" || br.send(ctx, sess, "Page.getResourceContent", map[string]any{"frameId": tree2.FrameTree.Frame.ID, "url": u}, &res) != nil || res.Content == "" {
			rest = append(rest, u)
			continue
		}
		data := []byte(res.Content)
		if res.Base64Encoded {
			if b, err := base64.StdEncoding.DecodeString(res.Content); err == nil {
				data = b
			}
		}
		if looksSVG(u, data) {
			fromPage[u] = "svg:" + string(data)
		} else {
			fromPage[u] = base64.StdEncoding.EncodeToString(data)
		}
	}
	shot.Images, shot.rest = fromPage, rest
	// Each canvas, video, checkbox, sprite or drawn ::before/::after is photographed with nothing else in sight: what lies over or under it on the page is
	// drawn as layers already, and would show twice. Hidden by visibility, so nothing moves.
	dpr := 1.0
	if len(shots) > 0 {
		br.shooting.Lock()
		defer br.shooting.Unlock()
		br.send(ctx, sess, "Page.bringToFront", nil, nil)
		br.eval(ctx, sess, "devicePixelRatio", &dpr)
		br.send(ctx, sess, "Emulation.setDefaultBackgroundColorOverride", map[string]any{"color": map[string]any{"r": 0, "g": 0, "b": 0, "a": 0}}, nil)
		defer br.send(context.Background(), sess, "Emulation.setDefaultBackgroundColorOverride", nil, nil)
		defer br.eval(ctx, sess, `document.getElementById("__fmc_alone")?.remove()`, nil)
	}
	for i, group := range photoGroups(shots) {
		var sels []string
		x0, y0, x1, y1 := math.Inf(1), math.Inf(1), 0.0, 0.0
		for _, n := range group {
			sel, _ := n["sel"].(string) // a ::before or ::after; otherwise the marked element and all in it
			if sel == "" {
				mark, _ := n["mark"].(float64)
				sel = fmt.Sprintf(`[data-fmc-s="%[1]d"], [data-fmc-s="%[1]d"] *`, int(mark))
			}
			sels = append(sels, sel)
			x, y, w, h := boxOf(n)
			x0, y0, x1, y1 = min(x0, x), min(y0, y), max(x1, x+w), max(y1, y+h)
		}
		alone := fmt.Sprintf(`(() => { let s = document.getElementById("__fmc_alone"); if (!s) { s = document.createElement("style"); s.id = "__fmc_alone"; document.head.appendChild(s); } s.textContent = '*, *::before, *::after { transition: none !important; } html, body { background: transparent !important; } body *, #__fmc_pill { visibility: hidden !important; } %s { visibility: visible !important; }'; })()`, strings.Join(sels, ", "))
		if br.eval(ctx, sess, alone, nil) != nil {
			continue
		}
		var pic struct {
			Data []byte `json:"data"`
		}
		clip := map[string]any{"x": x0, "y": y0, "width": x1 - x0, "height": y1 - y0, "scale": 2 / dpr}
		if br.send(ctx, sess, "Page.captureScreenshot", map[string]any{"format": "png", "clip": clip, "captureBeyondViewport": true}, &pic) != nil {
			continue
		}
		whole, err := png.Decode(bytes.NewReader(pic.Data))
		if err != nil {
			continue
		}
		for k, n := range group {
			x, y, w, h := boxOf(n)
			at := func(v float64) int { return int(math.Round(v * 2)) }
			part := whole.(interface {
				SubImage(image.Rectangle) image.Image
			}).SubImage(image.Rect(at(x-x0), at(y-y0), at(x-x0+w), at(y-y0+h)))
			var out bytes.Buffer
			if part.Bounds().Empty() || png.Encode(&out, part) != nil {
				continue
			}
			key := fmt.Sprintf("shot:%d.%d", i, k)
			n["shot"] = key
			shot.Shots[key] = base64.StdEncoding.EncodeToString(out.Bytes())
		}
	}
	if len(shots) > 0 { // the keys were written into the tree: send that version
		root, _ := json.Marshal(tree)
		var whole map[string]json.RawMessage
		_ = json.Unmarshal(raw, &whole)
		whole["root"] = root
		shot.Page, _ = json.Marshal(whole)
	}
	return shot, nil
}

func boxOf(n map[string]any) (x, y, w, h float64) {
	x, _ = n["x"].(float64)
	y, _ = n["y"].(float64)
	w, _ = n["w"].(float64)
	h, _ = n["h"].(float64)
	return
}

// photoGroups puts the parts to photograph in as few pictures as it can: none over another, which would show in its
// picture, and none so tall that Chrome cannot take it.
func photoGroups(shots []map[string]any) [][]map[string]any {
	const tall = 3000
	var groups [][]map[string]any
next:
	for _, n := range shots {
		x, y, w, h := boxOf(n)
		if w < 1 || h < 1 {
			continue
		}
	group:
		for i, g := range groups {
			for _, m := range g {
				a, b, c, d := boxOf(m)
				if (x < a+c && a < x+w && y < b+d && b < y+h) || max(y+h, b+d)-min(y, b) > tall {
					continue group
				}
			}
			groups[i] = append(g, n)
			continue next
		}
		groups = append(groups, []map[string]any{n})
	}
	return groups
}

func asList(v any) []any { l, _ := v.([]any); return l }

func walkWeb(v any, f func(map[string]any)) {
	n, ok := v.(map[string]any)
	if !ok {
		return
	}
	f(n)
	for _, k := range asList(n["kids"]) {
		walkWeb(k, f)
	}
}

// loginError says the page sent its visitor to a sign-in: nothing was drawn.
type loginError struct {
	At   string
	Form bool // the page asks for a password where it is, instead of going to a sign-in page
}

func (e *loginError) Error() string {
	if e.Form {
		return "this page needs a sign-in: " + e.At + " shows a sign-in form instead of its content. Nothing was drawn; a sign-in page is drawn only when its own address (/login, /signup...) is asked for"
	}
	return "this page needs a sign-in: it went to " + e.At + " instead. Nothing was drawn; a sign-in page is drawn only when its own address is asked for"
}

var (
	loginPath = regexp.MustCompile(`(?i)(^|[/_.-])(log-?in|sign-?in|auth|sso|oauth2?|session)([/_.?=-]|$)`)
	loginHost = regexp.MustCompile(`(?i)^(accounts|login|auth|sso|id|signin)\.`)
	// Pages asked for by name that hold a password field by design: they are drawn.
	authPage = regexp.MustCompile(`(?i)(^|[/_.-])(log-?in|sign-?in|sign-?up|register|join|auth|sso|oauth2?|session|password|reset|account)([/_.?=-]|$)`)
)

// needsLogin says whether loading want ended on a sign-in page instead: the address changed, and the new one is
// a sign-in (its path, its query, or a sign-in host). Asking for a sign-in page itself is not needing one.
func needsLogin(want, got string) bool {
	w, err1 := url.Parse(want)
	g, err2 := url.Parse(got)
	if err1 != nil || err2 != nil || authPage.MatchString(w.Path) {
		return false
	}
	if g.Host == w.Host && strings.TrimRight(g.Path, "/") == strings.TrimRight(w.Path, "/") {
		return false
	}
	return loginPath.MatchString(g.Path) || loginPath.MatchString(g.RawQuery) && g.Path != w.Path || loginHost.MatchString(g.Host)
}

func mustPath(u string) string {
	p, _ := url.Parse(u)
	if p == nil {
		return ""
	}
	return p.Path
}

// fetchImages downloads each picture once, a few at a time, as base64 (SVG as its text, marked "svg:").
func fetchImages(ctx context.Context, urls []string) (map[string]string, []string) {
	const maxImages, maxBytes = 150, 10 << 20
	out, seen := map[string]string{}, map[string]bool{}
	var failed []string
	var mu sync.Mutex
	var wg sync.WaitGroup
	sem := make(chan struct{}, 6)
	client := &http.Client{Timeout: 20 * time.Second}
	for _, u := range urls {
		if seen[u] || len(seen) >= maxImages {
			continue
		}
		seen[u] = true
		wg.Add(1)
		go func(u string) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			data, svg, err := fetchImage(ctx, client, u, maxBytes)
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				failed = append(failed, u)
				return
			}
			if svg {
				out[u] = "svg:" + string(data)
			} else {
				out[u] = base64.StdEncoding.EncodeToString(data)
			}
		}(u)
	}
	wg.Wait()
	return out, failed
}

func fetchImage(ctx context.Context, c *http.Client, u string, max int64) ([]byte, bool, error) {
	if strings.HasPrefix(u, "data:") {
		head, body, ok := strings.Cut(u, ",")
		if !ok {
			return nil, false, errors.New("bad data URL")
		}
		svg := strings.Contains(head, "image/svg")
		if strings.HasSuffix(head, ";base64") {
			b, err := base64.StdEncoding.DecodeString(body)
			return b, svg, err
		}
		s, err := url.PathUnescape(body)
		return []byte(s), svg, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, false, err
	}
	// Some image hosts refuse a request that does not look like a browser's.
	req.Header.Set("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36")
	req.Header.Set("Accept", "image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8,*/*;q=0.5")
	res, err := c.Do(req)
	if err != nil {
		return nil, false, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, false, fmt.Errorf("%s", res.Status)
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, max+1))
	if err != nil || int64(len(b)) > max {
		return nil, false, errors.New("too big or unreadable")
	}
	return b, strings.Contains(res.Header.Get("Content-Type"), "svg") || looksSVG(u, b), nil
}

// figmaReads says whether Figma can make an image of these bytes: PNG, JPEG or GIF.
func figmaReads(b []byte) bool {
	return len(b) > 4 && (string(b[:4]) == "\x89PNG" || (b[0] == 0xFF && b[1] == 0xD8) || string(b[:4]) == "GIF8")
}

// hoverPrepJS picks the links and buttons a pointer could rest on (in page order, at most 150), notes how each looks,
// and turns transitions off so a forced :hover shows its end look at once. hoverReadJS(i) keeps what changed.
const hoverPrepJS = `(() => {
  const st = document.createElement("style");
  st.id = "__fmc_still";
  st.textContent = "*, *::before, *::after { transition: none !important; }";
  document.head.appendChild(st);
  const look = (e) => { const c = getComputedStyle(e); return { bg: c.backgroundColor, bgi: c.backgroundImage, color: c.color, bc: c.borderTopColor, op: c.opacity, sh: c.boxShadow, deco: c.textDecorationLine }; };
  const els = [...document.querySelectorAll("a[href], button, [role=button], input[type=submit], input[type=button], summary")].filter((e) => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.width * r.height < 250000 && getComputedStyle(e).visibility !== "hidden";
  }).slice(0, 150);
  els.forEach((e, i) => e.setAttribute("data-fmc-h", i));
  window.__fmcHover = {};
  window.__fmcRead = (i) => {
    const a = window.__fmcBase[i], b = look(els[i]), d = {};
    for (const k in a) if (a[k] !== b[k]) d[k] = b[k];
    if (Object.keys(d).length) { if (d.color) d.from = a.color; window.__fmcHover[i] = d; }
  };
  window.__fmcBase = els.map(look);
  return els.length;
})()`

// readHovers puts each link and button under a forced :hover and keeps how its look changes, for the capture to
// read (window.__fmcHover). Best effort: a page where it fails is still drawn, without hover states.
func readHovers(ctx context.Context, br *browser, sess string) {
	var n int
	if br.eval(ctx, sess, hoverPrepJS, &n) != nil || n == 0 {
		return
	}
	var doc struct {
		Root struct {
			NodeID int `json:"nodeId"`
		} `json:"root"`
	}
	var found struct {
		NodeIDs []int `json:"nodeIds"`
	}
	if br.send(ctx, sess, "DOM.enable", nil, nil) != nil || br.send(ctx, sess, "CSS.enable", nil, nil) != nil ||
		br.send(ctx, sess, "DOM.getDocument", map[string]any{"depth": 0}, &doc) != nil ||
		br.send(ctx, sess, "DOM.querySelectorAll", map[string]any{"nodeId": doc.Root.NodeID, "selector": "[data-fmc-h]"}, &found) != nil {
		return
	}
	// The marked elements come back in page order, which is the order they were marked in.
	for i, id := range found.NodeIDs {
		if br.send(ctx, sess, "CSS.forcePseudoState", map[string]any{"nodeId": id, "forcedPseudoClasses": []string{"hover"}}, nil) != nil {
			continue
		}
		br.eval(ctx, sess, fmt.Sprintf("window.__fmcRead(%d)", i), nil)
		br.send(ctx, sess, "CSS.forcePseudoState", map[string]any{"nodeId": id, "forcedPseudoClasses": []string{}}, nil)
	}
}

// convertJS draws a picture Chrome can read (WebP, AVIF, BMP...) on a canvas and returns it as PNG, or JPEG
// when it is large (a photo, where PNG would be several times bigger), base64. Run in a blank tab: no page's
// security policy stands between it and the data: address.
const convertJS = `(async (src) => {
  const bm = await createImageBitmap(await (await fetch(src)).blob());
  const c = new OffscreenCanvas(bm.width, bm.height);
  const x = c.getContext("2d");
  x.drawImage(bm, 0, 0);
  // A big picture goes as JPEG to stay light, unless it has see-through parts, which JPEG would paint black.
  let clear = false;
  if (bm.width * bm.height > 1000000) { const d = x.getImageData(0, 0, bm.width, bm.height).data; for (let i = 3; i < d.length && !clear; i += 4) clear = d[i] < 255; }
  const out = await c.convertToBlob(bm.width * bm.height > 1000000 && !clear ? { type: "image/jpeg", quality: 0.9 } : { type: "image/png" });
  const bytes = new Uint8Array(await out.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 32768) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
  return btoa(bin);
})`

// toFigmaFormats turns every picture Figma cannot read into one it can, in place, with Chrome's own decoders.
// It returns the addresses of those that could not be turned, which are dropped.
func toFigmaFormats(ctx context.Context, br *browser, images map[string]string) []string {
	var sess string
	var failed []string
	for u, v := range images {
		if strings.HasPrefix(v, "svg:") {
			continue
		}
		raw, err := base64.StdEncoding.DecodeString(v)
		if err == nil && figmaReads(raw) {
			continue
		}
		if sess == "" {
			if sess, err = br.newPage(ctx); err != nil {
				return failed
			}
			defer br.send(context.Background(), sess, "Page.close", nil, nil)
		}
		var out string
		arg, _ := json.Marshal("data:application/octet-stream;base64," + v)
		if err := br.eval(ctx, sess, convertJS+"("+string(arg)+")", &out); err != nil || out == "" {
			delete(images, u)
			failed = append(failed, u)
			continue
		}
		images[u] = out
	}
	return failed
}

// looksSVG says whether a picture is SVG markup, by its address or its first bytes.
func looksSVG(u string, data []byte) bool {
	if strings.HasSuffix(strings.ToLower(strings.SplitN(u, "?", 2)[0]), ".svg") {
		return true
	}
	head := strings.TrimSpace(string(data[:min(len(data), 256)]))
	return strings.HasPrefix(head, "<svg") || (strings.HasPrefix(head, "<?xml") && strings.Contains(head, "<svg"))
}

// importWeb captures the page and has the plugin in file draw it; the plugin window's button and the tool share it.
func importWeb(ctx context.Context, call func(command string, params any) (json.RawMessage, error), a webArgs) (json.RawMessage, error) {
	if err := a.check(); err != nil {
		return nil, err
	}
	shots, err := captureWeb(ctx, a)
	if err != nil {
		return nil, err
	}
	return call("import_web", map[string]any{"url": a.URL, "shots": shots, "components": a.Components == nil || *a.Components, "look": a.Look})
}

// pluginHook answers the plugin window's own requests: its Import web tab, and its checkpoint buttons.
func pluginHook(ctx context.Context, file bridge.FileInfo, raw json.RawMessage, call func(command string, params any) (json.RawMessage, error)) any {
	var head struct {
		Op string `json:"op"`
	}
	_ = json.Unmarshal(raw, &head)
	if strings.HasPrefix(head.Op, "record_") {
		return recordHook(ctx, file, head.Op, raw, call)
	}
	if head.Op != "import_web" {
		return checkpointHook(ctx, file, raw, call)
	}
	var a webArgs
	_ = json.Unmarshal(raw, &a)
	// Files chosen or dropped in the plugin window: written to a folder of their own, opened from there, then deleted.
	var given struct {
		Files   map[string]string `json:"files"`
		Entries []string          `json:"entries"` // the pages to draw, each beside the last
	}
	_ = json.Unmarshal(raw, &given)
	if len(given.Files) > 0 {
		return importFiles(ctx, call, a, given.Files, given.Entries)
	}
	out, err := importWeb(ctx, call, a)
	var login *loginError
	if errors.As(err, &login) {
		return map[string]any{"op": "import_web", "error": err.Error(), "login": login.At, "form": login.Form}
	}
	if err != nil {
		return map[string]any{"op": "import_web", "error": err.Error()}
	}
	return map[string]any{"op": "import_web", "result": out}
}

func registerWeb(s *mcp.Server, b *bridge.Router) {
	mcp.AddTool(s, &mcp.Tool{
		Name: "import_web",
		Description: "Bring a web page into Figma as editable layers: frames, text, pictures and SVG icons, with auto layout where the page's " +
			"own layout allows it exactly. It is loaded in the Chrome installed on this computer (headless) at each width asked for, " +
			"and drawn in new frames beside the page's content, one per width. Parts that repeat (buttons, " +
			"menu items, cards, icons) become components in a \"Components\" frame beside them, each use an instance keeping its own " +
			"words and pictures; the same kind in other looks or sizes are variants of one set. Links open their address in " +
			"Present, and links and buttons that change under the pointer get a State=Hover variant shown while hovering. " +
			"No AI work is needed: " +
			"pass the address and look at the result. A page behind a sign-in is not drawn: the call fails saying where it was sent; " +
			"tell the user to use Record a flow in the plugin's Import web tab, where they sign in themselves. Fonts missing from " +
			"this computer are replaced and listed in warnings.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, args webArgs) (*mcp.CallToolResult, any, error) {
		out, err := importWeb(ctx, func(command string, params any) (json.RawMessage, error) {
			return b.Call(ctx, args.fileTarget(), command, params, 3*time.Minute)
		}, args)
		if err != nil {
			return nil, nil, err
		}
		return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: string(out)}}}, nil, nil
	})
}
