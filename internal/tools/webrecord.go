package tools

import (
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"math"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/hoangann2000/figma-mcp-console/internal/bridge"
)

// Recording a flow: a Chrome window the user drives (and signs in with), in a
// profile of its own that is deleted at the end. Whatever they do that leads to
// another screen adds it by itself, read as it stands and linked from the
// element that led to it; coming back to one links to it, and typing updates
// the one typed on. The plugin window asks for everything, including, every
// second, how it is going.

//go:embed webrecord.js
var webRecordJS string

const (
	maxRecorded = 30
	// How long a page at rest is given to finish what it is still asking its server for.
	recordPatience = 6 * time.Second
	// How long a screen on which nothing was done may turn into another and still be the same one, loading on.
	recordLoading = 20 * time.Second
	// The plugin window asks less often while it is hidden, but at least once a minute.
	recordForgotten = 10 * time.Minute
)

// recordFlags are more flags for the recording's Chrome: tests keep it hidden.
var recordFlags []string

type recordClick struct {
	T      string   `json:"t"`
	Why    string   `json:"why"`
	K      string   `json:"k"`
	Early  bool     `json:"early"` // the page may still be loading
	Values []string `json:"values"`
	URL    string   `json:"url"`
	X      float64  `json:"x"`
	Y      float64  `json:"y"`
	W      float64  `json:"w"`
	H      float64  `json:"h"`
	Label  string   `json:"label"`
	Stuck  bool     `json:"stuck"` // it stays in sight as the page scrolls
	Top    float64  `json:"top"`   // where in the window
}

// recordLink says which part of one screen led to another: by their ids here, by their places when drawn.
type recordLink struct {
	From  int     `json:"from"`
	To    int     `json:"to"`
	X     float64 `json:"x"`
	Y     float64 `json:"y"`
	W     float64 `json:"w"`
	H     float64 `json:"h"`
	Label string  `json:"label"`
}

type recordScreen struct {
	id    int
	rev   int       // counts up when typing updates it
	via   string    // what was clicked to get here
	of    int       // the id of the screen this is a state of: the same with a menu open, or an error; 0 for none
	look  string    // what it shows, to know it again
	base  string    // the same, whatever its fields hold
	src   int       // the id of the screen it was reached from
	sess  string    // the tab it was first seen in
	act   int       // how many things had been done by then
	added time.Time // and when that was
	early bool      // copied while the page may still be loading
	shot  webShot
	url   string
	title string
	thumb string
	boxes []recordBox
}

type recording struct {
	file  string
	width int
	br    *browser
	copy  *copyReader
	press string        // how the arrows say what was pressed
	ask   chan struct{} // the plugin window's Capture button
	work  sync.Mutex    // held while a screen is read, and while the flow is drawn

	mu      sync.Mutex
	state   string // recording, ready (finished from Chrome, to be drawn), drawing, stopped (Chrome is gone; what was captured is kept)
	busy    bool
	err     string
	polled  time.Time
	pages   map[string]bool // open tabs, by session
	last    string          // the tab last used
	screens []recordScreen
	links   []recordLink
	clicks  []recordClick // since the last capture
	at      int           // the id of the screen the user is on
	nextID  int
	left    recordScreen // the screen taken out while the user was on it: it does not come back as it loads on
	newest  recordScreen // the last one copied, perhaps not read yet
	jobs    chan func()  // what happened, in order: copying is quick, reading the copies is not
	seen    []string     // the controls an AI driving this was last told of, by number

	// Used by the jobs alone.
	copied   *pageCopy // the last copy, and the id of the screen it shows
	copiedAs int

	// Used by run alone.
	acts    int                   // how many things were done
	asking  map[string]string     // requests not answered yet: their tab
	resting map[string]recordRest // tabs at rest but for those
}

type recordRest struct {
	why   string
	since time.Time
}

var recorder struct {
	sync.Mutex
	cur *recording
}

// StopRecording closes a recording's Chrome and deletes its profile, which may hold a sign-in. Call before exiting.
func StopRecording() {
	recorder.Lock()
	defer recorder.Unlock()
	if recorder.cur != nil {
		recorder.cur.close()
		recorder.cur = nil
	}
}

