# Terminal screenshots

See whether terminal output is readable as a user would see it, then share the result as a PNG. The screenshot utility captures regular command output or the visible screen of an interactive terminal and renders it with terminal window styling.

Use it to review help text, tables, spacing, or an interactive screen after a change. A captured terminal view makes layout problems easier to spot than inspecting raw escape sequences or a plain-text log.

```mermaid
flowchart LR
    Command["Command and arguments"] --> Capture["Output capture or PTY screen"]
    Capture --> Render["Terminal rendering"]
    Render --> PNG["PNG screenshot"]
```

## Capture a command

From the repository root with its dependencies available:

```sh
npm run screenshot -- <command> [args...]
npm run screenshot-poe-code -- --help
```

| Option                | Effect                                             |
| --------------------- | -------------------------------------------------- |
| `-o, --output <path>` | Choose the output PNG path                         |
| `--no-header`         | Omit the displayed command header                  |
| `--poe-code`          | Run through the development CLI with TTY emulation |

The default output is `screenshots/<command>.png`. Ordinary capture collects piped stdout/stderr; use PTY mode for full-screen interfaces.

## Capture an interactive screen

```sh
POE_SCREENSHOT_PTY=1 POE_SCREENSHOT_TIMEOUT_MS=3000 npm run screenshot-poe-code -- maestro tui --workflow ./WORKFLOW.md
```

Set `POE_SCREENSHOT_KEYS` to send comma-separated key tokens before capture, for example `down*2,shift-up`. Supported keys include arrows, Shift-arrows, Tab, Enter, Escape, Space, `ctrl-p`, `ctrl-k`, `ctrl-f`, `ctrl-b`, and single printable characters.

| Variable                         | Default                                    | Purpose                               |
| -------------------------------- | ------------------------------------------ | ------------------------------------- |
| `POE_SCREENSHOT_TIMEOUT_MS`      | `60000`                                    | Maximum capture duration              |
| `POE_SCREENSHOT_PTY`             | Unset                                      | Set to `1` for the visible PTY screen |
| `POE_SCREENSHOT_COLUMNS`         | `120` in PTY mode; `80` with TTY emulation | Terminal width                        |
| `POE_SCREENSHOT_ROWS`            | `40` in PTY mode; `24` with TTY emulation  | Terminal height                       |
| `POE_SCREENSHOT_KEYS`            | Unset                                      | Keys sent before capture              |
| `POE_SCREENSHOT_KEY_DELAY_MS`    | `250`                                      | Delay before the first key            |
| `POE_SCREENSHOT_KEY_INTERVAL_MS` | `75`                                       | Delay between keys                    |

On timeout, capture stops the child and saves the output collected so far. A saved PNG therefore does not by itself mean the command completed successfully. Capture forces color output and disables animated Poe Code spinners for a stable image.

See [Terminal PNG](../packages/terminal-png/README.md) to render terminal output from your own application.
