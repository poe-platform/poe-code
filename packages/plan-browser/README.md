# Plan Browser

Find the next ready plan without remembering which harness directory contains it. Plan Browser brings Pipeline, Experiment, and Ralph documents into one terminal view with previews and readiness state.

Use it to choose work, edit a draft, or archive a finished plan. Ready documents appear first, so keeping several kinds of agent workflow does not require separate browsing routines.

```mermaid
flowchart LR
    Need["Plans spread across supported<br/>harness directories"] --> Work["Preview and sort ready work in one explorer"]
    Work --> Result["Run, edit, or archive the selected plan"]
```

## Usage

`poe-code plan` opens the interactive explorer by default. From there, use `r` to
toggle `readiness: draft | ready`, `e` to edit, `a` to archive, or `d` to delete.
Ready plans sort first and have a trailing `✓`.

```sh
poe-code plan
poe-code plan browse
```

Non-interactive callers must select a plan explicitly:

```sh
poe-code plan view docs/plans/my-plan.md
```

## What it does

- Discovers plans across all supported plan systems
- Normalizes them into one list
- Formats per-source detail strings and previews
- Supports readiness toggle, edit, archive, and delete actions
- Powers `poe-code plan`

## Configuration Options

This package does not introduce any new config keys.

It discovers markdown plans from the shared plan directory. The default is
`docs/plans`.

YAML pipeline plans are discovered from the same directory. Plans in the `later/`
subdirectory are listed after active plans and grouped as saved for later. Broken
symlinks are skipped during discovery. Editor commands prefer `VISUAL` over `EDITOR`
and keep escaped spaces inside command tokens.

It respects the existing config option:

- `plan.plan_directory`

It also respects the existing environment variable:

- `POE_PLAN_DIRECTORY`

## Environment Variables

- `POE_PLAN_DIRECTORY`: overrides the shared plan directory.

## API

- `discoverAllPlans()`
- `runPlanBrowser()`
- `loadPlanPreviewMarkdown()`
- `savePlanForLater()`
- `restorePlanFromLater()`
- `archivePlan()`
- `deletePlan()`
- `editPlan()`
- `setPlanReadiness()`

Filesystem arguments use the shared native `FuseFileSystem` core. Injected cores remain owned by the caller. Discovery opens and closes its own native host core when `fs` is omitted. Archive and restore retain admitted directory inodes and never overwrite an existing destination.

Archive and delete are marked as destructive explorer actions. The explorer owns
the confirmation prompt before dispatching either file action.

Press `s` to move an active plan into `later/` or restore a saved plan. A missing save reason is prompted and stored as `saved_for_later.reason`. This is separate from the existing `r` readiness toggle. Discovery also supports YAML pipeline plans and skips broken symlinks; editor selection prefers `VISUAL` over `EDITOR`.
