package tools

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/hoangann2000/figma-mcp-console/internal/bridge"
)

func TestLinkTo(t *testing.T) {
	screens := []recordScreen{{url: "http://x/list", boxes: []recordBox{{Live: [4]float64{10, 10, 80, 30}, Drawn: [4]float64{50, 10, 80, 30}}}}, {url: "http://x/detail", boxes: []recordBox{{Live: [4]float64{10, 10, 80, 30}}}}}
	menu, item := recordClick{URL: "http://x/list", X: 11, Y: 10, W: 80, H: 30}, recordClick{URL: "http://x/list", X: 10, Y: 50, W: 80, H: 30}
	if l := linkTo(screens, 1, []recordClick{menu, item}); l == nil || l.From != 0 || l.X != 50 {
		t.Errorf("a click in a menu not captured is passed over for what opened it, on the screen it was on: %+v", l)
	}
	if l := linkTo(screens, 0, []recordClick{{URL: "http://x/list", X: 10, Y: 910, Top: 10, W: 80, H: 30, Stuck: true}}); l == nil || l.X != 50 {
		t.Errorf("a bar that stays in sight is found after scrolling: %+v", l)
	}
	if l := linkTo(screens, -1, []recordClick{item}); l != nil {
		t.Errorf("a click on nothing captured links nothing: %+v", l)
	}
}

func TestRecordingSteps(t *testing.T) {
	const u = "http://x/"
	box := func(y float64) []recordBox {
		b := [4]float64{0, y, 50, 20}
		return []recordBox{{b, b}}
	}
	click := func(y float64) []recordClick { return []recordClick{{URL: u, Y: y, W: 50, H: 20, Label: "b"}} }
	r := &recording{}
	step := func(look, why string, y float64, c []recordClick) {
		r.clicks = append(r.clicks, c...)
		base, _, _ := strings.Cut(look, "=") // what follows is in a field
		r.add(recordScreen{look: look, base: base, url: u, boxes: box(y)}, why)
	}
	step("a", "moved", 50, nil)
	step("a", "moved", 10, nil)       // the same screen once its styles came: its parts are where they are pressed now
	step("a", "moved", 10, click(99)) // a click that changed nothing
	step("b", "moved", 20, click(10))
	step("c", "moved", 30, click(20))
	step("a", "moved", 10, click(30)) // back to the first
	if len(r.screens) != 3 || r.at != 1 || fmt.Sprint(len(r.links), r.links[2].From, r.links[2].To) != "3 3 1" {
		t.Fatalf("coming back links to the screen already there: %d screens, at %d, links %+v", len(r.screens), r.at, r.links)
	}
	r.remove(2)
	if len(r.screens) != 2 || len(r.links) != 2 || r.links[0].From != 1 || r.links[0].To != 3 {
		t.Errorf("what led to a step left out leads on to the next: %+v", r.links)
	}
	step("a2", "typed", 10, nil)
	if len(r.screens) != 2 || r.screens[0].look != "a2" || r.screens[0].rev != 1 {
		t.Errorf("typing updates the screen typed on: %+v", r.screens)
	}
	step("menu", "moved", 40, click(10))
	step("a2=words", "moved+typed", 10, nil) // a press in the field closed the menu
	if len(r.screens) != 3 || r.screens[2].look != "menu" || r.screens[0].look != "a2=words" || r.at != 1 {
		t.Errorf("typing updates the screen that holds the field, not the open menu: %+v", r.screens)
	}
	step("c", "moved", 30, nil)
	step("a2", "moved", 10, nil)
	if len(r.screens) != 3 || r.screens[0].look != "a2=words" || r.at != 1 {
		t.Errorf("coming back to the emptied form keeps the words: %+v", r.screens)
	}
}

