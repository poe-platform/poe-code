# Maestro Task Browser

See which tasks need attention without opening every workflow document. Maestro Task Browser groups tasks by state in a terminal explorer, lets you read their details, and offers the actions supported by the task source.

Use it while supervising a Maestro workflow: inspect progress, open the relevant task, and act from the same view. It can use a named workflow or an already-open task list supplied by your application.

```mermaid
flowchart LR
    Need["Tasks at different workflow stages"] --> Work["Browse state groups and inspect a task"]
    Work --> Result["Choose the available action<br/>from one terminal view"]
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
