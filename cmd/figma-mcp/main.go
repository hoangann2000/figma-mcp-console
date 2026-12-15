// figma-mcp is a stdio MCP server that lets AI clients read and write Figma
// documents through a local WebSocket bridge to the Figma plugin.
//
// All sessions on a machine share one bridge on a single port: the first
// session to bind it serves every plugin window (one per open Figma file)
// and every other session; see internal/bridge.Router.
package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/hoangann2000/figma-mcp-console/internal/bridge"
	"github.com/hoangann2000/figma-mcp-console/internal/tools"
)

// defaultPort must stay in sync with the plugin: both ui.html and the
// manifest's devAllowedDomains point at ws://localhost:2000.
const defaultPort = 2000

// version is the release version reported to the MCP client. It is injected
// at build time from npm/package.json via -ldflags "-X main.version=<v>"
// (see npm/build.sh) and defaults to "dev" for local `go run`/`go build`.
var version = "dev"

func main() {
	// stdout is the MCP JSON-RPC transport; all logging must go to stderr.
	log.SetOutput(os.Stderr)
	log.SetPrefix("figma-mcp: ")

	port := flag.Int("port", 0, "WebSocket bridge port (default $FIGMA_MCP_PORT, or 2000)")
	styles := flag.Bool("styles", false, "print the diagram styles as JSON and exit (read by the desktop app)")
	flag.Parse()
	if *styles {
		os.Stdout.Write(tools.StylesJSON())
		return
	}
	if *port == 0 {
		if env := os.Getenv("FIGMA_MCP_PORT"); env != "" {
			fmt.Sscanf(env, "%d", port)
		}
	}
	if *port == 0 {
		*port = defaultPort
	}

	// Exit when the MCP client that spawned us dies. An orphaned session
	// would otherwise linger in the bridge election forever.
	go func() {
		ppid := os.Getppid()
		for range time.Tick(5 * time.Second) {
			if os.Getppid() != ppid {
				log.Print("mcp client exited, shutting down")
				tools.StopRecording()
				os.Exit(0)
			}
		}
	}()

	go func() {
		sig := make(chan os.Signal, 1)
		signal.Notify(sig, os.Interrupt, syscall.SIGTERM)
		<-sig
		tools.StopRecording()
		os.Exit(0)
	}()

	project := ""
	if cwd, err := os.Getwd(); err == nil {
		project = filepath.Base(cwd)
	}
	r := bridge.NewRouter(project, version, *port)

	server := mcp.NewServer(&mcp.Implementation{
		Name:    "figma-console",
		Title:   "Figma MCP Console",
		Version: version,
	}, nil)
	tools.Register(server, r)
	// After Register: it gives the router its plugin hook, read when the bridge starts.
	go r.Run()
	tools.RegisterPrompts(server)

	err := server.Run(context.Background(), &mcp.StdioTransport{})
	tools.StopRecording()
	if err != nil {
		log.Fatalf("mcp server stopped: %v", err)
	}
}
