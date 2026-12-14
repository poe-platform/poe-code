# Agent Spawn

Add coding agents to your application without teaching every workflow how each agent's command line and event format work. Agent Spawn turns a prompt and run options into an agent invocation, then brings output, tool activity, and session identifiers back through shared APIs.

Use it to build a task runner, a live coding dashboard, or a workflow that continues an earlier conversation. Your application can select an agent, display its progress, and resume its native session while keeping agent-specific launch arguments and event translation out of the workflow.

| Your workflow needs to…                 | Agent Spawn provides…                                          |
| --------------------------------------- | -------------------------------------------------------------- |
| Run a task with different coding agents | A shared prompt, model, working-directory, and mode interface  |
| Show progress while work is happening   | Streaming output and tool activity for a dashboard or terminal |
| Continue a task after a follow-up       | Native session identifiers and resume mappings                 |
| Give a run access to application tools  | Per-run MCP configuration translated for supported agents      |

Agent capabilities still differ. The selected agent must be installed and authenticated, and its host remains responsible for enforcing permissions.

```mermaid
flowchart LR
    App["Your task runner or dashboard"] -->|"Prompt and run options"| Spawn["Agent Spawn"]
    Spawn -->|"Agent-specific launch"| Agent["Installed coding agent"]
    Agent -->|"Native events and session"| Spawn
    Spawn -->|"Display progress or resume work"| App
```

## Usage

The selected agent must be installed and authenticated in the host environment.

```ts
import { spawn } from "@poe-code/agent-spawn";

const result = await spawn("codex", {
  prompt: "Explain the structure of this repository",
  cwd: process.cwd(),
  mode: "read"
});
console.log(result.exitCode, result.stdout);
```

Pi is a spawn-only agent that streams its native NDJSON event mode (`--mode json --print`).
It reuses the local Pi installation and auth/settings, supports model overrides and session
resume, and intentionally has no Poe configure/unconfigure flow or ACP pretence.

## Spawn modes

| Mode   | Purpose                                                                          |
| ------ | -------------------------------------------------------------------------------- |
| `yolo` | Full automation for trusted tasks.                                               |
| `auto` | The agent's native auto permission mode: safe actions approved, unsafe rejected. |
| `edit` | File-editing mode when the agent supports scoped permissions.                    |
| `read` | Read-only/research mode when the agent supports it.                              |

Codex read mode uses its native read-only sandbox. The host must support the required sandbox policy; unsupported hosts fail closed.

Omitting `mode` selects `auto`. Unsupported modes fail before launch; use `supportsSpawnMode(agentId, mode)` to check. Host-enforced permissions remain in effect.

## MCP at spawn time

Pass `mcpServers` as a map of server names to `{ command, args?, env?, timeout? }`. The package serializes that declarative config into agent-specific CLI arguments, environment variables, or a temporary workspace config file. For Codex, `timeout` sets the tool execution timeout in seconds (`tool_timeout_sec`). `listMcpSupportedAgents()` reports the current agents with spawn-time MCP support.

MCP server names and commands must be non-blank before provider-specific serialization runs. Goose rejects MCP entries with `env` or `timeout` values because its CLI argument format cannot preserve them, and OpenCode rejects MCP timeouts because its environment-config path cannot preserve them. Temporary MCP files are written only through non-symlinked target paths and bridged resources are cleaned up if setup fails.

## Resuming sessions

Pass `resumeThreadId` to continue a prior provider thread/session. Declarative agent configs decide where the resume arguments are inserted and how user-facing resume hints are rendered. Claude Code, Codex, Cursor, OpenCode, Goose, and Poe Agent have resume mappings; Poe Agent persists its local message history under `~/.poe-code/sessions/`.

## Autonomous streaming

`spawnAutonomous(streamSpawn, options)` drives a streaming ACP spawn to completion, renders events through the design-system ACP writer, and retries activity timeouts. It is shared by SDK autonomous spawn flows and loop runners. Activity timeouts and retry ceilings are disabled when omitted; set `activityTimeoutMs` and `maxTimeoutRetries` independently to opt in. `maxTimeoutRetries` counts total attempts. Cancellation remains available through `signal`. Parallel spawns start every call unless `maxConcurrent` is supplied.

For a live conversation dashboard, `createDashboardAgentRunner({ spawn, onOutput, onActivity, onUsage })` connects your normal streaming spawn function to the design system. Tool starts and completions update one entry in place, with concise Read, Search, List files, and Edit labels. Full command details stay available separately. The runner preserves spawn settings, reconciles streamed usage with final totals, and accepts `maxTimeoutRetries` for autonomous loops.

