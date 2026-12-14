# Agent Harness Tools Rust

Build a native agent workflow without rebuilding its queue and document lifecycle. These private Rust bindings supply ordered work, plan discovery, stages, hooks, and run records for hosts that execute the actual agent callbacks.

Use them when a custom runner must accept follow-ups while a plan is running, preserve submission order, and retain completed and pending work after cancellation. The original harness APIs remain separate; compatibility limits are described below.

```mermaid
flowchart LR
    Need["Plans and follow-ups arrive during a run"] --> Work["Queue work and drive host callbacks"]
    Work --> Result["Retain completed results and pending tasks"]
```

Filesystem operations share the application's public `@poe-platform/safe-fs`
peer runtime, handles, errors, and types. Supplied filesystems remain caller-owned.

## What you can do

- Queue plans and follow-up messages, including plans still being validated.
- Preserve submission order when validation completes out of order.
- Publish frozen snapshots and retain unchanged item identities.
- Pause or cancel between items and retain completed and pending work.
- Normalize workflow participants with the embedded agent catalog.
- Run document workflows, hooks, stages and sequences with injected callbacks.
- Resolve loop agents and map source paths into execution worktrees.
- Discover workflow documents with project overrides and symlink/traversal checks.
- Discover markdown plans, filter kinds, and sort ready plans before drafts.
- Open plan task lists and archive plans with finalization metadata using native FUSE storage.

## Get started

```ts
import { createRunQueue } from "@poe-code/agent-harness-tools-rust";

const queue = createRunQueue({
  plans: ["docs/plans/build.md"],
  afterEachPlan: ["Review the result"],
  cwd: process.cwd()
});
await queue.run({
  async execute(item) {
    console.log(item.kind === "plan" ? item.path : item.text);
    return "completed";
  }
});
```

## Usage notes

This surface does not expose dashboards. It is not a full replacement
for the original package. Loop-agent callbacks use a structural symbol cancellation
type: original SDK callbacks can be supplied, but the original SDK's unique symbol
prevents the reverse full-module type assignment. Custom array/intrinsic hooks
and invalid untyped outcomes require further compatibility review. Existing
production imports remain unchanged.

A local memfs benchmark of 32 discoveries over 32 markdown plans takes about
34–38 ms native versus 58–65 ms in TypeScript. This scoped result does not establish
performance on other filesystems or platforms.

`runPoeCommand({factory, openSpec, detach, state})` opens an environment, uploads
its workspace, runs the command and records pending/running/terminal job updates.
`createPoeCommandSession({factory, state})` reuses an environment across commands.
Rust validates inactivity timeouts, encodes IDs and tracks committed job phases;
Node retains streams, promises, cancellation, input delivery, workspace operations
and caller-supplied state. Real process-group timeout behavior has separate macOS integration evidence;
it is not counted among the in-memory unit cases.

A local benchmark of 1,024 resolutions with absent configuration files takes
6–9 ms with the Rust package versus 4–6 ms with the original. This scope does not
currently demonstrate a performance improvement.

`uploadWorkspace(env, options)` stages filtered local files and promotes the
workspace only after successful writes. `downloadWorkspace(env, {conflictPolicy})`
refuses or overwrites local conflicts. Supply local and remote filesystem adapters
through `env.fs` and `env.remoteFs`. The owned process-runner implementation shares
the harness addon: Rust owns ignore rules, content hashes, conflict state and upload
transaction effects; Node executes filesystem operations and retains file buffers.
