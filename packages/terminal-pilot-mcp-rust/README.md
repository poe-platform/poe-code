# Terminal Pilot MCP Rust

Let an MCP client operate interactive terminal applications. Create sessions, send keys, inspect screens, and wait for output through Terminal Pilot's tool interface. This private Rust implementation exposes native bindings; its supported surface and host requirements are described below.

```mermaid
flowchart LR
    Input["MCP tool call"] --> Work["Terminal Pilot session in Rust"]
    Work --> Output["Interactive terminal and screen"]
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