`streamAcpEventsToDashboard` also accepts an event stream directly. Structured input and failure states are retained across adapters; action summaries are presentation only and never execute shell text. Codex todo lists and ACP plan updates appear as an agent checklist with completion markers, separate from harness tasks and queued plan files. Long checklists stay compact, with the full list available in Details and replay output.

## ACP middlewares

Pass `middlewares` to `spawnStreaming` or `spawnAcp` to wrap the ACP session lifecycle. A middleware receives a mutable `SpawnContext` with session id, agent id, prompt/model/mode/cwd, accumulated events, usage, optional event stream, and any log file selected by the middleware. Middlewares must call `next()` at most once.

```ts
import { spawnStreaming, type AcpMiddleware } from "@poe-code/agent-spawn";

const telemetry: AcpMiddleware = async (ctx, next) => {
  await next();
  console.log(ctx.agent, ctx.threadId, ctx.usage);
};

const run = spawnStreaming({ agentId: "codex", prompt: "Summarize", middlewares: [telemetry] });
await run.done;
```

## Configuration Options

| Option                               | Type                                   | Description                                                                                  |
| ------------------------------------ | -------------------------------------- | -------------------------------------------------------------------------------------------- |
| `prompt`                             | `string`                               | Prompt sent to the agent.                                                                    |
| `cwd`                                | `string`                               | Working directory. Defaults to the caller's process cwd.                                     |
| `model`                              | `string`                               | Optional model override. Provider prefixes are stripped or preserved per agent config.       |
| `mode`                               | `"yolo" \| "auto" \| "edit" \| "read"` | Permission mode. Defaults to `auto`; unsupported agents fail before launch.                  |
| `args`                               | `string[]`                             | Extra args forwarded to the agent process.                                                   |
| `mcpServers`                         | `Record<string, McpSpawnServer>`       | MCP servers injected into the spawned agent.                                                 |
| `env`                                | `Record<string, string>`               | Per-invocation child environment overrides. Caller values take precedence.                   |
| `middlewares`                        | `AcpMiddleware[]`                      | Wrap `spawnStreaming`/`spawnAcp` execution for telemetry, logging, or post-processing.       |
| `captureOtel`                        | `boolean`                              | Capture native agent OTLP/HTTP JSON on host-runtime spawns.                                  |
| `captureOtelContent`                 | `boolean`                              | Opt in to native prompt/tool content capture.                                                |
| `useStdin`                           | `boolean`                              | Send the prompt through stdin when the agent supports it.                                    |
| `interactive`                        | `boolean`                              | Spawn the agent in interactive TUI mode.                                                     |
| `activityTimeoutMs`                  | `number`                               | Kill/retry inactive streaming processes after this many milliseconds.                        |
| `logPath` / `logDir` / `logFileName` | `string`                               | Persist spawn logs. `logPath` takes precedence. Message/tool content is redacted by default. |
| `logContent`                         | `boolean`                              | Include message text, reasoning, tool input, and tool output/path in ACP JSONL logs.         |

Native capture sets a per-spawn `poe.code.spawn.id` resource attribute and stores captured OTLP records plus the correlation id in backend-neutral ACP trace metadata. Unsupported agents and non-host runtimes warn and continue. Environment equivalents are `POE_CODE_CAPTURE_OTEL=1` and `POE_CODE_CAPTURE_OTEL_CONTENT=1`.

## Environment Variables

| Variable                        | Description                                                                                 |
| ------------------------------- | ------------------------------------------------------------------------------------------- |
| `POE_AGENT_BINARY`              | Overrides the executable used for the selected agent. Blank values use the agent's default. |
| `POE_CODE_CAPTURE_OTEL`         | Set to `1` to capture native OpenTelemetry from supported host-runtime agents.              |
| `POE_CODE_CAPTURE_OTEL_CONTENT` | Set to `1` to include prompt and tool content in native OpenTelemetry capture.              |

The package inherits `process.env` for child processes and may add agent-specific env overrides from declarative spawn config, such as `GOOSE_MODE` for Goose modes, `GOOSE_DISABLE_KEYRING=1` for Goose file-backed credentials, or `OPENCODE_CONFIG_CONTENT` for OpenCode MCP injection. Per-invocation `env` values override inherited and agent-specific values without mutating `process.env`.

## Integration notes

Cursor spawns use the authenticated `cursor-agent` installation and the user's Cursor account. The Cursor mapping does not inject Poe provider credentials; normal inherited and caller-supplied child environment values still apply. Supported modes map to Cursor's forced sandbox-disabled, forced edit, and plan/read-only modes. Cursor does not support `auto` mode.
