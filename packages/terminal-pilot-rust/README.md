# Terminal Pilot Rust

Automate interactive CLI applications through a real pseudoterminal. Send keys, navigate prompts, inspect redraws, and wait for visible output when ordinary stdin and stdout are not enough. This private Rust implementation exposes native bindings; its supported surface and host requirements are described below.

```mermaid
flowchart LR
    Input["Input keys and actions"] --> Work["PTY application in Rust"]
    Work --> Output["Screen snapshots and history"]
```

## What you can do

| Capability                                                                    | API                                                              |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Track persistent cursor, styles, scrolling and alternate screens              | `TerminalBuffer`                                                 |
| Read frozen text and styled screen snapshots                                  | `TerminalScreen`                                                 |
| Encode named, Control and Alt keys                                            | `keyToSequence`                                                  |
| Remove CSI, OSC and terminal string controls                                  | `stripAnsi`                                                      |
| Automate a real PTY with input, waits, history, snapshots and signals         | `TerminalSession`                                                |
| Track independent sessions and shut them down with retryable escalation       | `TerminalPilot`                                                  |
| Reserve public names, resolve sessions and coordinate runtime shutdown        | `createTerminalPilotRuntime` from `terminal-pilot-rust/commands` |
| Create, fill, type, press keys, signal, wait, read, resize and close sessions | 13 automation commands from `terminal-pilot-rust/commands`       |

## Get started

```typescript
import { TerminalBuffer } from "terminal-pilot-rust";

const terminal = new TerminalBuffer(80, 24);
terminal.write("\x1b[32mPassed\x1b[0m\r\nReady");
console.log(terminal.renderLine(0));
console.log(terminal.displayBuffer.cursorY);
```

```typescript
import { TerminalPilot } from "terminal-pilot-rust";

const pilot = await TerminalPilot.launch();
try {
  const session = await pilot.newSession({ command: "/bin/sh" });
  await session.fill("echo ready\n");
  console.log(await session.waitFor("ready", { scope: "screen" }));
  console.log((await session.screen()).text);
} finally {
  await pilot.close();
}
```

## Usage notes

Dimensions are bounded to 1–1000 rows/columns. CSI parameters, grapheme text and
repeat work have explicit budgets. Public display views are snapshots; mutating
a returned cell array does not mutate the Rust engine.

This private additive rewrite's CLI, MCP integration
and Python bindings are unfinished. Existing imports remain unchanged. Nominal
TypeScript classes with private SDK fields require a public structural contract
when exchanging implementations. General Unicode width parity and cross-platform
acceptance remain under review.
