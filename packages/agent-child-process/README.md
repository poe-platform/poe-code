# Agent Child Process

Turn a command's completion into the next agent task. Run a build, check, or other child process, capture its result, and optionally hand that result to an agent for follow-up.

This is useful when a workflow should react to a command instead of making a person watch it and paste the output into a conversation. The command and follow-up share the working directory and cancellation signal.

```mermaid
flowchart LR
    Need["Run a build or check"] --> Work["Capture completion and output"]
    Work --> Result["Agent investigates or continues the task"]
```

## Get started

```ts
import { execFile } from "@poe-code/agent-child-process";

const result = await execFile("node", ["--version"]);
console.log(result.stdout, result.exitCode);
```

Use `onExit` to attach an agent follow-up policy; the follow-up does not rerun the original command automatically.

## Exports

- `exec(command, options?)`
- `execFile(file, args?, options?)`
- `spawn(file, args?, options?)`

The package exports only its root entrypoint.

## Options

- `spawnProcess`: custom `node:child_process.spawn` implementation. Defaults to Node's `spawn`.
- `runAgent`: custom agent runner. Defaults to `@poe-code/agent-spawn`.
- `cwd`: working directory passed to the child process and agent follow-up.
- `env`: environment passed exactly to the child process.
- `signal`: abort signal passed to the child process and agent follow-up.
- `rejectOnNonZeroExit`: reject with `AgentChildProcessError` when the command exits non-zero.
- `context`: caller context included in the agent follow-up prompt.
- `onExit`: optional follow-up policy with `agent`, optional `model`, `prompt`, and optional `when` predicate.