// A page is copied while it loads and again at rest: one screen, unless something was done in between.
func TestRecordLoadingOn(t *testing.T) {
	t0 := time.Now()
	r := &recording{}
	step := func(look string, act int, after time.Duration, early bool) {
		raw, _ := json.Marshal(map[string]any{"root": map[string]any{"k": "text", "text": look}})
		r.add(recordScreen{look: look, base: look, url: "http://x/" + look, sess: "t", act: act, added: t0.Add(after), early: early, shot: webShot{Page: raw}}, "moved")
	}
	want := func(what, looks string, at int) {
		t.Helper()
		var got []string
		for _, s := range r.screens {
			got = append(got, s.look)
		}
		if strings.Join(got, " ") != looks || r.at != at {
			t.Errorf("%s: %v at %d", what, got, r.at)
		}
	}
	step("a-half", 0, 0, true)
	step("a", 0, 3*time.Second, false)
	want("loaded, it takes the place of its half-loaded self", "a", 1)
	step("", 1, 4*time.Second, true)
	want("a page that shows nothing yet is no screen", "a", 1)
	step("b-half", 1, 5*time.Second, true)
	step("c", 2, 6*time.Second, false)
	want("left before it was loaded, it is kept as it was", "a b-half c", 3)
	step("a-again", 3, 7*time.Second, true)
	step("a", 3, 8*time.Second, false)
	want("loaded, it turns out to be the first", "a b-half c", 1)
	step("d", 4, 9*time.Second, false)
	step("e", 4, time.Minute, false)
	want("much later, a page that moves on by itself is another screen", "a b-half c d e", 6)
}

// Somebody quick, on pages that never finish asking their server: every page they pass is a step, linked.
func TestRecordQuick(t *testing.T) {
	if _, err := findChrome(); err != nil || os.Getenv("CI") != "" {
		t.Skip("no Chrome here, or on CI")
	}
	if os.Getenv("WEB_SHOW") == "" {
		recordFlags = []string{"--headless=new"}
	}
	stop := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		var n int
		if _, err := fmt.Sscanf(r.URL.Path, "/p%d", &n); err != nil {
			select { // a request that stays open
			case <-stop:
			case <-r.Context().Done():
			}
			return
		}
		fmt.Fprintf(w, `<title>P%d</title><a href="/p%d" style="position:absolute;left:40px;top:40px;width:100px;height:40px">Next</a><h1 style="margin-top:120px">Page %d</h1><script>fetch("/wait")</script>`, n, n+1, n)
	}))
	defer srv.Close()
	defer close(stop)
	defer StopRecording()
	ctx := context.Background()
	ask := func(op, more string) map[string]any {
		return recordHook(ctx, bridge.FileInfo{Key: "Q"}, op, json.RawMessage(`{"op":"`+op+`"`+more+`}`), nil).(map[string]any)
	}
	if s := ask("record_start", `,"url":"`+srv.URL+`/p1","width":1280,"text":{}`); s["state"] != "recording" {
		t.Fatalf("start: %v", s)
	}
	r := recorder.cur
	for i := 1; i <= 5; i++ {
		time.Sleep(1500 * time.Millisecond)
		if i == 5 {
			break
		}
		r.mu.Lock()
		tab := r.last
		r.mu.Unlock()
		for _, k := range []string{"mousePressed", "mouseReleased"} {
			r.br.send(ctx, tab, "Input.dispatchMouseEvent", map[string]any{"type": k, "x": 60, "y": 60, "button": "left", "clickCount": 1}, nil)
		}
	}
	r.settle(ctx)
	r.mu.Lock()
	defer r.mu.Unlock()
	var got []string
	for _, s := range r.screens {
		got = append(got, s.title)
	}
	if strings.Join(got, " ") != "P1 P2 P3 P4 P5" || len(r.links) != 4 {
		t.Errorf("steps %v, %d links", got, len(r.links))
	}
}

