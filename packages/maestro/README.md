# Maestro

Move a queue of tasks through a repeatable process instead of manually handing each task from one agent prompt to the next. Maestro maps task states to prompts in a Markdown workflow, dispatches active states, and applies the resulting transitions.

Use it for work that has distinct stages, such as implementation and review, with tasks stored in a supported backend. The workflow document makes the rules inspectable, and terminal states tell the runtime when to stop work and clean up its workspace.

```mermaid
flowchart LR
    Need["Task enters an active workflow state"] --> Work["Dispatch its prompt and apply the result"]
    Work --> Result["Advance to another stage or finish the task"]
```

## Environment Variables

| Env var            | Used by                               | Behavior                                                                                                                                                                                                                               |
| ------------------ | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GH_HOST`          | `tasks.type: gh-issues`               | Overrides the GitHub GraphQL host used by the `gh-issues` task backend. Empty, unset, and `github.com` use `https://api.github.com/graphql`; any other value uses `https://<GH_HOST>/api/graphql`.                                     |
| `MAESTRO_GH_TOKEN` | turn-based GitHub Actions `gh-issues` | PAT or GitHub App token for the turn-based workflow template and `gh-issues` backend when configured as `tasks.auth.token: $MAESTRO_GH_TOKEN`. Use this instead of `GITHUB_TOKEN` when issue changes must trigger later workflow runs. |

`WORKFLOW.md` string config values can also reference environment variables with `$NAME`. The referenced name must contain only uppercase letters, digits, and `_`.

## Configuration Options

`WORKFLOW.md` frontmatter is the maestro config.

| Field       | Type   | Default                                                                        | Behavior                                                                                                                   |
| ----------- | ------ | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `tasks`     | object | required                                                                       | Task-list backend config passed to `@poe-code/task-list`.                                                                  |
| `states`    | object | required                                                                       | State map. States with `prompt` are active and dispatched; states with `terminal: true` stop work and clean up workspaces. |
| `polling`   | object | `{ interval_ms: 30000 }`                                                       | Polling behavior.                                                                                                          |
| `workspace` | object | `{ root: "<os tmp>/poe-code-maestro" }`                                        | Workspace allocation behavior.                                                                                             |
| `agent`     | object | `{ service: "codex", max_concurrent_agents: 1, max_retry_backoff_ms: 300000 }` | Agent dispatch behavior.                                                                                                   |

| Field                       | Type   | Default   | Behavior                                                                                     |
| --------------------------- | ------ | --------- | -------------------------------------------------------------------------------------------- |
| `service`                   | string | `"codex"` | Default agent service for states that do not set `agent`.                                    |
| `service` for `ralph` tasks | string | ignored   | Ignored by the `ralph` workflow driver; ralph reads its agent from the plan doc frontmatter. |
| `list`                      | string | required  | Task list to poll. For `gh-issues`, this is `<project.owner>/<project.number>`.              |
| `max_concurrent_agents`     | number | `1`       | Maximum number of task workers running at once.                                              |
| `max_retry_backoff_ms`      | number | `300000`  | Maximum retry backoff after retryable failures.                                              |

| Variable           | Behavior                                  |
| ------------------ | ----------------------------------------- |
| `task.id`          | Backend task id.                          |
| `task.qualifiedId` | List-qualified task id.                   |
| `task.url`         | Task URL. Renders empty on file backends. |
| `task.description` | Task artifact body.                       |
| `task.name`        | Task title.                               |
| `task.state`       | Current task state.                       |
| `task.metadata`    | Task metadata, JSON-stringified.          |
| `task.list`        | Task list name.                           |

| Field         | Type   | Default | Behavior                     |
| ------------- | ------ | ------- | ---------------------------- |
| `interval_ms` | number | `30000` | Delay between polling ticks. |

## Artifact and transitions

On each poll, maestro dispatches tasks whose current state has a `prompt`.

The artifact is `task.description`.

Agents read the current artifact with `poe-code tasks get` and write it with `poe-code tasks set`. Use `poe-code tasks next` for the happy path. Use `poe-code tasks set-state` for explicit jumps. Use `poe-code tasks comment` for comments; comments are supported only by `gh-issues`.

Declaration order in `states:` is the happy path used by `poe-code tasks next`. Any state can transition to any other declared state.

## Workflow drivers

Maestro includes two built-in workflow drivers:

- `pipeline`: runs the prompt for the task's current state.
- `ralph`: runs plan-doc tasks through the ralph workflow driver.

The driver is selected from the task plan doc frontmatter `kind:` field. Tasks without `kind:` use the `pipeline` driver.

The `ralph` driver requires a file-backed task backend, such as `markdown-dir` or `yaml-file`. `gh-issues` tasks always use the `pipeline` driver.

## Turn-based mode

