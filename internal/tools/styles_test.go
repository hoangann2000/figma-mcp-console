package tools

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/hoangann2000/figma-mcp-console/internal/bridge"
)

func tempUserDir(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	old := userDir
	userDir = func() (string, error) { return dir, nil }
	t.Cleanup(func() { userDir = old })
	return dir
}

// Every style must carry what the plugin draws with: a missing colour would
// only show up as a failed drawing in Figma.
func TestStylesAreComplete(t *testing.T) {
	var out struct {
		Types  []string
		Styles []struct {
			ID, Name string
			Def      struct {
				Bg, Line, Back, Label, Title string
				Tones, Kinds                 map[string]map[string]any
			}
		}
	}
	if err := json.Unmarshal(StylesJSON(), &out); err != nil {
		t.Fatal(err)
	}
	if len(out.Styles) < 2 || len(out.Types) == 0 {
		t.Fatalf("want several styles and a type, got %d and %d", len(out.Styles), len(out.Types))
	}
	for _, s := range out.Styles {
		for _, c := range []string{s.Def.Bg, s.Def.Line, s.Def.Back, s.Def.Label, s.Def.Title} {
			if len(c) != 7 || c[0] != '#' {
				t.Errorf("%s: colour %q is not #RRGGBB", s.ID, c)
			}
		}
		for _, k := range []string{"start", "end", "step", "decision"} {
			if s.Def.Kinds[k]["fill"] == nil || s.Def.Kinds[k]["text"] == nil {
				t.Errorf("%s: kind %s needs fill and text", s.ID, k)
			}
		}
		for _, tone := range []string{"main", "error", "warning"} {
			if s.Def.Tones[tone]["fill"] == nil || s.Def.Tones[tone]["stroke"] == nil {
				t.Errorf("%s: tone %s needs fill and stroke", s.ID, tone)
			}
		}
	}
	if _, err := styleDef("neon"); err == nil || !strings.Contains(err.Error(), "clean, mono") {
		t.Errorf("an unknown style should list the known ones, got %v", err)
	}
	if def, _ := styleDef("dark"); def["id"] != "dark" {
		t.Errorf("a style is tagged with its id, got %v", def["id"])
	}
}

func TestSavedStyle(t *testing.T) {
	dir := tempUserDir(t)
	if got := savedStyle("userflow"); got != "" {
		t.Errorf("no settings file: want the default, got %q", got)
	}
	write := func(s string) { os.WriteFile(filepath.Join(dir, "settings.json"), []byte(s), 0o644) }
	write(`{"style":{"all":"dark"}}`)
	if got := savedStyle("userflow"); got != "dark" {
		t.Errorf("want the style for all types, got %q", got)
	}
	write(`{"style":{"all":"dark","userflow":"mono"}}`)
	if got := savedStyle("userflow"); got != "mono" {
		t.Errorf("a type's own style wins, got %q", got)
	}
	write(`{"style":{"all":"dark","userflow":"gone"}}`)
	if got := savedStyle("userflow"); got != "dark" {
		t.Errorf("a style that no longer exists falls back, got %q", got)
	}
	write(`{broken`)
	if got := savedStyle("userflow"); got != "" {
		t.Errorf("a damaged file means the default, got %q", got)
	}
}

func TestAppendHistory(t *testing.T) {
	dir := tempUserDir(t)
	file := bridge.FileInfo{Key: "K1", Name: "Shop"}
	appendHistory("create_diagram", file, json.RawMessage(`{"id":"1:2","name":"Checkout"}`))
	appendHistory("update_diagram", file, json.RawMessage(`{"id":"1:2","name":"Checkout v2"}`))
	appendHistory("create_diagram", file, json.RawMessage(`{"error":"x"}`)) // nothing drawn, nothing recorded
	raw, err := os.ReadFile(filepath.Join(dir, "history.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
	if len(lines) != 2 {
		t.Fatalf("want 2 entries, got %d: %s", len(lines), raw)
	}
	var e historyEntry
	if err := json.Unmarshal([]byte(lines[1]), &e); err != nil {
		t.Fatal(err)
	}
	if e.Tool != "update_diagram" || e.Title != "Checkout v2" || e.NodeID != "1:2" || e.File != "Shop" || e.FileKey != "K1" || e.Time == "" {
		t.Errorf("unexpected entry: %+v", e)
	}
}
