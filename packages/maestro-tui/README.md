# Maestro Task Browser

Explore a Maestro task list in your terminal. See tasks grouped by state, read their details, and invoke available actions through the shared explorer interface.

```mermaid
flowchart LR
    Input["Workflow task list"] --> Work["Interactive explorer"]
    Work --> Output["Task details and actions"]
```

## Get started

With a configured Maestro workflow at `WORKFLOW.md`:

```ts
import { runMaestroTui } from "@poe-code/maestro-tui";

await runMaestroTui({ workflowPath: "WORKFLOW.md" });
```

## API

- `runMaestroTui(options?)`: loads a workflow task list and launches the explorer.
- `buildMaestroExplorerConfig(options)`: builds an explorer config from an existing task list and task snapshot.

## Configuration

`runMaestroTui(options?)` accepts:

| Option         | Behavior                                                                                        |
| -------------- | ----------------------------------------------------------------------------------------------- |
| `workflowPath` | Explicit Maestro workflow path. Cannot be combined with `name`.                                 |
| `name`         | Named Maestro workflow resolved by `@poe-code/maestro`. Cannot be combined with `workflowPath`. |
| `taskList`     | SDK-only pre-opened task list. When provided, workflow loading is skipped.                      |
| `variables`    | Environment values passed to source-file edit actions. Defaults to `process.env`.               |

`buildMaestroExplorerConfig(options)` accepts:

| Option      | Behavior                                                    |
| ----------- | ----------------------------------------------------------- |
| `tasks`     | Initial task snapshot used for explorer rows.               |
| `taskList`  | Task-list backend used to load events for detail rendering. |
| `variables` | Environment values passed to source-file edit actions.      |
| `onRefresh` | Reloads tasks after edits or explorer refreshes.            |

## Environment Variables

| Env var  | Behavior                                                              |
| -------- | --------------------------------------------------------------------- |
| `EDITOR` | Used by the source-file edit action when `variables` is not provided. |

The detail pane renders non-Error loading failures. Task metadata uses a fence longer than any embedded backtick run, and issue URLs are trimmed before opening.