Turn-based mode runs one short-lived process per external event. Each invocation handles one transition and exits; no in-memory state is shared across invocations. Daemon mode is the existing long-running `poe-code maestro` process; see [Artifact and transitions](#artifact-and-transitions) and [Failure semantics](#failure-semantics) for daemon behavior.

Use turn-based mode for GitHub Actions, git hooks, and environments where a long-running process is unavailable or unwanted.

CLI:

```sh
poe-code maestro tick --task <id> --transition <from>:<to>
```

Flags:

| Flag                               | Required | Behavior                                                                      |
| ---------------------------------- | -------- | ----------------------------------------------------------------------------- |
| `--task <qualifiedId>`             | yes      | Task id. Unqualified ids use `agent.list`; qualified ids must match it.       |
| `--transition <fromState:toState>` | yes      | External transition edge.                                                     |
| `--list <name>`                    | no       | Overrides `agent.list`; also inherited from parent `poe-code maestro --list`. |
| `--config <path>`                  | no       | Path to `WORKFLOW.md`. Defaults to `./WORKFLOW.md`.                           |

For GitHub Issues storage, use `tasks.type: gh-issues`; the backend is implemented in [packages/task-list/src/backends/gh-issues.ts](../task-list/src/backends/gh-issues.ts) and documented in [@poe-code/task-list](../task-list/README.md#gh-issues). Configure `tasks.repo`, `tasks.project.owner`, `tasks.project.number`, and usually `tasks.auth.token: $MAESTRO_GH_TOKEN` in GitHub Actions; see [Examples](#examples).

There are no time-based retries in turn-based mode. If you need retry backoff, run the daemon. Retries are in-memory only and are intentionally lost on restart in both modes.

GitHub Actions workflows triggered by `GITHUB_TOKEN` do not chain. Use a PAT or GitHub App token as `MAESTRO_GH_TOKEN` to keep issue-label transitions firing follow-up runs.

Workflow template: [packages/github-workflows/src/workflow-templates/maestro-turn.yml](../github-workflows/src/workflow-templates/maestro-turn.yml).

## Failure semantics

Shutdown aborts the active polling tick before waiting for it to finish. The runtime checks that signal before fetching candidates and between dispatches, so large ticks stop claiming new work promptly. Workers already dispatched by that tick are then aborted during shutdown.

Workspace cleanup failures are logged with `logger.warn` and are not surfaced as `MaestroEvent` records. Terminal cleanup from reconcile, retry-queue cleanup, normal worker exit, and shutdown all continue releasing in-memory state even if `removeWorkspace` fails.

Retry state is intentionally in memory only. A process restart loses scheduled retry attempts; after restart, eligible active tasks are discovered again by polling and start a new in-memory attempt sequence. Persisted retry state is out of scope for this package.

## Examples

`markdown-dir` `WORKFLOW.md`:

```md
---
tasks:
  type: markdown-dir
  path: ./tasks
  create: true
  frontmatterMode: passthrough
  singleList: plans
agent:
  service: codex
  list: plans
  max_concurrent_agents: 1
  max_retry_backoff_ms: 300000
polling:
  interval_ms: 30000
workspace:
  root: ./.poe-code/maestro/workspaces
states:
  planned:
    prompt: |
      Work this task.

      {{ prompt }}
  done:
    terminal: true
  archived:
    terminal: true
---

{{ task.qualifiedId }}: {{ task.name }}

{{ task.description }}
```

`yaml-file` `WORKFLOW.md`:

```md
---
tasks:
  type: yaml-file
  path: ./tasks.yaml
  create: true
agent:
  service: codex
  list: backlog
  max_concurrent_agents: 1
  max_retry_backoff_ms: 300000
polling:
  interval_ms: 30000
workspace:
  root: ./.poe-code/maestro/workspaces
states:
  planned:
    prompt: |
      Implement the task.

      {{ prompt }}
    agent: claude-code
  review:
    prompt: |
      Review the task.

      {{ prompt }}
    mode: read
  done:
    terminal: true
---

{{ task.qualifiedId }}: {{ task.name }}

{{ task.description }}
```

`gh-issues` `WORKFLOW.md`:

```md
---
tasks:
  type: gh-issues
  repo: octo-org/octo-repo
  project:
    owner: octo-org
    number: 7
  auth:
    token: $GITHUB_TOKEN
agent:
  service: codex
  list: octo-org/7
  max_concurrent_agents: 1
  max_retry_backoff_ms: 300000
polling:
  interval_ms: 30000
workspace:
  root: ./.poe-code/maestro/workspaces
states:
  queued:
    prompt: |
      Work this issue.

      {{ prompt }}
  agent-running:
    prompt: |
      Continue this issue.

      {{ prompt }}
  human-review:
    terminal: true
  failed:
    terminal: true
  archived:
    terminal: true
  done:
    terminal: true
---

{{ task.qualifiedId }}: {{ task.name }}

{{ task.description }}
```
