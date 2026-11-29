package tools

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/hoangann2000/figma-mcp-console/internal/bridge"
)

// A diagram style is a named set of colours, radii and weights. The plugin
// draws with whatever set it is handed, so the sets live here, in one file
// the desktop app can also read (figma-mcp -styles).

//go:embed styles.json
var stylesJSON []byte

// DiagramTypes are the diagram kinds create_diagram draws, the default first;
// every style applies to all of them.
var DiagramTypes = []string{"userflow", "activity", "bpmn", "state", "erd", "sequence", "usecase",
	"sitemap", "mindmap", "architecture", "screenflow"}

type diagramStyle struct {
	ID   string          `json:"id"`
	Name string          `json:"name"`
	Def  json.RawMessage `json:"def"`
}

func diagramStyles() []diagramStyle {
	var all []diagramStyle
	if err := json.Unmarshal(stylesJSON, &all); err != nil {
		panic("styles.json: " + err.Error()) // embedded at build time; the tests parse it
	}
	return all
}

// StylesJSON is what figma-mcp -styles prints: the styles and the diagram
// types they apply to.
func StylesJSON() []byte {
	out, _ := json.Marshal(map[string]any{"types": DiagramTypes, "styles": diagramStyles()})
	return out
}

// styleDef returns the style with the given id, tagged with that id so a
// diagram frame remembers which one it was drawn in.
func styleDef(id string) (map[string]any, error) {
	var ids []string
	for _, s := range diagramStyles() {
		if s.ID == id {
			var def map[string]any
			if err := json.Unmarshal(s.Def, &def); err != nil {
				return nil, err
			}
			def["id"] = s.ID
			return def, nil
		}
		ids = append(ids, s.ID)
	}
	return nil, fmt.Errorf("unknown style %q; use one of: %s", id, strings.Join(ids, ", "))
}

// userDir is where the choices and the history shared with the desktop app
// live. Tests redirect it.
var userDir = func() (string, error) {
	d, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(d, "figma-mcp-console"), nil
}

// savedStyle is the style the user picked for a diagram type in the desktop
// app (settings.json: {"style": {"all": "dark", "userflow": "clean"}}), or ""
// when nothing usable is saved: a missing or damaged file means the default.
func savedStyle(diagramType string) string {
	dir, err := userDir()
	if err != nil {
		return ""
	}
	raw, err := os.ReadFile(filepath.Join(dir, "settings.json"))
	if err != nil {
		return ""
	}
	var s struct {
		Style map[string]string `json:"style"`
	}
	if json.Unmarshal(raw, &s) != nil {
		return ""
	}
	for _, id := range []string{s.Style[diagramType], s.Style["all"]} {
		if _, err := styleDef(id); err == nil {
			return id
		}
	}
	return ""
}

// historyEntry is one line of history.jsonl: a diagram drawn or changed.
type historyEntry struct {
	Time    string `json:"time"`
	Tool    string `json:"tool"`
	Type    string `json:"type"`
	Title   string `json:"title"`
	NodeID  string `json:"node_id"`
	File    string `json:"file"`
	FileKey string `json:"file_key,omitempty"`
}

// appendHistory records a drawing for the desktop app's "recent" list. It is
// a convenience: a failure to write it never fails the drawing.
// shortcut: the file only grows (about 150 bytes a drawing); trim it here if
// that ever matters.
func appendHistory(tool string, file bridge.FileInfo, result json.RawMessage) {
	var r struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	}
	if json.Unmarshal(result, &r) != nil || r.ID == "" {
		return
	}
	dir, err := userDir()
	if err != nil || os.MkdirAll(dir, 0o755) != nil {
		return
	}
	line, _ := json.Marshal(historyEntry{
		Time: time.Now().UTC().Format(time.RFC3339), Tool: tool, Type: "userflow",
		Title: r.Name, NodeID: r.ID, File: file.Name, FileKey: file.Key,
	})
	f, err := os.OpenFile(filepath.Join(dir, "history.jsonl"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		return
	}
	defer f.Close()
	_, _ = f.Write(append(line, '\n'))
}
