package tools

import (
	"fmt"
	"sort"
	"strings"
	"sync"
)

// The guide an AI reads before it draws a diagram of a type. A diagram is
// only as good as what is known about the thing it shows, so the guide is
// mostly about finding out: what to collect, and what to ask the user rather
// than fill in.

const guideCommon = `Before you draw a %s diagram

1. Work from what the user gave you: their words, a spec, design frames. If they pointed at a frame or a section, read it first (get_design_context, with the notes written beside the screens).
2. Write down for yourself what the diagram needs (the list for this type is below) and mark each item as "the source says so" or "the source does not say".
3. Everything the source does not say is a question for the user, not a gap to fill. Do not invent screens, steps, rules, names, data, dates, or the order in which things happen. Ask all open questions in one message: numbered, short, each with the options you see. Then stop and wait for the answer; do not draw in the same turn.
   Skip the questions only when the source answers everything, or the user told you to go ahead on assumptions. Then list every assumption in your reply after drawing.
4. Draw with create_diagram. If the user pasted Mermaid (flowchart, sequenceDiagram, stateDiagram, erDiagram), pass it as mermaid instead of rewriting it as nodes and edges. Labels in the user's language, a few words each. Keep the ids and codes the source uses (screen ids, table names) in the labels so the drawing can be traced back.
5. Keep one diagram readable: about 15 nodes at most. A bigger subject is several diagrams, split where the subject itself has a seam (before and after sign-in, one per actor, one per phase), each ending on a node that names the next.
6. After drawing: take every warning the tool returns to the user as a question; never add a node or an edge just to silence one. Say what you assumed.

What a %s diagram needs
%s`

var guideByType = map[string]string{
	"userflow": `- Where the person enters, and every way the flow ends.
- The path most people take, step by step (tone main).
- Every decision, with all of its outcomes named; ask who or what decides (the person, or the system checking something).
- Every failure: what goes wrong, what the person sees then (a whole screen, or a message on the same screen), and where they can go from there (tone error).
- When several checks follow each other, the order they run in. The order is rarely written in a design: ask.
- What happens on leaving: cancel, back, timeout, sign-out.
Direction: down (the default) suits a chain of checks; right suits a short flow of six steps or fewer.`,
	"activity": `- The same as a userflow, plus who does each step: a person, a role, or a system. Each of them is a lane (group).
- Where work is handed from one lane to another, and what is handed over.
- Steps that wait for someone else, and what happens when the wait is too long.`,
	"bpmn": `- Pools: each organisation or party with a process of its own (pool), e.g. the customer and the shop. One party is one pool, named after the diagram when no node gives one.
- Lanes: the roles or departments inside a pool (group).
- What passes between two pools: an edge from a node in one pool to a node in another is drawn as a message flow, never as a step of either process. Each pool has its own start and end.
- What starts the process and each way it ends (start, end).
- Who or what does each task: a person (kind user), software on its own (service), or sending or waiting for a message (send, receive).
- Tasks in order; where the path splits on a condition (gateway, with a label per branch) and where paths run at the same time and join again (parallel).
- Things that happen to the process rather than being done by someone: a message arrives, a timer runs out, an error is caught (event, with trigger message, timer, error or signal). A start or end set off by one gets the trigger too.
Use bpmn only when the user asks for BPMN; otherwise activity says the same with less notation.`,
	"state": `- The one thing whose life this is (an order, an account, a ticket), and its states: each a condition it stays in, not an action.
- The first state and the final ones.
- Every transition: from which state to which, and the event that causes it (the edge label). Ask which transitions are not allowed when the source is silent, and whether a final state can be left again.`,
	"erd": `- The tables, each with its columns: name, type, and which are the primary key (pk) and foreign keys (fk).
- The relations and their cardinality (1 : 1, 1 : N, N : M), as the edge label. N : M usually means a table in between: ask.
- Do not invent columns; a table whose columns are unknown is drawn with the ones known, and the rest is a question.
- The notation the readers know: crow's feet by default; uml when they work in UML class models.`,
	"sequence": `- Who takes part, left to right in the order they first act: the person (kind actor), then each system.
- The messages in order: who calls whom, with what, and what comes back (kind reply).
- One scenario per diagram, the normal case first. Where the source branches (a wrong password, an empty result), show the cases in an alt fragment with a guard for each; a step that happens only sometimes is opt, a repeat is loop. Ask for the condition of each case instead of writing one.
- Ask what is synchronous and what is not when it matters to the reader.`,
	"usecase": `- The actors: people by role, and outside systems (kind actor). An actor who starts something is drawn on the left; a system that is only called, on the right.
- What each actor uses the system for, as a goal in their words ("Borrow a book"), not as a screen or a button.
- Which use cases always include another, or sometimes extend one (an edge between two use cases, labelled include or extend).`,
	"sitemap": `- The pages, and for each its one parent: an edge from parent to child. Exactly one page has no parent.
- A page reachable from several places still hangs under one parent; ask which, or leave the second link out.`,
	"mindmap": `- The one idea in the middle, its main branches, and what hangs under each: an edge from parent to child.
- Keep labels to a few words. More than about seven main branches reads badly: group them.`,
	"screenflow": `- The screens, as frames of this file: read them (get_design_context on the page or section) and use their ids as each node's screen. Never invent a screen that is not drawn; a missing one is a question.
- How the user gets from one screen to the next: the action, as the edge label ("Tap Sign in", "Wrong password"). If the file has a prototype, get_prototype_links gives the links: start from those.
- The path most users take first (tone main on its screens), then the other ways, error screens with tone error.
- A screen with several states (empty, filled, error) is one node per state only when the state matters to the flow.
Keep it to about 10 screens; a longer flow is several diagrams.`,
	"architecture": `- The parts: services, databases (kind database), people (kind user), and systems owned by someone else (kind external).
- The tier each part belongs to (group), listed top to bottom from the user down to the data.
- Who calls whom, and how, as the edge label (HTTPS, queue, SQL). The technology of a part goes in its note.
- Draw what exists or what was decided; a part that is only an idea is a question.
- If the team uses the C4 model, draw with notation c4: its colours tell a person, the system's own parts and outside systems apart.`,
}