func startRecording(ctx context.Context, file, pageURL string, width int, text map[string]string) (*recording, error) {
	a := webArgs{URL: pageURL, Widths: []int{width}}
	if err := a.check(); err != nil {
		return nil, err
	}
	recorder.Lock()
	defer recorder.Unlock()
	if recorder.cur != nil {
		return nil, errors.New("a flow is already being recorded: finish or discard it first")
	}
	reader, err := newCopyReader(ctx)
	if err != nil {
		return nil, err
	}
	br, err := startBrowser(ctx, make(chan cdpMsg, 4096), append([]string{fmt.Sprintf("--window-size=%d,%d", max(width, 520), 940),
		// The window stays awake behind Figma's: captures can be asked for from there.
		"--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-background-timer-throttling"}, recordFlags...)...)
	if err != nil {
		reader.br.Close()
		return nil, err
	}
	r := &recording{file: file, width: width, br: br, copy: reader, ask: make(chan struct{}, 1), state: "recording", jobs: make(chan func(), 1024), polled: time.Now(), pages: map[string]bool{}, asking: map[string]string{}, resting: map[string]recordRest{}}
	r.press = text["press"]
	words, _ := json.Marshal(text)
	acts, _ := json.Marshal(recordActs)
	script := strings.NewReplacer("__FMC_TEXT__", string(words), "__FMC_ACTS__", string(acts)).Replace(webRecordJS)
	first := make(chan string, 1)
	go r.run(script, first)
	go r.read()
	fail := func(err error) (*recording, error) { r.close(); return nil, err }
	// Every tab, those the page opens too, waits until the bar is set up in it.
	if err := br.send(ctx, "", "Target.setAutoAttach", map[string]any{"autoAttach": true, "waitForDebuggerOnStart": true, "flatten": true}, nil); err != nil {
		return fail(err)
	}
	select {
	case sess := <-first:
		var nav struct {
			ErrorText string `json:"errorText"`
		}
		if err := br.send(ctx, sess, "Page.navigate", map[string]any{"url": a.URL}, &nav); err != nil {
			return fail(err)
		}
		if nav.ErrorText != "" {
			return fail(fmt.Errorf("could not open %s: %s", a.URL, nav.ErrorText))
		}
	case <-time.After(15 * time.Second):
		return fail(errors.New("Chrome opened without a tab"))
	}
	recorder.cur = r
	return r, nil
}

// read does the slow part, so that the next page is copied while the last one is still being read.
func (r *recording) read() {
	for {
		select {
		case <-r.copy.br.done:
			return
		case job := <-r.jobs:
			r.work.Lock()
			job()
			r.work.Unlock()
		}
	}
}

// later has read do job once what came before is read.
func (r *recording) later(job func()) {
	select {
	case r.jobs <- job:
	case <-r.copy.br.done:
	}
}

// settle waits until everything copied so far is read.
func (r *recording) settle(ctx context.Context) {
	done := make(chan struct{})
	select {
	case r.jobs <- func() { close(done) }:
	case <-ctx.Done():
		return
	}
	select {
	case <-done:
	case <-r.copy.br.done:
	case <-ctx.Done():
	case <-time.After(time.Minute):
	}
}

// run handles what happens in Chrome, one thing at a time, until it is closed.
func (r *recording) run(script string, first chan string) {
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	for {
		select {
		case <-r.br.done:
			r.gone()
			return
		case <-tick.C:
			r.mu.Lock()
			forgotten := time.Since(r.polled) > recordForgotten
			r.mu.Unlock()
			if forgotten {
				dropRecording(r)
				return
			}
			for sess, w := range r.resting {
				if time.Since(w.since) > recordPatience {
					r.again(sess)
				}
			}
		case <-r.ask:
			r.capture(r.visible(), "asked", "", false)
		case m := <-r.br.events:
			r.event(m, script, first)
		}
	}
}

