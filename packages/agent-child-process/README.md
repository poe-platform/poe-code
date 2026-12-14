# Agent Child Process

Run a command, capture its result, and optionally ask an agent to follow up when it exits. Use the same working directory and cancellation signal for both steps.

```mermaid
flowchart LR
    Input["Command and arguments"] --> Work["Child process"]
    Work --> Output["Result and optional agent follow-up"]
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
