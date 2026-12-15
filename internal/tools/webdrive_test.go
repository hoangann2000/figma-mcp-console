package tools

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/hoangann2000/figma-mcp-console/internal/bridge"
)

// An AI walks a flow: it is told what is on each page, types and presses by number, and the flow is drawn.
func TestDriveFlow(t *testing.T) {
	if _, err := findChrome(); err != nil || os.Getenv("CI") != "" {
		t.Skip("no Chrome here, or on CI")
	}
	if os.Getenv("WEB_SHOW") == "" {
		recordFlags = []string{"--headless=new"}
	}
	defer func() { recordFlags = nil }()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		if r.URL.Path == "/two" {
			fmt.Fprint(w, `<title>Two</title><h1>Second page</h1><p role="alert">Saved as draft</p><button disabled>Send</button>`)
			return
		}
		fmt.Fprint(w, `<title>One</title><style>body{margin:0;height:3000px}</style>
<label for="q">Name</label><input id="q" value="old"><input type="password" aria-label="Secret"><label><input type="checkbox"> Agree</label>
<a href="/two"><button type="button">Wrapped</button></a>
<div id="pick" style="cursor:pointer;width:80px" onclick="this.textContent='Picked'"><span>Pick me</span></div>
<button style="position:absolute;top:210px;left:300px;width:80px;height:30px">Under</button><div style="position:absolute;top:200px;left:290px;width:100px;height:50px;background:#eee">Cover</div>
<a href="/two" style="position:absolute;top:2500px;left:40px"><img alt="Next" width="40" height="20" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></a>`)
	}))
	defer srv.Close()
	defer StopRecording()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	var drawn map[string]any
	call := func(command string, params any) (json.RawMessage, error) {
		b, _ := json.Marshal(params)
		_ = json.Unmarshal(b, &drawn)
		return json.RawMessage(`{"frames":[1,2]}`), nil
	}
	type control struct {
		N                 int
		Kind, Text, Value string
	}
	var page struct {
		Title    string
		Says     []string
		Controls []control
	}
	var res map[string]any
	step := func(a flowArgs) string {
		t.Helper()
		out, err := driveFlow(ctx, bridge.FileInfo{Key: "D"}, call, a)
		if err != nil {
			return err.Error()
		}
		b, _ := json.Marshal(out)
		res = nil
		_ = json.Unmarshal(b, &res)
		if p, ok := res["page"]; ok {
			pb, _ := json.Marshal(p)
			page.Says, page.Controls = nil, nil
			_ = json.Unmarshal(pb, &page)
		}
		e, _ := res["error"].(string)
		return e
	}
	n := func(text string) int {
		t.Helper()
		for _, c := range page.Controls {
			if c.Text == text {
				return c.N
			}
		}
		t.Fatalf("no control %q among %+v", text, page.Controls)
		return 0
	}
	if e := step(flowArgs{Action: "click", N: 1}); !strings.Contains(e, "start one") {
		t.Errorf("nothing is pressed before a recording is started: %q", e)
	}
	if e := step(flowArgs{Action: "start", URL: srv.URL + "/", Width: 1000}); e != "" {
		t.Fatal(e)
	}
	var got []string
	for _, c := range page.Controls {
		got = append(got, c.Kind+":"+c.Text+":"+c.Value)
	}
	if want := "field:Name:old password:Secret: checkbox:Agree: button:Wrapped: clickable:Pick me: link:Next:"; strings.Join(got, " ") != want {
		t.Errorf("the controls of the page, once each, without what is covered:\n got %s\nwant %s", strings.Join(got, " "), want)
	}
	if e := step(flowArgs{Action: "type", N: n("Name"), Text: "Ada"}); e != "" || page.Controls[0].Value != "Ada" {
		t.Errorf("what is typed takes the place of what was there: %q %+v", e, page.Controls[0])
	}
	if e := step(flowArgs{Action: "type", N: n("Secret"), Text: "hunter2"}); !strings.Contains(e, "typed by the user") || page.Controls[1].Value != "" {
		t.Errorf("a password is not typed: %q %+v", e, page.Controls[1])
	}
	if e := step(flowArgs{Action: "type", N: n("Next"), Text: "x"}); !strings.Contains(e, "not a field") {
		t.Errorf("only a field is typed in: %q", e)
	}
	if e := step(flowArgs{Action: "click", N: n("Pick me")}); e != "" || page.Controls[4].Text != "Picked" {
		t.Errorf("a plain box that shows the hand is pressed: %q %+v", e, page.Controls)
	}
	stale := n("Next")
	if e := step(flowArgs{Action: "click", N: 99}); !strings.Contains(e, "1 to 6") {
		t.Errorf("a number out of the list is refused: %q", e)
	}
	// far down the page: brought into the window first
	if e := step(flowArgs{Action: "click", N: stale}); e != "" || page.Title != "Two" || len(page.Says) != 1 || page.Says[0] != "Saved as draft" {
		t.Fatalf("a link below the window is pressed, and the next page read with what it says: %q %+v", e, page)
	}
	if e := step(flowArgs{Action: "click", N: n("Send")}); !strings.Contains(e, "disabled") {
		t.Errorf("a disabled button is not pressed: %q", e)
	}
	if s, _ := res["screens"].([]any); len(s) != 2 {
		t.Errorf("each screen reached is captured: %v", res["screens"])
	}
	if e := step(flowArgs{Action: "finish"}); e != "" {
		t.Fatal(e)
	}
	flow, _ := drawn["flow"].(map[string]any)
	links, _ := flow["links"].([]any)
	look, _ := drawn["look"].(map[string]any)
	if shots, _ := drawn["shots"].([]any); len(shots) != 2 || len(links) != 1 || links[0].(map[string]any)["label"] != "Next" || look["diagram"] != true || drawn["components"] != false {
		t.Errorf("the flow is drawn: two screens, joined by what was pressed, with a diagram and no components: %v %v %v", links, look, drawn["components"])
	}
	if page := fmt.Sprint(drawn["shots"]); !strings.Contains(page, "Ada") || strings.Contains(page, "hunter2") {
		t.Error("the first screen is drawn with what was typed in it")
	}
	if e := step(flowArgs{Action: "look"}); !strings.Contains(e, "start one") {
		t.Errorf("once drawn, the recording is over: %q", e)
	}
}
