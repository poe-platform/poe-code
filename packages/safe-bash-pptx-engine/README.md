# PowerPoint engine compatibility entrypoint

Use the existing PPTX engine import path for presentation inspection, editing, and publication. This small workspace re-exports the engine from the PPTX command package.

```mermaid
flowchart LR
    A["PPTX engine import"]
    B["Presentation operations"]
    C["Edited package or extracted content"]
    A --> B --> C
```

- Presentation creation and editing APIs.
- Explicit byte sources, sinks, filesystem access, and cancellation.
- Shared length and color helpers.
- Host-supplied resource and publication limits.

## Use it

For new shell integrations, use [pptxCommands](../safe-bash-command-pptx/README.md). For direct package operations, follow the [SDK usage guide](../../docs/pptx/usage.md) and [byte transport guide](../../docs/pptx/package-usage.md). This compatibility workspace is private and has no standalone executable.

## Behavior and limits

Inputs can be bytes, async byte streams, or explicit filesystem paths. `Presentation.save()` accepts a sink with `write(bytes)` and optional `close()`. External links are not fetched. Resource limits are unlimited unless supplied; chunk size controls I/O granularity rather than total size. The engine does not render presentations or claim complete PowerPoint compatibility.

See [presentation operations](../safe-bash-presentation-engine/README.md) for the shared implementation.
