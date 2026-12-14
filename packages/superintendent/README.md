# Superintendent

Carry an implementation plan through building, inspection, and owner review. Superintendent coordinates those rounds against a Markdown plan and task board, with an owner decision before the normal loop marks the work complete.

Use it when a task needs separate agents to implement, inspect, and decide what still needs work. Findings feed the next decision, while the board keeps the requested work and current progress visible outside the conversations.

```mermaid
flowchart LR
    Plan["Plan and task board"] --> Builder["Builder implements"]
    Builder --> Inspectors["Inspectors review the work"]
    Inspectors --> Decision["Superintendent evaluates findings"]
    Decision -->|Another pass needed| Builder
    Decision -->|Request review| Owner["Owner reviews completion"]
    Owner -->|Approve completion| Result["Completed task board"]
    Owner -->|Request changes| Decision
```

## Package overview

This package provides:

- markdown document parsing for superintendent plans with YAML frontmatter
- Task Board parsing and runtime status writers
- runtime orchestration for builder, inspectors, superintendent, and owner review
- Toolcraft command groups that can be composed into CLI, SDK, and MCP surfaces
- testing helpers for in-memory loop simulation

The canonical workflow artifact is a single markdown file with frontmatter plus a required `## Task Board` section in the body.

## Run a plan

With a validated plan in `docs/plans`, run:

```sh
poe-code superintendent validate docs/plans/feature.md
poe-code superintendent run docs/plans/feature.md
```

Main commands:

```sh
poe-code superintendent run [docs...] [--agent <builder-agent>] [--tui]
poe-code superintendent validate <doc>
poe-code superintendent complete <doc> [--reason <text>]
poe-code superintendent install [agent] [--scope local|global] [--force]
poe-code superintendent plan-path
poe-code superintendent builder run <doc>
poe-code superintendent inspector list <doc>
poe-code superintendent inspector run <doc> [name]
```

Behavior notes:

- `run` starts the full loop and uses the live dashboard in terminal output. It also accepts `--tui` and `--worktree`. Builder agent resolution is `--agent <id>` first, then an explicit `builder.agent` in the plan frontmatter, then configured default agent. If none is set, `--yes` accepts the `claude-code` fallback; otherwise the CLI prompts.
- Queue follow-ups in the dashboard with Enter; Ctrl+P switches to adding a plan, and Alt+Up/Down chooses the message's target plan. Messages run through that plan's builder after completion and before the next plan. `--after-plan "Review the API" --after-plan "Verify the tests"` applies both messages to every initial or subsequently added plan.
- Esc opens browsing controls: `v` shows the task and plan list, Space pauses or resumes the loop, `e` opens the current plan, `l` opens the latest log, and `q` requests a graceful stop. Ctrl+C cancels immediately. Failed, stopped, or limited plans retain later queued work.
- `validate` checks frontmatter, supported prompt variables, and the Task Board shape.
- `complete` force-transitions the document status to `completed`.
- `install` installs the Superintendent skill and scaffolds the shared plan directory. `--force` overwrites an existing skill instead of failing.
- `plan-path` prints the directory where superintendent plan files belong.
- `builder run` executes only the builder role.
- `inspector run` executes one named inspector, or all configured inspectors when `name` is omitted.

Invalid config is reported instead of falling back to defaults, and missing
documents produce domain not-found errors.

## MCP tool names

Installed binary:

```sh
poe-superintendent-mcp
```

Exposed server tools:

- `superintendent.run`
- `superintendent.validate`
- `superintendent.complete`
- `superintendent.builder.run`
- `superintendent.inspector.list`
- `superintendent.inspector.run`

Runtime-injected workflow tool:

- `workflow_transition` — injected automatically for superintendent/owner runs when the current state allows transitions
- `builder.run` — available to superintendent turns for targeted builder follow-ups
- `inspector.run` — available to superintendent turns for targeted inspector reruns

`superintendent.run` uses the same runtime loop as the CLI command, but the MCP surface runs without the interactive dashboard.

## SDK

`runSuperintendentSequence({ docs, runAgent, ...options })` runs multiple plans in order. Supply a shared `createRunQueue()` instance instead of `docs` to append plans and targeted messages during execution. `afterEachPlan` mirrors the CLI flag; `onQueueChange` reports immutable snapshots. The result includes all plan results, follow-up results, and the final queue. Follow-ups preserve the builder's agent, mode, MCP servers, and working directory.

The installed `poe-code` SDK exposes the sequence and shared queue:

```ts
import {
  createRunQueue,
  runSuperintendentSequence,
  type SuperintendentSequenceOptions,
  type SuperintendentSequenceResult
} from "poe-code";
```

Import from the package root:

```ts
import {
  parseSuperintendentDoc,
  resolveSuperintendentDoc,
  updateStatus,
  transitionState,
  incrementRound,
  parseTaskBoard,
  hasTaskBoard,
  runLoop,
  runBuilder,
  runInspector,
  runAllInspectors,
  resolveTemplate,
  createLoopState,
  applyTransition,
  isComplete,
  superintendentGroup
} from "@poe-code/superintendent";
```

### Document

- `parseSuperintendentDoc`
- `resolveSuperintendentDoc`
- `updateStatus`
- `transitionState`
- `incrementRound`
- `parseTaskBoard`
- `hasTaskBoard`
- types: `ResolvedSuperintendentDoc`, `SuperintendentDoc`, `SuperintendentFrontmatter`, `StatusBlock`, `TaskBoard`, `TaskItem`