func TestStateOf(t *testing.T) {
	page := func(u string, words ...string) recordScreen {
		var kids []map[string]any
		for _, w := range words {
			kids = append(kids, map[string]any{"k": "text", "text": w})
		}
		raw, _ := json.Marshal(map[string]any{"root": map[string]any{"k": "box", "kids": kids}})
		return recordScreen{url: u, look: strings.Join(words, "|") + u, base: strings.Join(words, "|") + u, shot: webShot{Page: raw}}
	}
	list := page("http://x/a?p=1", "Nav", "List", "Row")
	for _, c := range []struct {
		s    recordScreen
		want bool
		why  string
	}{
		{page("http://x/a?p=1#m", "Nav", "List", "Row", "Menu"), true, "a menu adds to it"},
		{page("http://x/a?p=2", "Nav", "Other", "Things"), false, "another tab at the same address"},
		{page("http://x/b", "Nav", "List", "Row", "More"), false, "another address"},
	} {
		if stateOf(list, c.s) != c.want {
			t.Errorf("%s: %v", c.why, !c.want)
		}
	}
	nav := "a b c d e f g h i j k l m n o p q r s t"
	says := func(u, more string) recordScreen { return page(u, strings.Fields(nav+" "+more)...) }
	login, sig := "http://x/login?rid=1&v=", strings.Repeat("s", 40)
	f := &recording{}
	f.add(says(login+sig+"1", ""), "moved")
	f.add(page("http://x/google", "Google"), "moved")
	f.add(says(login+sig+"2", "Last-used"), "moved") // back, with a badge
	if len(f.screens) != 2 || f.at != 1 {
		t.Errorf("a page come back to, a little changed, is the same screen: %d at %d", len(f.screens), f.at)
	}
	f.add(says(login+sig+"3", "Wrong-password"), "moved") // sent, and back with an error
	f.add(page("http://x/google", "Google"), "moved")
	f.add(says("http://x/login?rid=2&v="+sig+"4", ""), "moved") // another one, by its id
	if len(f.screens) != 4 {
		t.Errorf("an error is a step, and so is the same page for another id: %d", len(f.screens))
	}
	r := &recording{}
	r.add(list, "moved")
	r.add(page("http://x/a", "Nav", "List", "Row", "Menu"), "moved")
	r.add(page("http://x/a", "Nav", "List", "Row", "Dialog"), "moved") // from the menu, but a state of the list
	r.add(page("http://x/b", "Detail"), "moved")
	if no := fmt.Sprint(r.numbers()); no != "[1 1.1 1.2 2]" {
		t.Errorf("numbers: %s", no)
	}
	r.remove(1)
	if no := fmt.Sprint(r.numbers()); no != "[1 1.1 2]" {
		t.Errorf("without the list its first state takes its place: %s", no)
	}
}

func TestPhotoGroups(t *testing.T) {
	n := func(x, y, w, h float64) map[string]any { return map[string]any{"x": x, "y": y, "w": w, "h": h} }
	g := photoGroups([]map[string]any{n(0, 0, 100, 100), n(10, 10, 20, 20), n(200, 0, 20, 20), n(0, 9000, 20, 20), n(0, 0, 0, 5)})
	if len(g) != 3 || len(g[0]) != 2 {
		t.Errorf("one over another, and one far below, are photographed apart; empty ones not at all: %v", g)
	}
}

