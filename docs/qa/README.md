# Manual QA guides

Catch problems that only appear when someone uses the product: unclear prompts, broken navigation, unreadable output, or a workflow that leaves the wrong result. These manual checklists walk through real interactions and failure handling so automated test success is followed by a check of the user experience.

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
