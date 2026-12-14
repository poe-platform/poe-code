# Terminal Pilot MCP Rust

Let an MCP-connected agent work through interactive prompts using the native Terminal Pilot implementation. The private server exposes session creation, key input, screen reads, and waits as tools, so the agent can observe a terminal before choosing its next action.

Use it for a supported local TUI or command that cannot be driven by one non-interactive invocation. The host and platform restrictions below still apply, and the application remains responsible for granting process access.

```mermaid
flowchart LR
    Need["Agent needs to operate an<br/>interactive command"] --> Work["MCP tools send keys and read<br/>the native terminal"]
    Work --> Result["Agent observes the screen<br/>before its next action"]
```

## What you can do

| Tools                                                             | Use                                    |
| ----------------------------------------------------------------- | -------------------------------------- |
| `create_session`, `get_session`, `list_sessions`, `close_session` | Manage named terminals                 |
| `fill`, `type`, `press_key`, `send_signal`                        | Send input and process signals         |
| `wait_for`, `wait_for_exit`                                       | Wait for matching output or completion |
| `read_screen`, `read_history`, `resize`                           | Inspect and resize terminals           |

## Get started

```typescript
import { createTerminalPilotMcpServer } from "terminal-pilot-mcp-rust";

await createTerminalPilotMcpServer().listen();
```

```typescript
const server = createTerminalPilotMcpServer();
const session = server.createMessageSession();
try {
  await session.handleMessage("initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "example", version: "1" }
  });
  console.log(
    await session.handleMessage("tools/call", {
      name: "create_session",
      arguments: { command: "/bin/sh", session: "shell", cols: 80, rows: 24 }
    })
  );
} finally {
  session.close();
  await server.close();
}
```

## Usage notes

This private additive rewrite preserves existing production imports. macOS runs
are verified; Linux execution, Windows binaries, Python bindings and general
performance acceptance remain unfinished. Dimensions are limited to 1–1000.
Captured output is retained until session replacement or runtime shutdown and can
grow with output. Keeping a closed server object also retains its tool declarations.