// Drives a recording in the real Chrome, hidden, as a user would. Skipped where there is none, and on CI.
func TestRecordFlow(t *testing.T) {
	if _, err := findChrome(); err != nil || os.Getenv("CI") != "" {
		t.Skip("no Chrome here, or on CI")
	}
	if os.Getenv("WEB_SHOW") == "" { // set it to watch the window a user gets
		recordFlags = []string{"--headless=new"}
	}
	defer func() { recordFlags = nil }()
	const css = `<!doctype html><style>body{margin:0}a,button{position:absolute;left:40px;width:120px;height:40px;background:#06f;color:#fff}</style>`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// The strictest policy a page can have: the bar works under it.
		w.Header().Set("Content-Security-Policy", "default-src 'self' 'unsafe-inline'; require-trusted-types-for 'script'")
		if c, _ := r.Cookie("in"); r.URL.Path != "/signin" && c == nil {
			http.Redirect(w, r, "/signin", http.StatusFound)
			return
		}
		switch r.URL.Path {
		case "/signin":
			http.SetCookie(w, &http.Cookie{Name: "in", Value: "1"})
			fmt.Fprint(w, css+`<title>Sign in</title><a style="top:40px" href="/list">Sign in</a><input type="password">`)
		case "/list":
			fmt.Fprint(w, css+`<title>List</title><button style="top:40px" onclick="fetch('/words').then(r=>r.text()).then(t=>{const m=document.getElementById('m');m.textContent=t;m.hidden=false})">Menu</button>
<div id="m" hidden style="position:absolute;top:100px"></div><input style="position:absolute;top:250px;left:40px;height:30px"><a style="top:200px" href="/detail" target="_blank">Detail</a>
<script>addEventListener("pointerdown", () => { document.getElementById("m").hidden = true; })
// What somebody using the page would see of a capture: it resized, scrolled, or with parts gone.
window.seen = 0;
addEventListener("resize", () => seen++); addEventListener("scroll", () => seen++, true);
(function look() { for (const e of document.querySelectorAll("a, button, #__fmc_pill")) if (getComputedStyle(e).visibility !== "visible") seen++; requestAnimationFrame(look); })()</script>`)
		case "/words":
			time.Sleep(1500 * time.Millisecond) // slower than the page comes to rest
			fmt.Fprint(w, "Opened")
		default:
			fmt.Fprint(w, css+`<title>Detail</title><p>One row</p>`)
		}
	}))
	defer srv.Close()
	ctx := context.Background()
	file := bridge.FileInfo{Key: "F"}
	var drawn map[string]any
	fail := true
	ask := func(op, more string) map[string]any {
		return recordHook(ctx, file, op, json.RawMessage(`{"op":"`+op+`"`+more+`}`), func(command string, params any) (json.RawMessage, error) {
			if fail {
				fail = false
				return nil, errors.New("read-only")
			}
			b, _ := json.Marshal(params)
			json.Unmarshal(b, &drawn)
			return json.RawMessage(`{}`), nil
		}).(map[string]any)
	}
	until := func(what string, ok func(map[string]any) bool) map[string]any {
		t.Helper()
		for end := time.Now().Add(20 * time.Second); time.Now().Before(end); time.Sleep(100 * time.Millisecond) {
			if s := ask("record_status", ""); ok(s) {
				return s
			}
		}
		t.Fatalf("timed out: %s: %v", what, func() any {
			s := ask("record_status", "")
			for _, sc := range s["screens"].([]map[string]any) {
				delete(sc, "thumb")
			}
			return s
		}())
		return nil
	}
	list := func(s map[string]any) []map[string]any { l, _ := s["screens"].([]map[string]any); return l }
	titles := func(want string) func(map[string]any) bool {
		return func(s map[string]any) bool {
			var got []string
			for _, sc := range list(s) {
				name := sc["title"].(string)
				if sc["now"] == true {
					name = "*" + name
				}
				got = append(got, name)
			}
			return strings.Join(got, " ") == want && s["busy"] == false
		}
	}
	if s := ask("record_start", `,"url":"`+srv.URL+`/list","width":1280,"text":{"capture":"Capture","finish":"Finish"}`); s["state"] != "recording" {
		t.Fatalf("start: %v", s)
	}
	defer StopRecording()
	r := recorder.cur
	dir := r.br.dir
	tab := func() string { r.mu.Lock(); defer r.mu.Unlock(); return r.last }
	ready := func(title string) {
		t.Helper()
		for end := time.Now().Add(15 * time.Second); time.Now().Before(end); time.Sleep(100 * time.Millisecond) {
			var ok bool
			if r.br.eval(ctx, tab(), `document.title === "`+title+`" && !!document.getElementById("__fmc_pill")`, &ok) == nil && ok {
				return
			}
		}
		t.Fatalf("%s did not open with the bar in it", title)
	}
	click := func(x, y float64) {
		for _, k := range []string{"mousePressed", "mouseReleased"} {
			if err := r.br.send(ctx, tab(), "Input.dispatchMouseEvent", map[string]any{"type": k, "x": x, "y": y, "button": "left", "clickCount": 1}, nil); err != nil {
				t.Fatal(err)
			}
		}
	}
	ready("Sign in")
	until("the first page adds itself", titles("*Sign in"))
	click(60, 60)
	until("so does the page a click leads to", titles("Sign in *List"))
	click(60, 60)
	until("and a menu it opens, once its words have come from the server", titles("Sign in List *List"))
	// A press on the bar: the page closes its menu on any press it hears, and must not hear this one.
	var at []float64
	if err := r.br.eval(ctx, tab(), `(() => { const b = document.getElementById("__fmc_pill").getBoundingClientRect(); return [b.left + b.width * 0.45, b.top + b.height / 2]; })()` /* the Capture button, between the count and Finish */, &at); err != nil {
		t.Fatal(err)
	}
	click(at[0], at[1])
	until("the menu is still open: nothing new to capture", func(s map[string]any) bool { e, _ := s["error"].(string); return strings.Contains(e, "already") })
	// The bar is moved by its left end, where the count is.
	var was []float64
	r.br.eval(ctx, tab(), `(() => { const b = document.getElementById("__fmc_pill").getBoundingClientRect(); return [b.left, b.top]; })()`, &was)
	for _, m := range []struct {
		k    string
		x, y float64
	}{{"mousePressed", was[0] + 20, was[1] + 20}, {"mouseMoved", was[0] - 80, was[1] - 180}, {"mouseReleased", was[0] - 80, was[1] - 180}} {
		r.br.send(ctx, tab(), "Input.dispatchMouseEvent", map[string]any{"type": m.k, "x": m.x, "y": m.y, "button": "left", "buttons": 1, "clickCount": 1}, nil)
	}
	var now []float64
	r.br.eval(ctx, tab(), `(() => { const b = document.getElementById("__fmc_pill").getBoundingClientRect(); return [b.left, b.top]; })()`, &now)
	if len(now) != 2 || math.Abs(now[0]-(was[0]-100)) > 1 || math.Abs(now[1]-(was[1]-200)) > 1 {
		t.Errorf("the bar is dragged by its left end: from %v to %v", was, now)
	}
	var left int
	r.br.eval(ctx, tab(), `document.querySelectorAll("[data-fmc-h], [data-fmc-s], #__fmc_still, #__fmc_alone").length`, &left)
	if left != 0 {
		t.Errorf("a captured page is left as it was, %d marks remain", left)
	}
	click(60, 260) // a field: typing in it updates the screen it is on
	r.br.send(ctx, tab(), "Input.insertText", map[string]any{"text": "typed words"}, nil)
	until("typing", func(s map[string]any) bool {
		l := list(s)
		return len(l) == 3 && l[1]["now"] == true && strings.HasSuffix(l[1]["pic"].(string), ".1")
	})
	var seen int
	if err := r.br.eval(ctx, tab(), `window.seen + document.querySelectorAll("[data-fmc-l]").length`, &seen); err != nil || seen != 0 {
		t.Errorf("captures show on the page in use: %d %v", seen, err)
	}
	click(60, 220) // opens a new tab
	ready("Detail")
	s := until("a new tab", titles("Sign in List List *Detail"))
	if l := list(s); l[3]["via"] != "Detail" || l[0]["thumb"] == "" {
		t.Errorf("the plugin shows each screen and what led to it: %v", l[3]["via"])
	}
	first := list(s)[0]["id"].(int)
	if s := ask("record_remove", fmt.Sprintf(`,"id":%d`, first)); len(list(s)) != 3 {
		t.Errorf("a step can be left out: %v", len(list(s)))
	}

	if s := ask("record_finish", ""); s["error"] != "read-only" || s["state"] != "recording" || len(list(s)) != 3 {
		t.Errorf("a drawing that fails loses nothing: %v %v", s["error"], s["state"])
	}
	if s := ask("record_start", `,"url":"`+srv.URL+`/list","width":1280`); s["state"] != "recording" || len(list(s)) != 3 || !strings.Contains(fmt.Sprint(s["error"]), "already") {
		t.Errorf("starting another shows the one going on, to finish or discard: %v %v", s["state"], s["error"])
	}
	if s := ask("record_finish", ""); s["result"] == nil || s["state"] != "idle" {
		t.Fatalf("finish: %v", s)
	}
	shots := drawn["shots"].([]any)
	page := func(i int) string { b, _ := json.Marshal(shots[i].(map[string]any)["page"]); return string(b) }
	if strings.Contains(page(0), "Opened") || !strings.Contains(page(1), "Opened") || strings.Contains(page(1), "Finish") {
		t.Error("each screen is drawn as it stood, the open menu too, without the bar")
	}
	if !strings.Contains(page(0), "typed words") || strings.Contains(page(1), "typed words") {
		t.Error("the words typed are on the screen")
	}
	flow := drawn["flow"].(map[string]any)
	if of := fmt.Sprint(flow["of"]); of != "[-1 0 -1]" {
		t.Errorf("the open menu is a state of the list, the detail a screen: %s", of)
	}
	var got []string
	for _, l := range flow["links"].([]any) {
		l := l.(map[string]any)
		got = append(got, fmt.Sprint(l["from"], ">", l["to"], "@", l["y"]))
	}
	if g := strings.Join(got, " "); g != "0>1@40 0>2@200" {
		t.Errorf("links: %s", g)
	}
	if !strings.HasPrefix(flow["page"].(string), "Flow · 127.0.0.1") {
		t.Errorf("the flow's own page: %v", flow["page"])
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Errorf("the profile, with its sign-in, is deleted: %v", err)
	}
}

