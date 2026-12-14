# Choose your Poe Code workflow

Start with a single coding task, then add automation as the work demands it. Poe Code gives you terminal commands for direct runs, an SDK for application integration, and workflow packages for ordered steps or repeated attempts.

This guide helps you choose which interface fits the job: launch an installed agent, stream progress into your application, or let a runner carry a longer task forward without manually sending every follow-up.

```mermaid
flowchart LR
    Auth["Authenticate and configure"] --> Run["Run an agent"]
    Run --> CLI["CLI prompt"]
    Run --> SDK["SDK event stream"]
    Run --> Workflow["Pipeline, loop, or harness"]
    CLI --> Result["Output and workspace changes"]
    SDK --> Result
    Workflow --> Result
```

## Start an agent

Install and configure Poe Code using the [quickstart](../README.md). Running an installed coding agent also requires that agent's CLI and credentials.

```sh
poe-code login
poe-code configure
poe-code spawn codex "Summarize this repository"
```

Use `poe-code agent "Prompt"` for the in-process agent. `poe-code models` helps discover models, `poe-code auth status` shows authentication state, and `poe-code traces` opens run inspection tools.

| Task                                | Interface                                           |
| ----------------------------------- | --------------------------------------------------- |
| Configure an agent's provider/model | `poe-code configure`                                |
| Install or test a supported agent   | `poe-code install <agent>`, `poe-code test <agent>` |
| Launch an installed coding agent    | `poe-code spawn <agent> "Prompt"`                   |
| Run the built-in agent              | `poe-code agent "Prompt"`                           |
| Inspect effective settings          | `poe-code utils config show`                        |
| Read stored traces                  | `poe-code traces`                                   |
| Update the CLI                      | `poe-code update`                                   |

Commands provide their own `--help`. `--yes` accepts defaults for non-interactive use; otherwise configuration prompts for omitted choices. Run-capable commands support model selection and working-directory options as described in their help.

## Embed agent execution

The SDK exposes output as an event stream and a final result:

```ts
import { spawn } from "poe-code";

const { events, result } = spawn("codex", {
  prompt: "Review this package",
  cwd: process.cwd()
});

for await (const event of events) {
  console.log(event);
}
console.log(await result);
```

Use `spawn.pretty()` when you want built-in terminal rendering. [Agent Spawn](../packages/agent-spawn/README.md) covers lower-level adapters, model and permission modes, session resumption, and MCP injection. [Poe Agent](../packages/poe-agent/README.md) covers the plugin-based in-process runtime.

## Compose a longer workflow

| Workflow                                                 | Best for                                                |
| -------------------------------------------------------- | ------------------------------------------------------- |
| [Pipeline](../packages/pipeline/README.md)               | Execute a plan as ordered steps                         |
| [Gaslight](../packages/agent-gaslight/README.md)         | Send scripted follow-ups within one agent conversation  |
| [Ralph](../packages/ralph/README.md)                     | Iterate on a Markdown task                              |
| [Experiment Loop](../packages/experiment-loop/README.md) | Improve a measured result through repeated experiments  |
| [Agent Harness](../packages/agent-harness/README.md)     | Run an agent workflow with explicit execution structure |
| [Superintendent](../packages/superintendent/README.md)   | Coordinate task execution                               |
| [Maestro](../packages/maestro/README.md)                 | Run workflow-driven agent orchestration                 |

Supported runners accept managed worktrees for isolated repository changes. Successful runs reconcile back to the source checkout; failed or conflicted runs remain available for inspection. See [Worktree](../packages/worktree/README.md) for prerequisites, recovery, and SDK functions.

## Reuse the building blocks

| Package                                                  | What it provides                                             |
| -------------------------------------------------------- | ------------------------------------------------------------ |
| [Toolcraft](../packages/toolcraft/README.md)             | Command definitions exposed through CLI, SDK, and MCP        |
| [Safe Bash](../packages/safe-bash/README.md)             | Shell scripts and command plugins over explicit storage      |
| [SafeJS](../packages/safe-js/README.md)                  | JavaScript execution with granted capabilities and budgets   |
| [SafeFS](../packages/safe-fs/README.md)                  | Memory and backed filesystem adapters                        |
| [Memory](../packages/memory/README.md)                   | Store and retrieve repository knowledge                      |
| [Agent definitions](../packages/agent-defs/README.md)    | Agent metadata and aliases                                   |
| [Providers](../packages/providers/README.md)             | Provider metadata and credential resolution                  |
| [Markdown Reader](../packages/markdown-reader/README.md) | Retrieve a document's table of contents or selected sections |

## Manage settings

Project configuration lives at `.poe-code/config.json`; global configuration lives at `~/.poe-code/config.json`. Use [configuration utilities](../README_UTILS.md) to locate, inspect, and edit them. [Poe Code Config](../packages/poe-code-config/README.md) explains precedence and merge behavior.

Return to the [documentation index](README.md) for design, development, and manual QA guides.
