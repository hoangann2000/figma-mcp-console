package tools

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestCopyPage(t *testing.T) {
	if _, err := findChrome(); err != nil {
		t.Skip(err)
	}
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/a.css" {
			w.Header().Set("Content-Type", "text/css")
			fmt.Fprint(w, `@layer base { #lay { border: 0 } }`)
			return
		}
		hits.Add(1)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprint(w, `<!doctype html><title>T</title><link rel="stylesheet" href="/a.css"><meta http-equiv="Content-Security-Policy" content="style-src 'unsafe-inline'">
<style>body{margin:0;height:3000px}#far{position:absolute;top:1500px;left:100px;width:90px;height:30px}.menu{display:none}.wrap:focus-within .menu{display:block}</style>
<input id="i"><input id="p" type="password"><select><option>One<option>Two</select><p class="rule">Chữ Việt</p><div id="h"></div>
<div id="s" style="height:40px;width:200px;overflow:auto"><div style="height:400px">top</div><b>deep</b></div>
<canvas id="c" width="10" height="10"></canvas><dialog id="d">Modal words</dialog><button id="far">Far</button>
<div id="lay" style="width:50px;height:20px">Layered</div><div class="wrap"><button id="f">Focus</button><div class="menu">Menu words</div></div>
<script>
const late = document.head.appendChild(document.createElement("style")); late.sheet.insertRule("@layer antd { #lay { border: 3px solid rgb(9, 8, 7) } }");
i.value = "typed"; p.value = "hunter2"; document.querySelector("select").selectedIndex = 1;
document.querySelector("style").sheet.insertRule(".rule { color: rgb(1, 2, 3) }");
const sh = h.attachShadow({ mode: "open" }), css = new CSSStyleSheet(); css.replaceSync("b { color: rgb(4, 5, 6) }"); sh.innerHTML = "<b>Shadow words</b>"; sh.adoptedStyleSheets = [css];
s.scrollTop = 400; c.getContext("2d").fillRect(0, 0, 10, 10); f.focus({ preventScroll: true }); scrollTo(0, 1200);
if (location.hash === "#modal") d.showModal();
document.body.append("ran" + (document.querySelectorAll(".ran").length));
</script>`)
	}))
	defer srv.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	live, err := launchBrowser(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer live.Close()
	reader, err := newCopyReader(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer reader.br.Close()
	for _, hash := range []string{"", "#modal"} {
		sess, err := live.newPage(ctx)
		if err != nil {
			t.Fatal(err)
		}
		live.send(ctx, sess, "Page.enable", nil, nil)
		loaded := live.waitFor(sess, "Page.loadEventFired")
		live.send(ctx, sess, "Page.navigate", map[string]any{"url": srv.URL + "/" + hash}, nil)
		<-loaded
		p, err := takeCopy(ctx, live, sess, false)
		if err != nil {
			t.Fatal(err)
		}
		before := hits.Load()
		shot, thumb, boxes, err := reader.read(ctx, p, 1000)
		if err != nil || thumb == "" {
			t.Fatalf("read: %v", err)
		}
		if hits.Load() != before {
			t.Error("reading the copy visits the site again")
		}
		page := string(shot.Page)
		want := []string{"[9,8,7,1]", "typed", "•••••••", "Two", "Chữ Việt", "Shadow words", "1,2,3", "4,5,6", "deep", "ran0"}
		if hash == "" {
			want = append(want, "Menu words")
		} else {
			want = append(want, "Modal words")
		}
		flat := strings.ReplaceAll(page, " ", "")
		for _, w := range want {
			if !strings.Contains(flat, strings.ReplaceAll(w, " ", "")) {
				t.Errorf("%q: the copy lacks %q", hash, w)
			}
		}
		if strings.Contains(page+string(p.Marks), "hunter2") || strings.Contains(page, "ran1") {
			t.Error("the password leaves the page, or its scripts ran again")
		}
		far := false
		for _, b := range boxes {
			far = far || b.Live == [4]float64{100, 1500, 90, 30} && b.Drawn == b.Live
		}
		if !far {
			t.Errorf("a button on a scrolled page is found where it is drawn: %v", boxes)
		}
	}
}