// Typing is not interrupted by a copy, and no word of it is lost when the form is sent at once.
func TestRecordTyping(t *testing.T) {
	if _, err := findChrome(); err != nil {
		t.Skip(err)
	}
	if os.Getenv("WEB_SHOW") == "" {
		recordFlags = []string{"--headless=new"}
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		if r.URL.Path == "/done" {
			fmt.Fprint(w, `<title>Done</title><p>Sent</p>`)
			return
		}
		fmt.Fprint(w, `<title>Form</title><form action="/done"><input id="a" name="a" style="position:absolute;top:40px;left:40px;width:200px;height:30px"><input type="password" style="position:absolute;top:100px;left:40px;width:200px;height:30px"><button style="position:absolute;top:160px;left:40px;width:100px;height:40px">Send</button></form>
<script>window.copies = 0; new MutationObserver((l) => { if (l.some((m) => m.attributeName === "data-fmc-l" && m.target.id === "a" && m.oldValue === null)) copies++; }).observe(document, { subtree: true, attributes: true, attributeOldValue: true });</script>`)
	}))
	defer srv.Close()
	ctx := context.Background()
	ask := func(op, more string) map[string]any {
		return recordHook(ctx, bridge.FileInfo{Key: "T"}, op, json.RawMessage(`{"op":"`+op+`"`+more+`}`), nil).(map[string]any)
	}
	for _, how := range []string{"enter", "press", "mouse"} {
		if s := ask("record_start", `,"url":"`+srv.URL+`/","width":1280,"text":{}`); s["state"] != "recording" {
			t.Fatalf("start: %v", s)
		}
		r := recorder.cur
		tab := func() string { r.mu.Lock(); defer r.mu.Unlock(); return r.last }
		until := func(what string, ok func() bool) {
			t.Helper()
			for end := time.Now().Add(15 * time.Second); time.Now().Before(end); time.Sleep(50 * time.Millisecond) {
				r.mu.Lock()
				done := ok()
				r.mu.Unlock()
				if done {
					return
				}
			}
			t.Fatalf("%s: timed out: %s", how, what)
		}
		mouse := func(kind string, x, y float64) {
			p := map[string]any{"type": kind, "x": x, "y": y}
			if kind != "mouseMoved" {
				p["button"], p["clickCount"] = "left", 1
			}
			r.br.send(ctx, tab(), "Input.dispatchMouseEvent", p, nil)
		}
		press := func(x, y float64) { mouse("mousePressed", x, y); mouse("mouseReleased", x, y) }
		typeIn := func(words string) {
			for _, c := range words {
				r.br.send(ctx, tab(), "Input.insertText", map[string]any{"text": string(c)}, nil)
			}
		}
		copies := func() (n int) { r.br.eval(ctx, tab(), `window.copies`, &n); return }
		has := func(i int, words string) bool {
			return len(r.screens) > i && strings.Contains(string(r.screens[i].shot.Page), words)
		}
		until("the form", func() bool { return len(r.screens) == 1 })
		before := copies()
		press(60, 55)
		time.Sleep(500 * time.Millisecond)
		typeIn("first ")
		time.Sleep(1500 * time.Millisecond) // a pause to think
		typeIn("last")
		time.Sleep(700 * time.Millisecond)
		if n := copies() - before; n != 0 {
			t.Errorf("%s: the page was copied %d times while typing", how, n)
		}
		switch how {
		case "mouse":
			mouse("mouseMoved", 300, 300)
			mouse("mouseMoved", 340, 340)
			until("copied on reaching for the mouse", func() bool { return has(0, "first last") })
			if n := copies() - before; n != 1 {
				t.Errorf("copied %d times on reaching for the mouse", n)
			}
			StopRecording()
			continue
		case "enter":
			for _, k := range []string{"keyDown", "keyUp"} {
				r.br.send(ctx, tab(), "Input.dispatchKeyEvent", map[string]any{"type": k, "key": "Enter", "code": "Enter", "text": "\r", "windowsVirtualKeyCode": 13}, nil)
			}
		case "press":
			press(60, 180)
		}
		until("the next screen", func() bool { return len(r.screens) == 2 && len(r.links) == 1 })
		r.mu.Lock()
		if !has(0, "first last") || !has(1, "Sent") || r.screens[0].title != "Form" {
			t.Errorf("%s: the form is kept with every word typed", how)
		}
		if l := r.links[0]; l.From != 1 || l.To != 2 || l.Y != 160 {
			t.Errorf("%s: link %+v", how, l)
		}
		r.mu.Unlock()
		StopRecording()
	}
}

