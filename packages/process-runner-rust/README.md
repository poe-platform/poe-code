# Process Runner Rust

Launch host commands with streams, cancellation, and exit status. Use one runner contract for agent execution and managed process tooling. This private Rust implementation exposes native bindings; its supported surface and host requirements are described below.

```mermaid
flowchart LR
    Input["Executable and arguments"] --> Work["Host process in Rust"]
    Work --> Output["Streams and exit status"]
```

## What you can do

| Capability                                                       | Node API                                        |
| ---------------------------------------------------------------- | ----------------------------------------------- |
| Spawn commands, preserve stdout/stderr and return exit codes     | `createHostRunner`                              |
| Cancel with AbortSignal or signal a child/process group          | `RunHandle.kill`                                |
| Open host environments and select interactive shell defaults     | `hostExecutionEnvFactory`                       |
| Replay deterministic runs and timed stream output                | `createMockRunner`, `createMockRunnerByCommand` |
| Upload and download workspaces with rollback and conflict checks | `uploadWorkspace`, `downloadWorkspace`          |

## Get started

```typescript
import { createHostRunner } from "@poe-code/process-runner-rust";

const run = createHostRunner().exec({
  command: "git",
  args: ["status", "--short"],
  stdout: "pipe"
});
for await (const chunk of run.stdout!) process.stdout.write(chunk);
const { exitCode } = await run.result;
```

## Usage notes

Run host commands through the same Node streams and cancellation API, with
independent Rust execution policies. Workspace transfers share the caller’s
`@poe-platform/safe-fs` peer runtime and native FUSE interface. Default filesystem
sessions close after each transfer; caller-supplied sessions remain open.

Stdin defaults to ignored input; stdout and stderr default to pipes. Explicit
environment maps replace the inherited environment. Detached runs and runs with
`killProcessGroup` signal the full process group on Unix and the child on Windows.
Already-aborted runs do not spawn or validate unused transport options. Process
errors and signal termination return exit code1; ordinary nonzero codes survive.
Result settlement and cancellation-listener removal happen once.

The own Node transport uses builtin child processes and retains stream, signal
and environment identities. Rust owns active-run stdio/group planning, result
admission, signal-target selection and lazy shell fallback order. The Rust core
uses std and the repository's own JSON and SHA cores; the single napi-rs addon is the only
native artifact.

This is an additive experimental process and workspace implementation.
Full malformed/getter fidelity, cross-platform artifacts remain in progress. Existing applications keep their
original TypeScript imports. Bounded cancellation measurements are not general
process performance or memory acceptance.
