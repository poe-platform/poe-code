# PowerPoint engine compatibility entrypoint

Keep an existing PPTX engine integration working while using the implementation owned by the PPTX command package. This compatibility entrypoint re-exports presentation inspection, editing, and publication APIs through the established import path.

It is useful to consumers that already depend on that path: they can continue calling the shared implementation without adding a second presentation engine.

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
