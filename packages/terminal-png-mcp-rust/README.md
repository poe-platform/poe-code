# Terminal PNG MCP Rust

Give an MCP client a tool for turning ANSI terminal output into a PNG image. Capture styled output with optional padding and terminal window chrome. This private Rust implementation exposes native bindings; its supported surface and host requirements are described below.

```mermaid
flowchart LR
    Input["ANSI text in MCP request"] --> Work["Terminal renderer in Rust"]
    Work --> Output["PNG image content"]
```

## What you can do

| Tool                  | Result                                                            |
| --------------------- | ----------------------------------------------------------------- |
| `render_terminal_png` | PNG image from ANSI text, with optional padding and window chrome |

## Get started

```typescript
import { createTerminalPngMcpServer } from "terminal-png-mcp-rust";

await createTerminalPngMcpServer().listen();
```

```sh
terminal-png-mcp-rust
terminal-png-mcp-rust --help
```

## Usage notes

The tool accepts required `ansiText`, optional non-negative integer `padding`,
and optional boolean `window`. It returns standard MCP image content with
`image/png` bytes. Rendering runs on the libuv worker pool so the Node event loop
can continue handling transport and cancellation. The server also exposes the
existing typed registration, message-session and transport API.

One bundled napi-rs addon contains the own MCP engine and portable terminal
rendering core. Rust owns tool definitions/input validation, ANSI/Unicode layout,
embedded JetBrains Mono outlines, rasterization and PNG encoding; Node supplies
stdio and callback transport. Python bindings are not yet provided. Font and
Unicode licenses are included.

This private additive package preserves existing imports. It renders the terminal
SVG dialect; general SVG and complex text shaping remain incomplete in the
underlying `terminal-png-rust` core. Native pixels can differ from the original
renderer. Full cross-platform distribution and aggregate acceptance are unfinished.