### Runtime

- `runLoop`
- `runBuilder`
- `runInspector`
- `runAllInspectors`
- `resolveTemplate`
- types: `LoopCallbacks`, `BuilderResult`, `InspectorResult`, `TemplateContext`

Pass a SafeFS `FuseFileSystem` as `fs`, explicit `cwd` and `homeDir`, and a `runAgent`
callback to `runLoop` or `runSuperintendentSequence` to run in Cloudflare Workers
without Node compatibility. Each run keeps its storage and runner isolated.
Injected filesystems belong to the caller; close them with `await fs.destroy()`
when finished. Node defaults open and close their own filesystem for each run.
Individual role functions accept an explicit `runner` option as well.

### State

- `createLoopState`
- `applyTransition`
- `isComplete`

### Commands

- `superintendentGroup`
- `createInstallCommand({ fs, cwd, homeDir, env })`
- `createPlanPathCommand({ fs, cwd, homeDir, env })`
- `createCompleteCommand(runtime)` and `createValidateCommand(runtime)`
- `createRunCommand(runtime)` and `createRunMcpCommand(runners, runtime)`
- `createBuilderGroup(runners, runtime)`, `createInspectorGroup(runners, runtime)`, and `createSuperintendentMcpGroup(runners, runtime)`

The command factories accept native SafeFS storage through
`runtime: { fs, cwd, homeDir, env }` for installation, configuration and document
operations in Workers. Host subprocesses and interactive terminal dashboards require
Node.js; portable loop callers provide their own agent execution callback.

## Environment Variables

Superintendent-specific config env var:

- `POE_SUPERINTENDENT_PLAN_DIRECTORY` — override where `superintendent run` discovers plan docs
- `POE_SUPERINTENDENT_TUI` — when `true`, enable the live dashboard by default for terminal TTY runs

The package also respects these generic runtime variables:

- `HOME` / `USERPROFILE` — used when resolving workflow-relative document paths for `run`
- `EDITOR` / `VISUAL` — used by the dashboard edit action; falls back to `vi`

## Configuration Options

Configuration lives in the superintendent markdown document frontmatter.

### Required document shape

```yaml
---
kind: superintendent
version: 1
builder:
  # agent is optional; omit it to use the configured default, prompt, or --yes fallback
  agent: claude-code
  prompt: |
    Build {{plan.path}}
superintendent:
  agent: claude-code
  prompt: |
    Review {{builder.summary}}
owner:
  agent: claude-code
  prompt: |
    Approve {{superintendent.summary}}
status:
  state: in_progress
  round: 0
  review_turn: 0
---
# Plan

## Task Board

- [ ] First task
```

### Root frontmatter fields

- `kind` — required, must be `superintendent`
- `version` — required numeric document version
- `extends` — optional relative path to a superintendent base file; resolves from the current document's directory
- `mcp` — optional map of named MCP server definitions
- `builder` — required builder role config
- `inspectors` — optional map of inspector role configs keyed by inspector name
- `superintendent` — required superintendent role config
- `owner` — required owner role config
- `max_rounds` — optional number, defaults to `100`
- `status` — required runtime status block

### Frontmatter inheritance

A superintendent plan can inherit frontmatter from a project-local base file:

```yaml
---
kind: superintendent
version: 1
extends: ./_bases/coding.md

owner:
  prompt: |
    Approve this feature-specific behavior.
status:
  state: in_progress
  round: 0
  review_turn: 0
---
```

Base files use `kind: superintendent-base` and contribute frontmatter only. The child document keeps its own markdown body and `## Task Board`.

```yaml
---
kind: superintendent-base
version: 1
builder:
  prompt: |
    Build {{plan.path}}.
superintendent:
  prompt: |
    Review {{builder.summary}}.
owner:
  prompt: |
    Approve.
max_rounds: 100
---
```

Path-valued `extends` must be a non-empty relative path. A base may also declare `extends` relative to its own directory. Cycles and chains deeper than five files are rejected.

Child frontmatter deep-merges over the base. Set a map entry to `null` to remove an inherited entry:

```yaml
inspectors:
  testing: null
```

### `mcp.<name>` config

- `command` — required executable
- `args` — optional string array of arguments
- `timeout` — optional positive number of seconds for tool-call timeout

### Role config

The `builder`, each `inspectors.<name>`, `superintendent`, and `owner` blocks support:

- `agent` — optional agent id. Parsed roles default to `claude-code`; `superintendent run` resolves an omitted builder agent from `--agent`, configured defaults, the `--yes` fallback, or an interactive prompt.
- `mode` — optional spawn mode
- `prompt` — required prompt template
- `mcp` — optional map of MCP server definitions available only to this role

### Status block

- `state` — required: `in_progress`, `review`, or `completed`
- `round` — required number
- `review_turn` — required number

### Body requirements

The markdown body must include a `## Task Board` section with checkbox list items:

```md
## Task Board

- [ ] open task
- [x] completed task
```

### Supported prompt template variables

The validator/runtime currently supports:

- `{{plan.path}}`
- `{{builder.summary}}`
- `{{builder.log}}`
- `{{inspectors.<name>}}`
- `{{superintendent.summary}}`
- `{{owner.feedback}}`