func (r *recording) event(m cdpMsg, script string, first chan string) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	switch m.Method {
	case "Target.attachedToTarget":
		var p struct {
			SessionID  string `json:"sessionId"`
			TargetInfo struct {
				Type string `json:"type"`
			} `json:"targetInfo"`
		}
		_ = json.Unmarshal(m.Params, &p)
		if p.TargetInfo.Type == "page" {
			r.setUp(ctx, p.SessionID, script)
			r.mu.Lock()
			r.pages[p.SessionID], r.last = true, p.SessionID
			r.mu.Unlock()
		}
		r.br.send(ctx, p.SessionID, "Runtime.runIfWaitingForDebugger", nil, nil)
		if p.TargetInfo.Type == "page" {
			select {
			case first <- p.SessionID:
			default:
			}
		}
	case "Target.detachedFromTarget":
		var p struct {
			SessionID string `json:"sessionId"`
		}
		_ = json.Unmarshal(m.Params, &p)
		r.mu.Lock()
		was := r.pages[p.SessionID]
		delete(r.pages, p.SessionID)
		none := was && len(r.pages) == 0
		r.mu.Unlock()
		if none { // on a Mac, Chrome runs on after its last window is closed
			r.gone()
		}
	case "Network.requestWillBeSent", "Network.loadingFinished", "Network.loadingFailed":
		var p struct {
			RequestID string `json:"requestId"`
			Type      string `json:"type"`
		}
		_ = json.Unmarshal(m.Params, &p)
		if m.Method == "Network.requestWillBeSent" {
			if p.Type == "XHR" || p.Type == "Fetch" {
				r.asking[p.RequestID] = m.SessionID
			}
		} else if sess, ok := r.asking[p.RequestID]; ok {
			delete(r.asking, p.RequestID)
			if _, ok := r.resting[sess]; ok && !r.waits(sess) {
				r.again(sess)
			}
		}
	case "Runtime.bindingCalled":
		var p struct {
			Payload string `json:"payload"`
		}
		var c recordClick
		if json.Unmarshal(m.Params, &p) != nil || json.Unmarshal([]byte(p.Payload), &c) != nil {
			return
		}
		r.mu.Lock()
		r.last = m.SessionID
		r.mu.Unlock()
		switch c.T {
		case "act":
			r.acts++
		case "click":
			r.later(func() {
				r.mu.Lock()
				r.clicks = append(r.clicks, c)
				r.mu.Unlock()
			})
		case "capture":
			r.capture(m.SessionID, "asked", "", false)
		case "fields":
			r.later(func() { r.fill(c.K, c.Values) })
		case "settled":
			if c.Early {
				r.capture(m.SessionID, c.Why, c.K, true)
				return
			}
			w, waited := r.resting[m.SessionID]
			if !waited {
				w = recordRest{since: time.Now()}
			}
			why := c.Why
			if w.why != "" && w.why != why {
				why = "moved+typed"
			}
			if r.waits(m.SessionID) && time.Since(w.since) < recordPatience {
				if !waited { // the page may be gone by the time it has its answers
					r.capture(m.SessionID, why, c.K, true)
				}
				w.why = why
				r.resting[m.SessionID] = w
				return
			}
			delete(r.resting, m.SessionID)
			r.capture(m.SessionID, why, c.K, false)
		case "hello":
			// Another page: what the one before still asked for no longer matters.
			delete(r.resting, m.SessionID)
			r.bar(ctx, m.SessionID)
		case "finish":
			r.mu.Lock()
			r.busy = true
			r.mu.Unlock()
			r.bar(ctx, m.SessionID)
			r.later(func() {
				r.mu.Lock()
				r.busy = false
				if len(r.screens) > 0 && r.state == "recording" {
					r.state = "ready"
				}
				r.mu.Unlock()
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				r.bar(ctx, m.SessionID)
			})
		}
	}
}

// waits says whether a tab is still asking its server for something.
func (r *recording) waits(sess string) bool {
	for _, s := range r.asking {
		if s == sess {
			return true
		}
	}
	return false
}

// again has a tab say anew when it is at rest, now that its answers are in (or are not waited for any longer).
func (r *recording) again(sess string) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	w := r.resting[sess]
	if r.br.eval(ctx, sess, fmt.Sprintf(`(() => { const b = document.getElementById("__fmc_pill"); if (b) b.dataset.again = "%s:%d"; })()`, w.why, time.Now().UnixNano()), nil) != nil || time.Since(w.since) > 2*recordPatience {
		delete(r.resting, sess)
	}
}