// diagramGuide is the text for one type, or an error naming the types.
func diagramGuide(kind string) (string, error) {
	if kind == "" {
		kind = "userflow"
	}
	body, ok := guideByType[kind]
	if !ok {
		names := make([]string, 0, len(guideByType))
		for k := range guideByType {
			names = append(names, k)
		}
		sort.Strings(names)
		return "", fmt.Errorf("no guide for type %q; use %s", kind, strings.Join(names, ", "))
	}
	return fmt.Sprintf(guideCommon, kind, kind, body), nil
}

// guideSeen remembers which guides this session has been given, so the
// first create_diagram of a type hands over the guide instead of drawing.
var guideSeen = struct {
	sync.Mutex
	types map[string]bool
}{types: map[string]bool{}}

// markGuideSeen reports whether the guide for kind had been given before,
// and records that it has now.
func markGuideSeen(kind string) bool {
	if kind == "" {
		kind = "userflow"
	}
	guideSeen.Lock()
	defer guideSeen.Unlock()
	seen := guideSeen.types[kind]
	guideSeen.types[kind] = true
	return seen
}

// mermaidType is the diagram type a Mermaid source declares by its first
// word, so the guide shown first is that type's; "" for a flowchart (a
// userflow) or a kind the plugin does not read, which the plugin reports.
func mermaidType(src string) string {
	front := false // inside a --- front-matter block
	for _, line := range strings.Split(src, "\n") {
		line = strings.TrimSpace(line)
		if i := strings.Index(line, "%%"); i >= 0 {
			line = strings.TrimSpace(line[:i])
		}
		switch {
		case line == "---":
			front = !front
			continue
		case line == "" || front:
			continue
		case strings.HasPrefix(line, "sequenceDiagram"):
			return "sequence"
		case strings.HasPrefix(line, "stateDiagram"):
			return "state"
		case strings.HasPrefix(line, "erDiagram"):
			return "erd"
		}
		return ""
	}
	return ""
}
