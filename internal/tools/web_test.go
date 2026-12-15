package tools

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image/png"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const webTestPage = `<!doctype html><html><head><title>Sign in</title><style>
body{margin:0;font-family:Inter,sans-serif;background:#fff}
.row{display:flex;gap:16px;padding:24px;align-items:center}
.card{width:120px;height:60px;border-radius:8px;border:1px solid #d0d5dd;box-shadow:0 1px 2px rgba(0,0,0,.1)}
.btn{background:linear-gradient(90deg,#ff3366,#ff7799);color:#fff;font-weight:700;padding:10px 24px;border-radius:8px;border:1px solid transparent}
.grad{background:linear-gradient(90deg,#ff3366,#ff7799);-webkit-background-clip:text;background-clip:text;color:transparent}
.dot{fill:#f2c94c}
.btn:hover{background:#cc0033;transition:background .3s}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
.Ab12Cd_grain{width:300px;height:40px;background:url(/dot.png) 0 0/32px 32px;mix-blend-mode:overlay;opacity:.6}
@media (prefers-color-scheme: dark){body{background:#111}}
</style></head><body>
<div class="row"><div class="card"></div><div class="card"></div><div class="btn" role="button">Log in</div></div>
<p style="margin:0 24px;color:#667085">Forgot your password? <a class="grad" href="/reset">Here</a></p>
<p style="margin:0 24px;width:200px"><b>Bold start.</b> and the words that run on after it, over a few lines</p>
<svg style="display:none"><symbol id="bars" viewBox="0 0 16 16"><path d="M1 1h4v14H1z"/></symbol></svg>
<svg width="16" height="16" class="sprite"><use href="#bars"/></svg>
<div style="transform:scale(.5);transform-origin:0 0;width:400px"><span style="font-size:20px">Half size</span></div>
<div class="cnYfOl"><b>Hashed</b></div>
<div style="position:relative;width:200px;height:60px"><canvas id="cv" width="200" height="60" style="position:absolute;left:0;top:0"></canvas><b style="position:relative;font-size:40px">OVER</b></div>
<script>const g = document.getElementById("cv").getContext("2d"); g.fillStyle = "#00ff00"; g.fillRect(0, 0, 100, 60);</script>
<span class="sr">Only for screen readers</span><div class="Ab12Cd_grain"></div>
<input placeholder="Email" style="margin:24px;width:300px;height:40px">
<img src="/dot.png" style="width:20px;height:20px">
<img src="/missing.png" style="width:200px;height:200px">
<img src="/dot.webp" style="width:30px;height:30px">
<input autofocus style="width:100px">
<style>.tick{position:relative;width:18px;height:18px}.tick::before{content:"";position:absolute;left:3px;top:3px;width:9px;height:5px;border:solid red;border-width:0 0 2px 2px;transform:rotate(-45deg)}</style>
<div class="tick"></div>
<style>.burger{display:flex;flex-direction:column;gap:4px;width:40px;height:40px}.burger::before,.burger::after{content:"";width:18px;height:2px;background:#000}.burger span{width:18px;height:2px;background:#000}</style><button class="burger" aria-label="burger"><span></span></button>
<h3 style="width:300px;text-wrap:balance;font-size:20px">Evened out words that take two lines here</h3>
<div style="width:200px;height:100px;background:radial-gradient(50% 50% at 50% 0%, #010203 0%, #fff 100%)"></div>
<div style="width:200px;height:100px;background:linear-gradient(90deg,#040506,transparent)"></div>
<svg width="0" height="0" style="position:absolute"><symbol id="big"><svg viewBox="0 0 400 200"><path d="M0 0h400v200z"/></svg></symbol></svg><svg width="20" height="20"><use href="#big"></use></svg>
<x-btn><template shadowrootmode="open"><style>button{color:rgb(1,2,250);background:#000}</style><button><slot></slot></button></template>Slotted words</x-btn>
<div style="position:fixed;top:100vh">Below the window</div>
<style>.ghost{position:relative;transition:all .5s}.ghost::after{content:"";position:absolute;inset:0;border:1px dashed transparent;background:linear-gradient(transparent,transparent)}</style><a class="ghost" href="/g">Ghost words</a>
<details><summary>Question</summary>Loose answer<div>Closed answer</div></details><details open><summary>Q2</summary><div>Open answer</div></details><div style="display:contents"><p>Boxless words</p></div>
<style>.fa::before{content:"\2605"}.logo{display:block;width:30px;height:20px}.logo::before{content:"";display:block;width:30px;height:20px;background:linear-gradient(red,red)}.clear{display:table}.clear::after{content:"";display:table}</style>
<i class="fa" aria-label="star"></i><span class="logo" aria-label="logo"></span><div class="clear" aria-label="clearfix"></div>
<i aria-label="ligature" style="font-family:'Material Icons Extended'">auto_awesome</i>
<span aria-label="masked" style="display:inline-block;width:20px;height:20px;background:#333;-webkit-mask:url('data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 20 20%22><circle cx=%2210%22 cy=%2210%22 r=%225%22/></svg>') center/contain no-repeat;mask:url('data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 20 20%22><circle cx=%2210%22 cy=%2210%22 r=%225%22/></svg>') center/contain no-repeat"></span>
<div style="position:absolute;left:700px;top:300px;width:93px;font:bold 14px/17px Arial">Sign in with QR code</div>
<style>.ph::placeholder{padding-left:3px}</style><input class="ph" placeholder="Indented" style="position:absolute;left:700px;top:400px;border:0;padding:0 12px">
<a class="sheet" href="/fb" style="display:block;width:22px;height:22px;background:url(&quot;data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24'><rect width='24' height='24' fill='red'/></svg>&quot;) 5% 60%/300% 300%"></a>
<div class="badge" style="width:24px;height:24px;background-image:image-set(url(&quot;data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24'><rect width='24' height='24' fill='red'/></svg>&quot;) 1x)"></div>
<img alt="padded" src="/dot.png" style="width:20px;height:20px;padding:4px">
<div style="width:250px;text-align:center;font:12px/14px Arial">By logging in, you agree to the <a href="/t">Terms of Wrapping Service</a> &amp; <a href="/p">Privacy</a></div>
<svg width="16" height="16" viewBox="0 0 16 16"><circle class="dot" cx="8" cy="8" r="7" fill="currentColor"/></svg>
</body></html>`

// A 1x1 PNG.
const webTestPNG = "\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\rIDATx\x9cc\xf8\x0f\x00\x00\x01\x01\x00\x05\x18\xd8N\x00\x00\x00\x00IEND\xaeB`\x82"

func TestNeedsLogin(t *testing.T) {
	for _, c := range []struct {
		want, got string
		login     bool
	}{
		{"http://app/admin/users", "http://app/login?next=%2Fadmin%2Fusers", true},
		{"http://app/dashboard", "http://app/auth/sign-in", true},
		{"https://app.example.com/", "https://accounts.google.com/o/oauth2/auth?x=1", true},
		{"http://app/login", "http://app/login?next=%2F", false},     // the sign-in page was asked for
		{"http://facebook.com/", "https://www.facebook.com/", false}, // a plain redirect
		{"http://app/admin/sessions", "http://app/admin/sessions/", false},
		{"http://app/a", "http://app/b", false},
		{"http://app/register", "http://app/login", false}, // a sign-up page that links on is still what was asked for
	} {
		if got := needsLogin(c.want, c.got); got != c.login {
			t.Errorf("needsLogin(%q, %q) = %v, want %v", c.want, c.got, got, c.login)
		}
	}
}

func TestWebArgsCheck(t *testing.T) {
	ok := webArgs{URL: "http://localhost:3000/login"}
	if err := ok.check(); err != nil || ok.Widths[0] != 1440 {
		t.Fatalf("defaults: %v %+v", err, ok)
	}
	for typed, want := range map[string]string{"localhost:3000/a": "http://localhost:3000/a", "127.0.0.1:80": "http://127.0.0.1:80", "shopee.vn": "https://shopee.vn", "localhost.example.com": "https://localhost.example.com"} {
		a := webArgs{URL: typed}
		if err := a.check(); err != nil || a.URL != want {
			t.Errorf("%q is %q (%v), want %q", typed, a.URL, err, want)
		}
	}
	for _, bad := range []webArgs{{URL: "file:///etc/passwd"}, {URL: ""}, {URL: "http://x", Widths: []int{100}}} {
		if err := bad.check(); err == nil {
			t.Errorf("%+v: want an error", bad)
		}
	}
}

// Loads a small page in the real Chrome. Skipped where there is none, and on CI.
func TestUnpackFiles(t *testing.T) {
	b := func(s string) string { return base64.StdEncoding.EncodeToString([]byte(s)) }
	dir, err := unpackFiles(map[string]string{"site/index.html": b("<h1>Hi</h1>"), "site/css/a.css": b("h1{}")}, []string{"site/index.html"})
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	if got, _ := os.ReadFile(filepath.Join(dir, "site", "css", "a.css")); string(got) != "h1{}" {
		t.Errorf("the files keep their places: %q", got)
	}
	for _, bad := range []map[string]string{{"../out.html": b("x")}, {"/etc/x.html": b("x")}, {"a.html": "not base64!"}} {
		for name := range bad {
			if d, err := unpackFiles(bad, []string{name}); err == nil {
				os.RemoveAll(d)
				t.Errorf("%s: want an error", name)
			}
		}
	}
}

func TestImportFiles(t *testing.T) {
	if _, err := findChrome(); err != nil {
		t.Skip(err)
	}
	b := func(s string) string { return base64.StdEncoding.EncodeToString([]byte(s)) }
	calls := 0
	out := importFiles(context.Background(), func(command string, params any) (json.RawMessage, error) {
		calls++
		p := params.(map[string]any)
		if p["components"] != false {
			t.Error("components are made only when asked for")
		}
		if s := p["shots"].([]webShot); len(s) != 2 || s[0].Row != 0 || s[1].Row != 1 || !strings.Contains(string(s[1].Page), ">B<") && !strings.Contains(string(s[1].Page), `"B"`) {
			t.Errorf("one shot a page, a row each, in order: %+v", len(s))
		}
		return json.RawMessage(`{"frames":["F"],"components":2}`), nil
	}, webArgs{Widths: []int{1440}, Components: new(bool)}, map[string]string{"a.html": b("<h1>A</h1>"), "b.html": b("<h1>B</h1>"), "s.css": b("h1{}")}, []string{"a.html", "b.html", "s.css"})
	res, _ := json.Marshal(out["result"])
	if calls != 1 || !strings.Contains(string(res), `"pages":2`) || !strings.Contains(string(res), "s.css") {
		t.Errorf("the pages are drawn in one go, and what is no page is named: %d %s %v", calls, res, out["error"])
	}
}

func TestWebFile(t *testing.T) {
	dir := t.TempDir()
	page := filepath.Join(dir, "my page.html")
	os.WriteFile(page, []byte(`<!doctype html><title>Local</title><link rel="stylesheet" href="style.css"><h1>From a file</h1>`), 0o644)
	os.WriteFile(filepath.Join(dir, "style.css"), []byte(`h1{color:rgb(1,2,3)}`), 0o644)
	for _, c := range []struct{ in, want string }{
		{page, "file://" + filepath.ToSlash(page)},
		{`"` + page + `"`, "file://" + filepath.ToSlash(page)},
		{"file://" + filepath.ToSlash(page), "file://" + filepath.ToSlash(page)},
		{"~/no-such-file.html", "error"},
		{dir, "error"},
		{"/etc/passwd", "error"},
		{"localhost:3000", "http://localhost:3000"},
	} {
		a := webArgs{URL: c.in}
		got := "error"
		if a.check() == nil {
			got, _ = url.PathUnescape(a.URL)
		}
		if got != c.want {
			t.Errorf("%s: %s, want %s", c.in, got, c.want)
		}
	}
	if _, err := findChrome(); err != nil {
		t.Skip(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	a := webArgs{URL: page}
	a.check()
	shots, err := captureWeb(ctx, a)
	if err != nil {
		t.Fatal(err)
	}
	if b := string(shots[0].Page); !strings.Contains(b, "From a file") || !strings.Contains(b, "[1,2,3,1]") {
		t.Error("a file is drawn, with the style beside it")
	}
}

func TestCaptureWeb(t *testing.T) {
	if _, err := findChrome(); err != nil || os.Getenv("CI") != "" {
		t.Skip("no Chrome here, or on CI")
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/feed" || r.URL.Path == "/signup" {
			w.Write([]byte(`<!doctype html><form><input name="email"><input type="password"><button>Log in</button></form>`))
			return
		}
		if r.URL.Path == "/private" {
			http.Redirect(w, r, "/login?next=%2Fprivate", http.StatusFound)
			return
		}
		if r.URL.Path == "/dot.webp" {
			w.Header().Set("Content-Type", "image/webp")
			b, _ := base64.StdEncoding.DecodeString("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==")
			w.Write(b)
			return
		}
		if r.URL.Path == "/dot.png" {
			w.Header().Set("Content-Type", "image/png")
			w.Write([]byte(webTestPNG))
			return
		}
		w.Write([]byte(webTestPage))
	}))
	defer srv.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	a := webArgs{URL: srv.URL, Widths: []int{1440, 390}}
	if err := a.check(); err != nil {
		t.Fatal(err)
	}
	shots, err := captureWeb(ctx, a)
	if err != nil {
		t.Fatal(err)
	}
	if len(shots) != 2 {
		t.Fatalf("want 2 captures, one a width, got %d", len(shots))
	}
	var login *loginError
	if _, err := captureWeb(ctx, webArgs{URL: srv.URL + "/private", Widths: []int{1440}}); !errors.As(err, &login) || !strings.Contains(login.At, "/login") {
		t.Errorf("a page that sends its visitor to a sign-in is refused, saying where: %v", err)
	}
	if _, err := captureWeb(ctx, webArgs{URL: srv.URL + "/feed", Widths: []int{1440}}); !errors.As(err, &login) || !login.Form {
		t.Errorf("a page that asks for a password in place is refused: %v", err)
	}
	if _, err := captureWeb(ctx, webArgs{URL: srv.URL + "/signup", Widths: []int{1440}}); err != nil {
		t.Errorf("a sign-up page asked for by name is drawn: %v", err)
	}
	if p := os.Getenv("WEB_DUMP"); p != "" {
		b, _ := json.Marshal(map[string]any{"url": a.URL, "shots": shots})
		os.WriteFile(p, b, 0o644)
	}
	var page struct {
		Title string    `json:"title"`
		W     float64   `json:"w"`
		Bg    []float64 `json:"bg"`
		Root  any       `json:"root"`
	}
	json.Unmarshal(shots[0].Page, &page)
	if page.Title != "Sign in" || page.W != 1440 {
		t.Errorf("page: %q %v", page.Title, page.W)
	}
	var texts []string
	kinds := map[string]int{}
	walkWeb(page.Root, func(n map[string]any) {
		kinds[n["k"].(string)]++
		if s, _ := n["text"].(string); s != "" {
			texts = append(texts, s)
		}
	})
	got := strings.Join(texts, "|")
	for _, want := range []string{"Log in", "Forgot your password?", "Email"} {
		if !strings.Contains(got, want) {
			t.Errorf("text %q missing from %q", want, got)
		}
	}
	if kinds["img"] != 3 || kinds["svg"] != 3 {
		t.Errorf("kinds: %v", kinds)
	}
	if strings.Contains(got, "screen readers") {
		t.Error("visually hidden words are not drawn")
	}
	var btnBorder, gradText, indent, blend, btnHover, linkTo any
	names := map[string]bool{}
	walkWeb(page.Root, func(n map[string]any) {
		name, _ := n["name"].(string)
		names[name] = true
		if name == "Button · Log in" {
			btnBorder = n["border"]
			btnHover = n["hover"]
		}
		if name == "Link · Here" {
			linkTo = n["href"]
		}
		if n["text"] == "Here" {
			gradText = n["grad"]
		}
		if s, _ := n["text"].(string); strings.HasPrefix(s, "and the words") {
			indent = n["indent"]
		}
		if sv, _ := n["svg"].(string); strings.Contains(sv, `class="dot"`) && !strings.Contains(sv, `fill="rgb(242, 201, 76)"`) {
			t.Errorf("an icon keeps the colour its stylesheet gives it: %v", n["svg"])
		}
		if sv, _ := n["svg"].(string); strings.Contains(sv, `class="sprite"`) && !strings.Contains(sv, "M1 1h4v14H1z") {
			t.Errorf("an icon drawn from a sprite brings its shape along: %s", sv)
		}
		if n["text"] == "Half size" {
			if f := n["font"].(map[string]any); f["size"].(float64) != 10 {
				t.Errorf("words in a box scaled to half are half their font size: %v", f["size"])
			}
		}
		if name == "grain" {
			blend = n["blend"]
		}
	})
	if names["cnYfOl"] || !names["Hashed"] {
		t.Errorf("a class that is a build's hash does not name a layer; its words do: %v", names)
	}
	if !names["Button · Log in"] || !names["Input · Email"] || !names["Link · Here"] || !names["card"] || !names["grain"] {
		t.Errorf("layers are named by what they are: %v", names)
	}
	if i, _ := indent.(float64); i < 50 || blend != "overlay" {
		t.Errorf("words after a bold run start where it ends (%v); a blend mode is kept (%v)", indent, blend)
	}
	if h, _ := btnHover.(map[string]any); h == nil || fmt.Sprint(h["bg"]) != "[204 0 51 1]" {
		t.Errorf("the button's look under the pointer is read at its end, past the transition: %v", btnHover)
	}
	if u, _ := linkTo.(string); !strings.HasSuffix(u, "/reset") {
		t.Errorf("a link keeps its address: %v", linkTo)
	}
	if btnBorder != nil || gradText == nil {
		t.Errorf("a transparent border is not drawn (%v) and background-clip:text colours the words (%v)", btnBorder, gradText)
	}
	photos, wrapped := map[string]bool{}, 0
	at := map[string]map[string]any{}
	walkWeb(page.Root, func(n map[string]any) {
		if s, _ := n["text"].(string); s != "" {
			at[s] = n
		}
	})
	if n := at["Sign in with QR code"]; n == nil || n["w"] != 93.0 {
		t.Errorf("wrapped words alone in a block are as wide as the block: %v", n)
	}
	if n := at["Indented"]; n == nil || n["x"] != 715.0 {
		t.Errorf("a placeholder's own padding moves it: %v", n)
	}
	if n := at["&"]; n == nil || n["w"].(float64) > 9 {
		t.Errorf("the spaces around a word are not in its box: %v", n)
	}
	walkWeb(page.Root, func(n map[string]any) {
		name, _ := n["name"].(string)
		if key, _ := n["shot"].(string); key != "" && shots[0].Shots[key] != "" {
			raw, _ := base64.StdEncoding.DecodeString(shots[0].Shots[key])
			img, err := png.Decode(bytes.NewReader(raw))
			if err != nil {
				t.Fatal(err)
			}
			for i := 0; i < img.Bounds().Dx()*img.Bounds().Dy(); i++ {
				if _, _, _, a := img.At(i%img.Bounds().Dx(), i/img.Bounds().Dx()).RGBA(); a > 0 {
					photos[name] = true
				}
			}
		}
		if n["k"] == "img" && name == "padded" && n["w"] != 20.0 {
			t.Errorf("a padded picture is drawn inside its padding: %v", n["w"])
		}
		if s, _ := n["text"].(string); s != "" && strings.Contains("Terms of Wrapping Service", s) {
			wrapped++
			if n["lines"] != 1.0 {
				t.Errorf("a centred link that wraps is one text a line: %v", n)
			}
		}
	})
	if !photos["before"] || !photos["badge"] || !photos["Link"] {
		t.Errorf("a drawn ::before, an image-set() and a sprite link are photographed, and not empty: %v", photos)
	}
	if !photos["masked"] {
		t.Errorf("an icon cut out by a mask is photographed, not drawn as its square: %v", photos)
	}
	if !photos["star"] || !photos["logo"] || !photos["ligature"] || photos["clearfix"] || strings.Contains(got, "auto_awesome") {
		t.Errorf("icons of a font and of a ::before in the flow are photographed, not written out: %v", photos)
	}
	raw := string(shots[0].Page)
	if !strings.Contains(raw, `"radial":[0.5,0,0.5,0.5]`) {
		t.Error("a round gradient is kept")
	}
	if !strings.Contains(raw, `{"at":0,"c":[4,5,6,1]},{"at":1,"c":[4,5,6,0]}`) {
		t.Error("a colour that fades out is kept")
	}
	if !strings.Contains(raw, "translate(0 5) scale(0.05 0.05)") {
		t.Error("an SVG inside an icon is scaled to it")
	}
	if strings.Contains(got, "Below the window") {
		t.Error("what is pinned below the window is never seen")
	}
	slotted := 0
	walkWeb(page.Root, func(n map[string]any) {
		if n["text"] == "Slotted words" && fmt.Sprint(n["color"]) == "[1 2 250 1]" {
			slotted++
		}
	})
	if photos["after"] {
		t.Error("a button's words do not show in the picture of its ::after")
	}
	if slotted != 1 {
		t.Errorf("words given to a component are drawn once, in its own style: %d", slotted)
	}
	if !photos["burger"] {
		t.Errorf("a menu button drawn by its ::before and ::after is photographed: %v", photos)
	}
	if !strings.Contains(string(shots[0].Page), `"snug":true`) {
		t.Error("balanced lines keep their narrow box")
	}
	if strings.Contains(got, "Closed answer") || strings.Contains(got, "Loose answer") || !strings.Contains(got, "Open answer") || !strings.Contains(got, "Question") || !strings.Contains(got, "Boxless words") {
		t.Error("a closed <details> shows its summary alone")
	}
	if wrapped != 2 {
		t.Errorf("the wrapped link is %d texts, want 2", wrapped)
	}
	// The canvas is photographed alone: its green half, nothing of the word over it, and see-through where it is empty.
	canvases := 0
	for k, v := range shots[0].Shots {
		raw, _ := base64.StdEncoding.DecodeString(v)
		img, err := png.Decode(bytes.NewReader(raw))
		if err != nil || !strings.HasPrefix(k, "shot:") {
			continue
		}
		b := img.Bounds()
		if b.Dx() < 300 {
			continue // a checkbox
		}
		canvases++
		_, g, _, _ := img.At(b.Dx()/4, b.Dy()/2).RGBA()
		_, _, _, a := img.At(b.Dx()*3/4, b.Dy()/2).RGBA()
		dark := 0
		for x := 0; x < b.Dx(); x++ {
			for y := 0; y < b.Dy(); y++ {
				if r, g, bl, al := img.At(x, y).RGBA(); al > 0x8000 && r < 0x3000 && g < 0x3000 && bl < 0x3000 {
					dark++
				}
			}
		}
		if g < 0xf000 || a != 0 || dark > 0 {
			t.Errorf("the canvas alone: green %x, empty half alpha %x, dark pixels of the word over it %d", g, a, dark)
		}
	}
	if canvases != 1 {
		t.Errorf("one canvas photographed, got %d", canvases)
	}
	if len(shots[0].Images) != 2 {
		t.Errorf("the pictures were not fetched: %v failed %v", len(shots[0].Images), shots[0].Failed)
	}
	for u, v := range shots[0].Images {
		raw, _ := base64.StdEncoding.DecodeString(v)
		if !figmaReads(raw) {
			t.Errorf("%s is still in a format Figma cannot read", u)
		}
	}
	if len(page.Bg) < 3 || page.Bg[0] != 255 {
		t.Errorf("the page is drawn light, whatever this computer is set to: %v", page.Bg)
	}
}
