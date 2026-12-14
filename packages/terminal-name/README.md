# Terminal Name

Find the right agent terminal when several tasks are running at once. Terminal Name labels the current tmux window or supported iTerm tab with a task name, making the terminal switcher useful as a task list.

Call it when a run starts or changes focus. Detection is best-effort, and unsupported hosts do not need their own naming integration.

```mermaid
flowchart LR
    Need["Several terminal tasks need<br/>recognizable labels"] --> Work["Detect the current supported window or tab"]
    Work --> Result["Show the task name where you<br/>switch terminals"]
```

## Get started

```ts
import { setTerminalTabName } from "@poe-code/terminal-name";

await setTerminalTabName("Fix login");
```

## Environment variables

These existing terminal variables are detected automatically; users do not need to configure them:

| Variable       | Purpose                                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `TMUX`         | Detects a tmux session.                                                                                                   |
| `TMUX_PANE`    | Identifies the calling pane and therefore its window. If absent, tmux naming is skipped to avoid renaming another window. |
| `TERM_PROGRAM` | Enables local iTerm tab naming when its value is `iTerm.app` and the process is outside tmux.                             |

## Configuration

The API accepts only the tab name. There are no config options or custom environment variables. Terminal naming is optional and needs no user interaction.

## Integration notes

Control characters are stripped from names. Empty names are ignored. The tmux process has a 500 ms timeout; launch errors, command failures and terminal write exceptions are ignored so naming cannot fail the caller's operation.
