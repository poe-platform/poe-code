# Terminal Pilot MCP

Give an MCP agent the feedback loop it needs to operate an interactive terminal program. Terminal Pilot MCP exposes sessions, key presses, screen reads, and waits so the agent can inspect a prompt and respond to what is actually displayed.

Use it for a configuration wizard or terminal UI that has no equivalent one-shot command. Named sessions keep the interaction alive across tool calls, with explicit tools to inspect or close it.

```mermaid
flowchart LR
    Need["Agent encounters a terminal-only workflow"] --> Work["Create a session, inspect its<br/>screen, and send keys"]
    Work --> Result["Continue the interaction across MCP calls"]
```

## Install

```sh
npm install -g terminal-pilot-mcp
```

## Run it

Development:

```sh
npx tsx packages/terminal-pilot-mcp/src/cli.ts
```

Built / installed package:

```sh
terminal-pilot-mcp
```

Programmatic:

```ts
import { main } from "terminal-pilot-mcp";

await main();
```

## Connect to an MCP client

**Claude Code** (`~/.claude.json` or project `.mcp.json`):

```json
{
  "mcpServers": {
    "terminal-pilot": {
      "command": "terminal-pilot-mcp"
    }
  }
}
```

**Claude Desktop** (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "terminal-pilot": {
      "command": "terminal-pilot-mcp"
    }
  }
}
```

**Cursor** (`.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "terminal-pilot": {
      "command": "terminal-pilot-mcp"
    }
  }
}
```

**Without a global install** — use npx in any of the configs above:

```json
{
  "mcpServers": {
    "terminal-pilot": {
      "command": "npx",
      "args": ["terminal-pilot-mcp"]
    }
  }
}
```

## Tools

`void` means the tool returns no payload.

| Tool                      | Input                                                                                                                   | Output                                                                                                                      |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `terminal_create_session` | `{ command: string, args?: string[], session?: string, cwd?: string, cols?: number, rows?: number, observe?: boolean }` | `{ session: string, pid: number }`                                                                                          |
| `terminal_fill`           | `{ session?: string, text: string }`                                                                                    | `void`                                                                                                                      |
| `terminal_type`           | `{ session?: string, text: string }`                                                                                    | `void`                                                                                                                      |
| `terminal_press_key`      | `{ session?: string, key: TerminalKey }`                                                                                | `void`                                                                                                                      |
| `terminal_send_signal`    | `{ session?: string, signal: string }`                                                                                  | `void`                                                                                                                      |
| `terminal_wait_for`       | `{ session?: string, pattern: string, timeout?: number, literal?: boolean }`                                            | `{ matched: true, line: string }`                                                                                           |
| `terminal_wait_for_exit`  | `{ session?: string, timeout?: number }`                                                                                | `{ exitCode: number }`                                                                                                      |
| `terminal_read_screen`    | `{ session?: string }`                                                                                                  | `{ lines: string[], cursor: { row: number, col: number }, size: { rows: number, cols: number }, exitCode: number \| null }` |
| `terminal_read_history`   | `{ session?: string, last?: number }`                                                                                   | `{ lines: string[], exitCode: number \| null }`                                                                             |
| `terminal_resize`         | `{ session?: string, cols: number, rows: number }`                                                                      | `void`                                                                                                                      |
| `terminal_close_session`  | `{ session?: string }`                                                                                                  | `{ exitCode: number }`                                                                                                      |
| `terminal_get_session`    | `{ session?: string }`                                                                                                  | `{ session: string, pid: number, command: string, exitCode: number \| null }`                                               |
| `terminal_list_sessions`  | `{}`                                                                                                                    | `{ sessions: Array<{ session: string, command: string, pid: number }> }`                                                    |

Practical notes:

- `terminal_fill` sends text all at once (`\n` → `\r`). Use for bulk text entry.
- `terminal_type` sends text character-by-character with a small delay between keystrokes. Use for TUI apps that react to each keystroke (vim insert mode, readline, etc.).
- `terminal_wait_for.pattern` is compiled as a JavaScript `RegExp` by default. Set `literal: true` to match the string exactly (no regex interpretation — safe for file names, dots, etc.).
- `terminal_wait_for_exit` blocks until the process exits and returns its exit code. Throws on timeout.
- `terminal_read_screen` and `terminal_read_history` include `exitCode: number | null` so you can check whether the session is still running without a separate call.
- `terminal_get_session` reads session metadata without any side effects — useful for checking `exitCode` before deciding whether to wait or close.
- `terminal_close_session` kills the process (if still running) and removes the session from the server's session map. After this call, the session name is invalid.
- `terminal_read_screen` returns the **current visible screen**, not scrollback.
- `terminal_read_history` returns ANSI-stripped output since session start.
- `terminal_list_sessions` returns **running** sessions only (sessions whose process has exited are excluded from the list but remain accessible via `terminal_get_session` until `terminal_close_session` is called).
- `observe: true` mirrors PTY output to `stderr`, useful when debugging MCP-driven runs.

Minimal MCP flow (one request per line):

```jsonl
{"tool":"terminal_create_session","arguments":{"command":"poe-code","args":["configure"]}}
{"tool":"terminal_wait_for","arguments":{"session":"<session>","pattern":"Pick an agent to configure:"}}
{"tool":"terminal_press_key","arguments":{"session":"<session>","key":"Enter"}}
{"tool":"terminal_read_screen","arguments":{"session":"<session>"}}
{"tool":"terminal_close_session","arguments":{"session":"<session>"}}
```

## Configuration Options

Configure the server through the MCP client entry: `command` and optional `args`. Runtime session behavior is configured per tool call with fields such as `command`, `args`, `cwd`, `cols`, `rows`, `observe`, `timeout`, and `last`.