// setUp prepares a tab that waits to start. It answers nothing until it runs, so nothing is waited for.
func (r *recording) setUp(ctx context.Context, sess, script string) {
	r.br.post(ctx, sess, "Page.enable", nil)
	r.br.post(ctx, sess, "Runtime.enable", nil)
	r.br.post(ctx, sess, "Network.enable", nil)
	r.br.post(ctx, sess, "Runtime.addBinding", map[string]any{"name": "__fmcSend", "executionContextName": "fmc"})
	r.br.post(ctx, sess, "Page.addScriptToEvaluateOnNewDocument", map[string]any{"source": script, "worldName": "fmc", "runImmediately": true})
	// A window cannot be as narrow as a phone: the page is, inside it.
	if r.width < 520 {
		r.br.post(ctx, sess, "Emulation.setDeviceMetricsOverride", map[string]any{"width": r.width, "height": 0, "deviceScaleFactor": 0, "mobile": true})
	}
}

// gone: the user closed Chrome. What was captured is kept, and drawn only when they press Finish and draw.
func (r *recording) gone() {
	r.later(func() {
		r.mu.Lock()
		defer r.mu.Unlock()
		if r.state == "recording" {
			r.state, r.busy = "stopped", false
		}
	})
}

// visible is the tab in front.
func (r *recording) visible() string {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	r.mu.Lock()
	last := r.last
	var pages []string
	for s := range r.pages {
		pages = append(pages, s)
	}
	r.mu.Unlock()
	for _, s := range append([]string{last}, pages...) {
		var seen bool
		if r.br.eval(ctx, s, `document.visibilityState === "visible"`, &seen) == nil && seen {
			return s
		}
	}
	return last
}

// bar writes the count on the bar in the page.
func (r *recording) bar(ctx context.Context, sess string) {
	r.mu.Lock()
	n, busy := len(r.screens), ""
	if r.busy || r.state != "recording" {
		busy = "1"
	}
	r.mu.Unlock()
	r.br.eval(ctx, sess, fmt.Sprintf(`(() => { const b = document.getElementById("__fmc_pill"); if (b) { b.dataset.n = "%d"; b.dataset.busy = "%s"; } })()`, n, busy), nil)
}

// capture copies the screen in sess, and has the copy read. why: asked (a Capture button), moved (something done may
// have led to another screen), typed (the same screen, with other words in it) or moved+typed.
// k says which page it was, and how much was done on it, when this was asked for.
func (r *recording) capture(sess, why, k string, early bool) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	asked := why == "asked"
	r.mu.Lock()
	if r.state != "recording" {
		r.busy = r.busy && !asked
		r.mu.Unlock()
		return
	}
	// Only a capture the user asked for shows on the bar and in the plugin: the rest goes unnoticed.
	r.busy, r.err = r.busy || asked, ""
	r.mu.Unlock()
	if asked {
		r.bar(ctx, sess)
	}
	p, err := takeCopy(ctx, r.br, sess, asked)
	s := recordScreen{sess: sess, act: r.acts, added: time.Now(), early: early}
	if asked {
		s.act = -1 // kept as it is, whatever it turns into
	} else if err != nil {
		return // left while it was being copied, it is no screen: the next one reports itself
	} else if p.K != k {
		// Something was done since. On another page, that one reports itself; what was typed, fill has.
		was, n, _ := strings.Cut(k, ":")
		is, m, _ := strings.Cut(p.K, ":")
		if was != is || why == "typed" {
			return
		}
		a, _ := strconv.Atoi(n)
		b, _ := strconv.Atoi(m)
		s.act += b - a
	}
	r.mu.Lock()
	r.newest = s
	r.mu.Unlock()
	r.later(func() { r.keep(sess, why, p, s, err) })
}

