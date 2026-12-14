# Terminal PNG MCP Rust

Show an MCP agent how a terminal transcript looks, including its colors and layout. This private native server wraps terminal rendering as one tool that returns PNG image content.

Use it when a visual review needs more than plain text, such as checking aligned columns or highlighted messages. The client supplies ANSI output and receives the rendered image without managing its own font and rasterization pipeline.

```mermaid
flowchart LR
    Need["Client has ANSI output to inspect visually"] --> Work["Render through the native MCP tool"]
    Work --> Result["Review the terminal layout as a PNG"]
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
