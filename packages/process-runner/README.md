# Process Runner

Launch host commands with streams, cancellation, and exit status. Use one runner contract for agent execution and managed process tooling.

```mermaid
flowchart LR
    Input["Executable and arguments"] --> Work["Host process"]
    Work --> Output["Streams and exit status"]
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