// Stuck or wrong, a recording can be cleared, also while it is drawn, and another started at once.
func TestRecordClear(t *testing.T) {
	if _, err := findChrome(); err != nil {
		t.Skip(err)
	}
	if os.Getenv("WEB_SHOW") == "" {
		recordFlags = []string{"--headless=new"}
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprint(w, `<title>A</title><p>Words</p>`)
	}))
	defer srv.Close()
	defer StopRecording()
	drawing, stuck := make(chan struct{}), make(chan struct{})
	ask := func(op, more string) map[string]any {
		return recordHook(context.Background(), bridge.FileInfo{Key: "C"}, op, json.RawMessage(`{"op":"`+op+`"`+more+`}`), func(string, any) (json.RawMessage, error) {
			close(drawing)
			<-stuck
			return nil, errors.New("Figma gave up")
		}).(map[string]any)
	}
	start := func() {
		t.Helper()
		if s := ask("record_start", `,"url":"`+srv.URL+`","width":1280,"text":{}`); s["state"] != "recording" || s["error"] != nil {
			t.Fatalf("start: %v %v", s["state"], s["error"])
		}
	}
	start()
	for end := time.Now().Add(15 * time.Second); len(ask("record_status", "")["screens"].([]map[string]any)) == 0; time.Sleep(100 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("nothing captured")
		}
	}
	finished := make(chan map[string]any)
	go func() { finished <- ask("record_finish", "") }()
	<-drawing
	if s := ask("record_cancel", ""); s["state"] != "idle" {
		t.Errorf("cleared while drawing: %v", s)
	}
	start()
	close(stuck)
	if s := <-finished; s["state"] != "idle" || s["screens"] != nil {
		t.Errorf("the drawing that fails later does not bring the cleared one back: %v", s)
	}
	if s := ask("record_status", ""); s["state"] != "recording" || s["error"] != nil {
		t.Errorf("the new one goes on: %v %v", s["state"], s["error"])
	}
}
