# Manual QA guides

Check the behavior a user sees: navigate an interface, run a workflow, inspect the result, and verify failure handling. These checklists complement automated tests with hands-on validation.

```mermaid
flowchart LR
    Setup["Prepare the scenario"] --> Act["Perform the user workflow"]
    Act --> Inspect["Inspect output and behavior"]
    Inspect --> Result["Record a concrete result"]
```

| Area                              | Checklist                                       |
| --------------------------------- | ----------------------------------------------- |
| Interactive file exploration      | [Explorer TUI library](explorer-tui-library.md) |
| Package structure and diagnostics | [Package lint](package-lint.md)                 |
| Core agent interactions           | [Poe Agent tier 1](poe-agent-tier1.md)          |

Follow the selected checklist's prerequisites before running it. Package-specific checks can live alongside their package; [development guides](../development/README.md) link additional integration checklists.
