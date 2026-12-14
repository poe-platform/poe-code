# Process Runner

Run commands as part of an application workflow without rebuilding stream, cancellation, and exit-status handling for every caller. Process Runner provides the host execution contract used by agent launchers and managed process tools.

Use it when your UI needs live output or a task should stop with its parent request. The same contract can also be supplied by a test runner, keeping process orchestration separate from the command's purpose.

```mermaid
flowchart LR
    Need["Workflow starts an executable with arguments"] --> Work["Stream output and handle cancellation"]
    Work --> Result["Use the exit status to choose the next step"]
```

## Get started

```ts
import { createHostRunner } from "@poe-code/process-runner";

const runner = createHostRunner();
const handle = runner.exec({
  command: "node",
  args: ["--version"],
  stdout: "inherit",
  stderr: "inherit"
});
console.log((await handle.result).exitCode);
```

## Overview

- Consumed by `@poe-code/agent-spawn`
- Consumed by `process-launcher`

## Host Factory

- `createHostRunner(options)` returns a `Runner` that launches commands with `node:child_process.spawn`.
- `options.detached` starts the child as a detached process and uses process-group kill on Unix.
- `hostExecutionEnvFactory` implements the shared execution environment contract for local host execution.
- Host environments do not upload, download, detach, or reattach because the caller workspace is already local and there is no addressable remote environment.

## Configuration

Import `uploadWorkspace` and `downloadWorkspace` from `@poe-code/process-runner/workspace-transfer` for portable transfers. Pass shared native `FuseFileSystem` cores as `fs` and `remoteFs` in Workers. Injected cores remain caller-owned; Node opens and closes its default host core for each transfer.

Workspace transfer validates a positive finite upload limit and applies gitignore traversal rules: an ignored parent must be unignored before its children can be included.
