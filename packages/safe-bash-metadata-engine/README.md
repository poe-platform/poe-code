# File metadata for shell commands

Inspect virtual file attributes and present them using shell conventions. This shared engine supplies permission formatting, invocation budgets, and command helpers for Safe Bash metadata tools.

```mermaid
flowchart LR
    A["Virtual file attributes"]
    B["Metadata formatting and accounting"]
    C["Permissions and file information"]
    A --> B --> C
```

- Permission strings derived from file type and mode.
- Shared `MetadataCommandsOptions` and `MetadataLimits`.
- Command execution using the supplied filesystem and signal.

## Use it

Use [stat](../safe-bash-command-stat/README.md) to inspect files or [chmod](../safe-bash-command-chmod/README.md) to change supported modes:

```sh
stat report.txt
chmod 640 report.txt
```

These commands must be registered in your Safe Bash instance.

## Behavior and limits

Operations depend on the metadata and mutation methods supported by the chosen filesystem. The engine does not imply host-user identity, native ownership privileges, or universal backend support.

See [SafeFS](../safe-fs/README.md) for backend capabilities.
