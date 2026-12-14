# Investigating agent behavior

Answer questions about agent behavior using the implementation that exists today. These entrypoints help you locate current capabilities, configuration formats, and runtime behavior before relying on a vendor CLI example or an older observation.

Use them to narrow an investigation to the package that owns the behavior and distinguish a supported feature from a historical experiment.

```mermaid
flowchart LR
    Question["Behavior to investigate"] --> Contract["Current API and configuration"]
    Contract --> Reproduce["Reproduce with the actual version"]
    Reproduce --> Finding["Explain the observed result"]
```

| Investigate                                          | Start with                                                      |
| ---------------------------------------------------- | --------------------------------------------------------------- |
| Agent names and declared capabilities                | [Agent definitions](../../packages/agent-defs/README.md)        |
| Launch arguments, modes, sessions, and event streams | [Agent Spawn](../../packages/agent-spawn/README.md)             |
| MCP configuration across agents                      | [Agent MCP Config](../../packages/agent-mcp-config/README.md)   |
| Hook configuration                                   | [Agent Hook Config](../../packages/agent-hook-config/README.md) |
| JavaScript runtime behavior                          | [SafeJS](../../packages/safe-js/README.md)                      |
| Reproducible model-output checks                     | [Snapshot testing](../development/SNAPSHOT_TESTING.md)          |

Research observations are version-specific. Package documentation and source describe the current contract; dated investigations should not be treated as promises about a newer runtime. Return to the [documentation index](../README.md) for design and usage guides.