// keep reads a copy and files the screen it shows.
func (r *recording) keep(sess, why string, p *pageCopy, s recordScreen, err error) {
	r.mu.Lock()
	newer := s.early && r.newest.added.After(s.added) && r.newest.follows(s)
	r.mu.Unlock()
	if newer && why == "moved" {
		return // the same screen, further on, is waiting to be read
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	if err == nil {
		s.url, s.title = p.At.Href, p.At.Title
		s.shot, s.thumb, s.boxes, err = r.copy.read(ctx, p, r.width)
		s.look, s.base = lookAt(s.shot)
	}
	r.mu.Lock()
	if why == "asked" {
		r.busy = false
	}
	if err == nil {
		r.add(s, why)
		// Not added (the flow is full): the copy shows no screen.
		r.copied, r.copiedAs = nil, 0
		if i := r.index(r.at); i >= 0 && (r.screens[i].look == s.look || r.screens[i].base == s.base) {
			r.copied, r.copiedAs = p, r.at
		}
	} else {
		r.err = "this screen could not be captured: " + err.Error()
	}
	r.mu.Unlock()
	r.bar(ctx, sess)
}

// fill updates the screen last copied with the words its fields held when something was pressed.
func (r *recording) fill(k string, values []string) {
	page := func(k string) string { at, _, _ := strings.Cut(k, ":"); return at }
	if r.copied == nil || page(k) != page(r.copied.K) || !r.copied.fill(values) {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	shot, thumb, boxes, err := r.copy.read(ctx, r.copied, r.width)
	r.mu.Lock()
	defer r.mu.Unlock()
	i := r.index(r.copiedAs)
	if err != nil || i < 0 || r.state != "recording" {
		return // the screen stays as it was
	}
	s := &r.screens[i]
	s.shot, s.thumb, s.boxes = shot, thumb, boxes
	s.look, s.base = lookAt(shot)
	s.rev++
}

// add files a screen just read; r.mu is held.
func (r *recording) add(s recordScreen, why string) {
	if why != "asked" && s.follows(r.left) {
		return
	}
	same, now := -1, r.index(r.at)
	for i := range r.screens {
		if r.screens[i].look == s.look && (same < 0 || i == now) {
			same = i
		}
	}
	// The same screen again: where its parts stand is taken from the later copy. A copy taken while the page was still
	// loading its styles has them elsewhere, and a press on them would not be known.
	if same >= 0 && !s.early && len(s.boxes) > 0 {
		r.screens[same].boxes = s.boxes
	}
	if same >= 0 && same == now {
		if why == "asked" {
			r.err = "this screen is already in the flow"
		}
		return // the clicks are kept: one may be what a slow page is still answering
	}
	if same < 0 && (why == "moved" || why == "moved+typed") {
		same = r.back(s, now)
	}
	// Half loaded, it may look like another screen by chance, or show nothing yet: it is told once it is at rest.
	if s.early && why != "typed" && (same >= 0 || len(says(s)) == 0) {
		return
	}
	if now >= 0 && (why == "moved" || why == "moved+typed") && s.follows(r.screens[now]) {
		for i := range r.screens {
			if same < 0 && r.screens[i].base == s.base && i != now {
				same = i
			}
		}
		if same < 0 {
			s.src = r.screens[now].src
			of := r.parent(s)
			r.replace(now, s)
			r.screens[now].of = of
			return
		}
		// Loaded, it turns out to be a screen already there.
		was, id := r.at, r.screens[same].id
		for i := range r.links {
			if r.links[i].To == was {
				r.links[i].To = id
			}
		}
		r.remove(was)
		r.at = id
		return
	}
	if same < 0 && why != "asked" {
		for i := range r.screens {
			if r.screens[i].base == s.base && (same < 0 || i == now) {
				same = i
			}
		}
		if same < 0 && why == "typed" {
			same = now // what typing brought up, such as suggestions, belongs to the screen typed on
		}
		// Only typing changes a screen already there: coming back to a form now empty keeps what it held.
		if same >= 0 && why != "moved" {
			r.replace(same, s)
		}
		if same >= 0 && same == now {
			return
		}
	}
	link := linkTo(r.screens, now, r.clicks)
	if same < 0 {
		if len(r.screens) >= maxRecorded {
			r.err = fmt.Sprintf("a flow holds at most %d screens: finish this one", maxRecorded)
			return
		}
		r.nextID++
		s.id = r.nextID
		if link != nil {
			s.via = link.Label
		}
		from := now
		if link != nil {
			from = link.From
		}
		if from >= 0 {
			s.src = r.screens[from].id
			s.of = r.parent(s)
		}
		r.screens = append(r.screens, s)
		same = len(r.screens) - 1
	}
	r.at, r.clicks = r.screens[same].id, nil
	if link == nil || link.From == same {
		return
	}
	link.From, link.To = r.screens[link.From].id, r.at
	for i, l := range r.links {
		if l.From == link.From && math.Abs(l.X-link.X)+math.Abs(l.Y-link.Y)+math.Abs(l.W-link.W)+math.Abs(l.H-link.H) < 6 {
			r.links[i] = *link // one part opens one screen: the last it led to
			return
		}
	}
	r.links = append(r.links, *link)
}

// back finds the screen that s, come to from another page, is again: at the same address, and saying nearly the same.
// One may have changed a little meanwhile, such as a "Last used" beside a button. -1 for none.
func (r *recording) back(s recordScreen, now int) int {
	if now < 0 || s.url == "" || samePlace(r.screens[now].url, s.url, false) {
		return -1
	}
	best, most := -1, 0.9
	is := says(s)
	for i, p := range r.screens {
		if !samePlace(p.url, s.url, true) {
			continue
		}
		was := says(p)
		if k := min(kept(was, is), kept(is, was)); k > most {
			best, most = i, k
		}
	}
	return best
}

var recordUUID = regexp.MustCompile(`^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$`)

// samePlace says whether two addresses have the same host and path and, if query, ask for the same: a long value made
// anew on every visit (a signature) does not count, an id does.
func samePlace(a, b string, query bool) bool {
	u, errA := url.Parse(a)
	v, errB := url.Parse(b)
	if errA != nil || errB != nil || u.Host != v.Host || u.Path != v.Path {
		return false
	}
	p, q := u.Query(), v.Query()
	if !query {
		return true
	}
	if len(p) != len(q) {
		return false
	}
	made := func(s string) bool { return len(s) >= 32 && !recordUUID.MatchString(s) }
	for k := range p {
		if x, y := p.Get(k), q.Get(k); !q.Has(k) || (x != y && !(made(x) && made(y))) {
			return false
		}
	}
	return true
}

// kept is how much of what one screen says another says too, from 0 to 1.
func kept(was, is map[string]int) float64 {
	all, same := 0, 0
	for v, n := range was {
		all += n
		same += min(n, is[v])
	}
	if all == 0 {
		return 0
	}
	return float64(same) / float64(all)
}

// follows says whether s is p a little later, with nothing done in between.
func (s recordScreen) follows(p recordScreen) bool {
	return s.sess != "" && s.sess == p.sess && s.act == p.act && s.added.Sub(p.added) < recordLoading
}

// replace updates the screen at i to what s shows.
func (r *recording) replace(i int, s recordScreen) {
	old := r.screens[i]
	s.id, s.rev, s.via, s.of, s.src = old.id, old.rev+1, old.via, old.of, old.src
	s.sess, s.act, s.added = old.sess, old.act, old.added
	r.screens[i] = s
}

// parent is the id of the screen that s, reached from s.src, is a state of; 0 for none.
func (r *recording) parent(s recordScreen) int {
	from := r.index(s.src)
	if from < 0 {
		return 0
	}
	if p := r.index(r.screens[from].of); p >= 0 {
		from = p
	}
	if !stateOf(r.screens[from], s) {
		return 0
	}
	return r.screens[from].id
}

// says counts the words and pictures of a screen, but for what its fields hold.
func says(s recordScreen) map[string]int {
	var page struct {
		Root any `json:"root"`
	}
	_ = json.Unmarshal(s.shot.Page, &page)
	out := map[string]int{}
	walkWeb(page.Root, func(n map[string]any) {
		for _, k := range []string{"text", "src"} {
			if v, _ := n[k].(string); v != "" && n["input"] != true {
				out[v]++
			}
		}
	})
	return out
}

// stateOf says whether s is the screen p in another state: at the same address, with nearly all that p says still there.
// A menu, a dialog or an error adds to a screen; another screen takes most of it away.
func stateOf(p, s recordScreen) bool {
	return samePlace(p.url, s.url, false) && kept(says(p), says(s)) >= 0.9
}

// numbers are the screens' as the plugin draws them: 1, 2… and 2.1, 2.2… for the states of the second.
func (r *recording) numbers() []string {
	no, kids, n := make([]string, len(r.screens)), map[int]int{}, 0
	for i, s := range r.screens {
		if p := r.index(s.of); p >= 0 {
			kids[p]++
			no[i] = fmt.Sprintf("%s.%d", no[p], kids[p])
		} else {
			n++
			no[i] = fmt.Sprint(n)
		}
	}
	return no
}

func (r *recording) index(id int) int {
	for i := range r.screens {
		if r.screens[i].id == id {
			return i
		}
	}
	return -1
}

// remove takes a screen out of the flow; what led to it now leads where it led next. r.mu is held.
func (r *recording) remove(id int) {
	i := r.index(id)
	if i < 0 {
		return
	}
	r.screens = append(r.screens[:i:i], r.screens[i+1:]...)
	first := 0 // its first state takes its place, with the others under it
	for j := range r.screens {
		if s := &r.screens[j]; s.of == id {
			s.of = first
			if first == 0 {
				first = s.id
			}
		}
	}
	next := 0
	for _, l := range r.links {
		if l.From == id && next == 0 {
			next = l.To
		}
	}
	var kept []recordLink
	for _, l := range r.links {
		if l.To == id {
			l.To = next
		}
		if l.From != id && l.To != 0 && l.From != l.To {
			kept = append(kept, l)
		}
	}
	r.links = kept
	if i < len(r.screens) && r.index(next) == i {
		for _, l := range kept {
			if l.To == next {
				r.screens[i].via = l.Label
			}
		}
	}
}

// linkTo finds what led to the next screen: the last click on something that a captured screen shows, on that
// screen's address. A click in a menu that was not captured is passed over for the one that opened the menu. Of several screens that show it, the one the user
// was on (now, -1 for none) comes first, then the latest.
func linkTo(screens []recordScreen, now int, clicks []recordClick) *recordLink {
	for i := len(clicks) - 1; i >= 0; i-- {
		c := clicks[i]
		for k := len(screens); k >= 0; k-- {
			j := k
			if k == len(screens) {
				j = now
			}
			if j < 0 || screens[j].url != c.URL {
				continue
			}
			for _, b := range screens[j].boxes {
				l, d := b.Live, b.Drawn
				if math.Abs(l[0]-c.X) <= 3 && (math.Abs(l[1]-c.Y) <= 3 || c.Stuck && math.Abs(d[1]-c.Top) <= 3) && math.Abs(l[2]-c.W) <= 3 && math.Abs(l[3]-c.H) <= 3 {
					return &recordLink{From: j, X: d[0], Y: d[1], W: d[2], H: d[3], Label: c.Label}
				}
			}
		}
	}
	return nil
}

// lookAt says what a screen shows, to know it again: look in full, base whatever its fields hold.
func lookAt(shot webShot) (look, base string) {
	var page struct {
		Root any `json:"root"`
	}
	_ = json.Unmarshal(shot.Page, &page)
	a, b := sha256.New(), sha256.New()
	walkWeb(page.Root, func(n map[string]any) {
		to := io.MultiWriter(a, b)
		if n["input"] == true {
			to = a
		}
		x, y, w, h := boxOf(n)
		fmt.Fprintf(to, "%v %.0f %.0f %.0f %.0f %v %v %v %v\n", n["k"], x, y, w, h, n["text"], n["src"], n["bg"], n["color"])
	})
	return string(a.Sum(nil)), string(b.Sum(nil))
}

// draw has the plugin draw the screens, linked. Nothing is lost when it fails: it can be asked for again.
func (r *recording) draw(call func(command string, params any) (json.RawMessage, error), components bool, look *webLook) (json.RawMessage, error) {
	r.work.Lock()
	defer r.work.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	// Pictures are converted in a hidden Chrome, not in a tab that opens in front of the user.
	br, err := launchBrowser(ctx)
	if err != nil {
		return nil, err
	}
	defer br.Close()
	// The screens of one site share most pictures: each is sent once.
	images, bad := map[string]string{}, map[string]bool{}
	var rest []string
	for i := range r.screens {
		maps.Copy(images, r.screens[i].shot.Images)
		rest = append(rest, r.screens[i].shot.rest...)
	}
	slices.Sort(rest)
	rest = slices.DeleteFunc(slices.Compact(rest), func(u string) bool { return images[u] != "" })
	more, failed := fetchImages(ctx, rest)
	maps.Copy(images, more)
	for _, u := range append(failed, toFigmaFormats(ctx, br, images)...) {
		bad[u] = true
	}
	var shots []webShot
	for _, s := range r.screens {
		sh := s.shot
		sh.Failed = nil
		for _, u := range slices.AppendSeq(slices.Clone(sh.rest), maps.Keys(sh.Images)) {
			if bad[u] {
				sh.Failed = append(sh.Failed, u)
			}
		}
		sh.Images = nil
		shots = append(shots, sh)
	}
	links := []recordLink{}
	for _, l := range r.links {
		l.From, l.To = r.index(l.From), r.index(l.To)
		links = append(links, l)
	}
	of, via := []int{}, []string{}
	for _, s := range r.screens {
		of, via = append(of, r.index(s.of)), append(via, s.via)
	}
	host := r.screens[0].url
	if u, err := url.Parse(host); err == nil {
		host = u.Host
	}
	if !r.current() {
		return nil, errors.New("the recording was cleared")
	}
	return call("import_web", map[string]any{"url": r.screens[0].url, "shots": shots, "images": images, "components": components, "look": look,
		"flow": map[string]any{"links": links, "of": of, "via": via, "press": r.press, "page": "Flow · " + host + " · " + time.Now().Format("2006-01-02 15:04")}})
}

// current says whether r is still the recording going on: it can be cleared while it is drawn.
func (r *recording) current() bool {
	recorder.Lock()
	defer recorder.Unlock()
	return recorder.cur == r
}

func dropRecording(r *recording) {
	recorder.Lock()
	if recorder.cur == r {
		recorder.cur = nil
	}
	recorder.Unlock()
	r.close()
}

func (r *recording) close() {
	r.br.Close()
	r.copy.br.Close()
}

// recordHook answers the plugin window's record_* requests.
func recordHook(ctx context.Context, file bridge.FileInfo, op string, raw json.RawMessage, call func(command string, params any) (json.RawMessage, error)) any {
	var a struct {
		URL   string            `json:"url"`
		Width int               `json:"width"`
		Text  map[string]string `json:"text"`
		Have  []string          `json:"have"` // the pictures the window has already
		ID    int               `json:"id"`
		Comps *bool             `json:"components"` // when finishing: whether repeated parts become components
		Look  *webLook          `json:"look"`
	}
	_ = json.Unmarshal(raw, &a)
	ref := file.Key
	if ref == "" {
		ref = file.Name
	}
	out := map[string]any{"op": op, "state": "idle"}
	if op == "record_start" {
		if _, err := startRecording(ctx, ref, a.URL, a.Width, a.Text); err != nil {
			out["error"] = err.Error()
		}
	}
	recorder.Lock()
	r := recorder.cur
	recorder.Unlock()
	if r == nil || r.file != ref {
		return out
	}
	switch op {
	case "record_cancel":
		dropRecording(r)
		return out
	case "record_capture":
		r.mu.Lock()
		ok := r.state == "recording" && !r.busy
		r.busy = r.busy || ok
		r.mu.Unlock()
		if ok {
			r.ask <- struct{}{}
		}
	case "record_remove":
		r.work.Lock() // not while one is being read or drawn
		r.mu.Lock()
		if i := r.index(a.ID); i >= 0 && a.ID == r.at {
			r.left = r.screens[i]
		}
		r.remove(a.ID)
		last := r.last
		r.mu.Unlock()
		r.work.Unlock()
		r.bar(ctx, last)
	case "record_finish":
		r.settle(ctx)
		r.mu.Lock()
		ok := r.state != "drawing" && len(r.screens) > 0
		if ok {
			r.state, r.err = "drawing", ""
		}
		r.mu.Unlock()
		if ok {
			res, err := r.draw(call, a.Comps == nil || *a.Comps, a.Look)
			if err == nil {
				dropRecording(r)
				out["result"] = res
				return out
			}
			if !r.current() {
				return out // cleared meanwhile: there is nothing to go back to
			}
			r.mu.Lock()
			r.err = err.Error()
			r.state = "recording"
			if len(r.pages) == 0 {
				r.state = "stopped"
			}
			last := r.last
			r.mu.Unlock()
			r.bar(ctx, last)
		}
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.polled = time.Now()
	screens, no := []map[string]any{}, r.numbers()
	for i, s := range r.screens {
		pic := fmt.Sprintf("%d.%d", s.id, s.rev)
		one := map[string]any{"id": s.id, "pic": pic, "title": s.title, "via": s.via, "no": no[i], "now": s.id == r.at}
		if !slices.Contains(a.Have, pic) {
			one["thumb"] = s.thumb
		}
		screens = append(screens, one)
	}
	out["state"], out["busy"], out["width"], out["screens"] = r.state, r.busy, r.width, screens
	if r.err != "" && out["error"] == nil { // not started: the one going on is shown, to be finished or discarded
		out["error"] = r.err
	}
	return out
}
