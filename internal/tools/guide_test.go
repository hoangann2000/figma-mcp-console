package tools

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestDiagramGuide(t *testing.T) {
	// every type create_diagram draws (the list -styles gives the desktop app) has a guide, and each says to ask rather than invent
	types := DiagramTypes
	if len(guideByType) != len(types) {
		t.Fatalf("guides for %d types, want %d", len(guideByType), len(types))
	}
	for _, k := range types {
		g, err := diagramGuide(k)
		if err != nil || !strings.Contains(g, "Do not invent") || !strings.Contains(g, "a "+k+" diagram needs") {
			t.Errorf("%s: err=%v guide=%q", k, err, g)
		}
	}
	if g, _ := diagramGuide(""); !strings.Contains(g, "userflow diagram") {
		t.Error("no type means userflow")
	}
	if _, err := diagramGuide("pie"); err == nil || !strings.Contains(err.Error(), "userflow") {
		t.Errorf("unknown type: %v", err)
	}
	// the guide is handed over once per type
	guideSeen.types = map[string]bool{}
	if markGuideSeen("erd") || !markGuideSeen("erd") || markGuideSeen("") || !markGuideSeen("userflow") {
		t.Error("markGuideSeen should be false the first time for a type, true after; no type counts as userflow")
	}
}

func TestMermaidType(t *testing.T) {
	for src, want := range map[string]string{
		"sequenceDiagram\n  A->>B: hi":  "sequence",
		"%% note\n\nstateDiagram-v2\n":  "state",
		"  erDiagram\n":                 "erd",
		"flowchart TD\n A-->B":          "",
		"pie\n":                         "",
		"---\ntitle: x\n---\nerDiagram": "erd",
	} {
		if got := mermaidType(src); got != want {
			t.Errorf("mermaidType(%q) = %q, want %q", src, got, want)
		}
	}
}

// An update that clears a sequence diagram's fragments must say so: [] reaches
// the plugin, while leaving the field out keeps the old ones.
func TestUpdateFragmentsEmptyIsSent(t *testing.T) {
	none := []diagramFragment{}
	for _, c := range []struct {
		args updateDiagramArgs
		want bool
	}{{updateDiagramArgs{NodeID: "1:1", Fragments: &none}, true}, {updateDiagramArgs{NodeID: "1:1"}, false}} {
		raw, err := json.Marshal(c.args)
		if err != nil {
			t.Fatal(err)
		}
		if got := strings.Contains(string(raw), `"fragments":[]`); got != c.want {
			t.Errorf("%s: fragments sent = %v, want %v", raw, got, c.want)
		}
	}
}
