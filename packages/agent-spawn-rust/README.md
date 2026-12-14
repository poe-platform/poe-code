# Agent Spawn Rust

Build native coding-agent launches without duplicating each agent's flags, model spelling, and MCP settings. This private Rust implementation plans the invocation, supplies Node execution hosts, and normalizes supported output streams for a task runner or dashboard.

Use it when opting into the native implementation deliberately: the shared event and session data can drive progress displays and follow-up runs, while the catalog handles agent-specific launch details. Interactive and ACP execution still have the limitations described below.

```mermaid
flowchart LR
    Need["Task runner chooses a prompt and agent"] --> Work["Plan launch arguments and<br/>normalize agent events"]
    Work --> Result["Show progress and retain session information"]
```

## What you can do

- Build execution arguments alongside prompt-redacted display arguments.
- Look up immutable CLI and ACP configurations and agent aliases.
- Serialize JSON, Codex TOML, OpenCode environment and Goose MCP settings. Codex MCP timeouts use `tool_timeout_sec` in seconds.
- Merge environments with explicit variable deletion.
- Retry injected spawn handles with capped backoff, cancellation and attempt-tagged events.
- Drive autonomous streaming runs with an injected event consumer and activity-timeout retries.
- Run tuples or spawn thunks with bounded concurrency and group cancellation.
- Capture subprocess output with timeout/abort handling and Unix process-group cleanup.
- Normalize Claude, Codex, Cursor, native, OpenCode and Pi JSONL streams into shared events.
- Frame UTF-8 streams into lines and compose middleware with repeated-next guards.

## Get started

```typescript
import { buildSpawnArgs, listSpawnableAgents } from "@poe-code/agent-spawn-rust";

console.log(listSpawnableAgents().map((agent) => agent.id));
const launch = buildSpawnArgs("codex", {
  prompt: "Explain this repository",
  mode: "read",
  model: "openai/gpt-5"
});
console.log(launch.binaryName, launch.displayArgs);
```

```typescript
import { createSpawnRetry } from "@poe-code/agent-spawn-rust";

const retry = createSpawnRetry(spawnOnce);
const handle = retry("codex", { signal }, { maxAttempts: 3, backoffMs: 100 });
for await (const event of handle.events) render(event);
const result = await handle.result;
```

## Usage notes

Plan coding-agent launches with Rust. Launch arguments, permission modes, models, resume tokens, stdin fallback and MCP configuration come from the declarative Rust agent catalog.

An omitted permission mode selects `auto`. Agents without an unattended approval channel reject it; `yolo` requires an explicit request. Large UTF-8 prompts and embedded NULs use stdin where the selected agent supports automatic fallback. Display arguments redact prompt text while execution arguments preserve it.

This private, experimental package supplies CLI execution, registry and argument planning. Streaming execution is available; interactive and ACP execution are still being implemented. Runtime configuration and host environment factories are embedded in the package. Existing consumers retain the original `@poe-code/agent-spawn` package. Current native artifact checks cover macOS arm64; additional platforms and Python bindings remain pending. Rust does not guarantee better performance at the Node boundary.

Autonomous runs consume events concurrently with the result. Only `ActivityTimeoutError` failures retry; cancellation and other failures retain their original identity. Despite its name, `maxTimeoutRetries` counts total attempts, matching the original API. Attempts and activity duration are unlimited unless `maxTimeoutRetries` or `activityTimeoutMs` is supplied. A failed attempt can retry while its consumer is still pending; late rejections remain observed. Your consumer owns its rendering and cleanup. This factory does not yet provide the original terminal-backed `spawnAutonomous` export. The retry policy lives in the Rust core; Node still owns async tasks and subprocess I/O.

`runCommand` accepts a working directory, environment overrides, stdin and an abort signal. Timeouts return exit code 124; cancellation returns 130. Managed Unix commands run in their own process group, with TERM-to-KILL escalation and bounded group-exit polling. Output is retained without a size limit, matching the original API; avoid unlimited child output when memory is constrained.

Native capture listens on an ephemeral loopback port and supplies agent-specific
arguments, OTLP environment variables and a unique correlation ID. Unsupported
agents warn and return `undefined`. JSON payloads retain their parsed values;
protobuf bytes remain base64. Malformed JSON receives HTTP 400. Set the second
argument to `true` to request prompt and tool content. `drain()` closes the
receiver and returns its captured records. Bodies and records have no size cap,
matching the existing API; use finite capture sessions when memory is constrained.

Runtime resolution merges user and workspace policies, applies per-call overrides,
and rejects unsupported detach or workspace-transfer requests. Host
policies come from the owned Rust packages; Node performs filesystem and process
effects. The package ships one addon and local hosts. Filesystem operations use
the application's `@poe-platform/safe-fs` peer (`^1.0.43`), sharing its handles,
error classes and types. A filesystem supplied to `resolveSpawnExecution`
remains owned by the caller.

`spawn` uses the embedded planner, runtime and process hosts. Per-call environment
values override mode/MCP settings; `undefined` removes an inherited variable.
Skills and hooks are leased for the run, and temporary MCP JSON files merge with
existing settings before restoring their exact previous bytes. Cancellation and
activity deadlines reject; tee callbacks preserve their host object identity.
Logs append both channels on a best-effort basis. Dry runs redact the prompt and
skip resource, filesystem and process effects. `spawn.parallel` supports the same
bounded concurrency and cancellation options as injected parallel handles.

Streaming frames CRLF and final lines in Rust, normalizes agent events through the
owned adapters and keeps only unread delivery unless middleware requests history.
Closing delivery releases buffered events while the producer and middleware
transcript continue. Middleware runs around the process and may replace its event
stream. Usage and thread metadata remain in middleware context; raw streaming
results retain the original empty stdout contract. Streaming activity deadlines
reset on stdout only. Native capture records reach middleware before it completes.
`spawn.retry` uses this same execution path for attempt-tagged events and telemetry.

ACP execution embeds the owned Rust protocol client in the same addon. It
initializes and authenticates when required, creates or resumes sessions, and
returns assistant text, thread ID and reported response usage. Auto mode rejects
permission requests explicitly; yolo mode approves them. Abort cancels the active
session and disposes the client. Middleware keeps its transcript and may replace
the delivered stream; closing delivery releases unread events. ACP does not
support runtime overrides. MCP command and environment fields retain hidden own
properties at the host boundary.
