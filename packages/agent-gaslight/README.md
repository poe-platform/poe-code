# Gaslight

Keep an agent working through the follow-ups you would otherwise type yourself. Gaslight starts from a plan, then asks for checks such as simplification, testing, and delivery in the same conversation.

Use it when the next instruction depends on the work already discussed. The agent retains its thread context, while the configured follow-up sequence and usage history make the run easier to inspect.

```mermaid
flowchart LR
    Plan["Plan to implement"] --> Agent["Agent works in its conversation"]
    Agent --> Followup["Next configured check or instruction"]
    Followup -->|Same thread and context| Agent
    Agent --> Result["Run results and usage history"]
```

## CLI

```sh
poe-code gaslight docs/plans/feature.md --agent claude-code --model <model-id>
poe-code gaslight docs/plans/feature.md --archive
poe-code gaslight docs/plans/feature.md --tui --after-plan "Review the API" --after-plan "Verify the tests"
```

Omit the plan path to pick one interactively from your plans directory.
After a successful session, the CLI lists every completed plan and shows its archive destination when applicable.

With `--tui`, type a message and press Enter to queue it after the selected plan's configured rounds. Messages resume that plan's agent conversation. Alt+Up/Down changes the target; Ctrl+P switches to appending another plan. Esc then `v` shows the complete plan and message order. The repeatable `--after-plan` flag applies to every initial and subsequently added plan. Ctrl+C cancels the run.

The CLI also honors `{ "gaslight": { "archive": true } }`; use `--archive` or `--no-archive` for a one-off override.

Create `gaslight.yaml` at project or user scope:

```sh
poe-code gaslight install --local
poe-code gaslight install --global
```

Use `--force` to replace an existing config file. Existing configs are otherwise preserved.

Generate a config from local Claude and Codex traces:

```sh
poe-code gaslight ingest --agent claude-code --sources claude,codex --since 30d --limit 200
```

By default, ingest writes a temporary curated Markdown analysis input under `<cwd>/.poe-code/ingest/` so the analysis agent can read it from the workspace, then deletes it after analysis. Pass `--keep-data <path>` to preserve the file for inspection.

## How it works

1. Round 1: the agent gets your plan and implements it.
2. Rounds 2..n: each follow-up prompt resumes the same conversation.
3. You get a summary per round plus total token and cost usage.

## Example follow-ups

```yaml
prompt: Implement
auto-archive: false
followups:
  - Can this be simpler?
  - Did you test the real workflow?
  - Did you commit the changes?
```

## Configuration

The package loads the first existing file in this order:

1. `<cwd>/.poe-code/gaslight.yaml`
2. `<homeDir>/.poe-code/gaslight.yaml`

```yaml
agent: claude-code
vars:
  context: '{{file "context.md"}}'
prompt: Implement
auto-archive: false
followups:
  - Review {{context}}
  - Did you test the real workflow?
  - Did you commit the changes?
```

`prompt` and `followups` must be non-empty. `agent`, `vars`, and `auto-archive` are optional; `auto-archive` defaults to `false`. Variables use `{{name}}` placeholders in setup, prompt, follow-ups, and teardown. A variable value can include project-relative file content with `{{file "path"}}`; paths outside the project are rejected. CLI flags override the configured agent and model. Pass `prompt`, `followups`, and optional `vars` directly to `runGaslight` to bypass configuration lookup.

## SDK

```ts
import { runGaslight } from "@poe-code/agent-gaslight";

const result = await runGaslight({
  planPaths: ["docs/plans/feature.md"],
  agent: "claude-code",
  model: "<model-id>"
});
```

## Run options

- `planPaths`: Plan paths, resolved from `cwd`. Supply these or a live `queue`.
- `queue`: A `createRunQueue()` instance from `poe-code`. Append plans and targeted messages during execution; `queue.onChange()` reports ordered snapshots.
- `afterEachPlan`: Messages to run after every plan's configured rounds. Use with `planPaths`; when supplying `queue`, configure its `afterEachPlan` instead.
- `agent`: Agent identifier. Required unless configured in `gaslight.yaml`.
- `model`: Optional model override.
- `mode`: Optional spawn mode: `yolo`, `auto`, `edit`, or `read`. When omitted, `agent-spawn` uses `auto`.
- `archive`: Move each plan under sibling `archive/` after all rounds succeed. Defaults to `false`.
- `cwd`: Working directory. Defaults to `process.cwd()`.
- `homeDir`: Home directory used for global config lookup. Defaults to `os.homedir()`.
- `prompt`: Initial prompt. Must be provided together with `followups`.
- `followups`: Ordered follow-up prompts. Must be provided together with `prompt`.
- `vars`: Optional string values interpolated into setup, prompt, follow-ups, and teardown.
- `onEvent`: Receives round start and finish events.
- `signal`: Abort signal forwarded to every spawn.
- `fs`: Injectable filesystem for tests and custom hosts.
- `spawn`: Injectable agent spawn function for tests and custom hosts.

After all rounds for a plan finish successfully, Gaslight leaves the plan file in place unless `archive` is enabled. The run result contains each round's prompt, summary, and thread id, plus summed token and cost usage when the agent reports usage. When live queued work is used, `messages` contains the additional follow-up results and `queue` contains the final ordered state.

## Ingest options

- `sources`: Optional trace sources. Supported values are `claude` and `codex`.
- `analysisAgent`: Required agent identifier for prompt analysis.
- `model`: Optional model override for the analysis agent.
- `cwd`: Working directory. Defaults to `process.cwd()`.
- `homeDir`: Home directory used to find local trace stores. Defaults to `os.homedir()`.
- `since`: Duration string or date used to filter recent traces. Defaults to `30d`.
- `limit`: Maximum extracted human prompts. Defaults to `200`.
- `allWorkspaces`: Read traces from every workspace instead of only `cwd`.
- `outputPath`: Generated gaslight config path. Defaults to `.poe-code/gaslight.yaml` or an agent-prefixed variant when that file exists.
- `keepDataPath`: Persist curated analysis input at this path. Without it, ingest writes a temporary Markdown file under `.poe-code/ingest/` and deletes it after analysis.
- `dryRun`: Count the traces and prompts that would be analysed, then return the paths that would be written without spawning the analysis agent or writing any file.
- `onEvent`: Receives ingest progress events.
- `fs`: Injectable filesystem for tests and custom hosts.
- `spawn`: Injectable agent spawn function for tests and custom hosts.
- `collectHumanPrompts`: Injectable trace collector for tests and custom hosts.

The ingest result contains the generated config path, prompt data path, prompt count, and trace count.

The CLI accepts `--plans <paths...>` for sequential plans, `--worktree` for managed execution, and `--mode read|edit|yolo|auto` (default `auto`). Managed worktree execution belongs to the CLI and the root `poe-code` SDK wrapper; the package-level `runGaslight` options do not include `worktree`. `gaslight ingest` reads selected Claude/Codex traces with `--sources`, `--since`, `--limit`, and optional `--all-workspaces`, `--output`, and `--keep-data`. Existing `auto-archive`, setup/teardown, variable, and daemon settings remain independent of these options.

## Integration notes

For Workers without `nodejs_compat`, supply a native SafeFS `FuseFileSystem` as `fs`, explicit `cwd` and `homeDir`, and a `spawn` capability. Ingestion also requires `collectHumanPrompts`. These capabilities keep execution, configuration, ingestion output, and plan archives on the same portable storage. Node callers may use the host defaults, which close after each operation. Injected filesystems remain owned by the caller.
