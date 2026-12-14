# Agent Harness

Keep an agent task readable as Markdown while making its execution repeatable. Agent Harness pairs that document with a SafeJS script, validates its settings, and runs the script with only the host modules you supply.

Use it when a plan needs a custom loop or branching sequence beyond a single prompt. Snapshots and replay support let a matching harness resume its recorded execution instead of making the host reconstruct the workflow state.

```mermaid
flowchart LR
    Task["Markdown task and settings"] --> Validate["Validate settings and lint script"]
    Script["Reusable SafeJS workflow script"] --> Validate
    Validate --> Run["Execute with supplied host modules"]
    Run --> State["Saved execution checkpoint"]
    State -->|Resume matching harness| Run
    Run --> Result["Workflow result"]
```

## Get started

This is a private workspace API. Create a Markdown task and its sibling `.ajs` script before running:

```ts
import { runHarnessPair } from "@poe-code/agent-harness";

const result = await runHarnessPair("docs/plans/task.md", {
  modulesFor: () => ({})
});
console.log(result);
```

Add only the host modules that the script needs through `modulesFor`.

## API

- `runHarnessPair(mdPath, options)` resolves the matching `.ajs` file, validates frontmatter against any exported `schema`, lints the script, and runs it through `@poe-code/safe-js`.
- `listBuiltinTemplates()` returns bundled template pairs: `ralph-demo`, `coverage-demo`, `experiment-demo`, `pipeline-demo`, and `superintendent-demo`.
- `extractSchema(source, filename)` reads a harness script's exported schema for frontmatter validation.
- `resolvePair(mdPath)` resolves the Markdown/script pair for a harness document.
- `LintError` wraps lint diagnostics raised before execution.

## Harness pairs

A harness is a Markdown document plus a sibling `.ajs` script. The Markdown frontmatter configures the run; the body is passed to the harness import metadata. The `.ajs` file must export a default entry point and may export `schema` to validate frontmatter before execution.

`runHarnessPair` injects the `schema` module, wraps host modules for deterministic replay across resumes, and writes snapshots. Successful ordinary runs clean up completed snapshots; migrated runs retain a completed checkpoint and its ancestry so a later resume does not start fresh.

## Snapshots and resume

Pass a SafeFS `FuseFileSystem` as `fs` to run in Workers without `nodejs_compat`, with `homeDir` or an explicit `snapshotPath`. The same filesystem holds the pair, snapshots, and replay journal. Node callers can omit `fs` to open a native host filesystem for the operation. The operation closes its default host; injected cores remain owned by the caller.

Pass `snapshotPath` to control where snapshots are read and written. `resume` defaults to `true`; set `resume: false` to remove a completed snapshot and force a fresh run. If a snapshot exists, the underlying SafeJS source hash must still match the `.ajs` source.

The former `poe-code harness` CLI is unavailable. Use the workspace API directly.

## Built-in templates

`listBuiltinTemplates(directory?)` exposes template metadata with `kind`, `mdPath`, and `ajsPath`. Supply a directory when storing templates in a portable filesystem. `runHarnessCodegen({ fs, repoRoot, templateDirectory })` reads templates and publishes schemas through that filesystem; `sourceFs` optionally selects a separate template filesystem. `assertReplayEquivalent(path, modulesFor, { fs, temporaryDirectory })` verifies replay using the same portable storage.

## Configuration

This package does not read package-level configuration. Runtime behavior is supplied through `runHarnessPair` options: `modulesFor`, `allowedGlobals`, `budget`, `resume`, `signal`, and `snapshotPath`. `budget` accepts a SafeJS `Budget` shared by schema extraction and execution. Schema extraction has no implicit resource caps and honors `signal`; `extractSchema(source, path, { budget, signal })` accepts the same controls. Supplying an individual budget leaves other resource limits unset; current failure checkpoints never raise limits automatically. See [SafeJS recovery](../safe-js/RECOVERY.md) for budget and checkpoint behavior.
