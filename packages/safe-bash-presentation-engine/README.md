# Inspect and edit PowerPoint packages

Work with slides, text, shapes, tables, images, and package relationships without launching PowerPoint. The presentation engine shares retained input and staged output across Safe Bash presentation commands.

```mermaid
flowchart LR
    A["PPTX package"]
    B["Inspect, select, and edit slides"]
    C["Published presentation or extracted content"]
    A --> B --> C
```

- Slide creation, copying, ordering, and removal.
- Text, tables, shapes, images, charts, and notes.
- Themes, layouts, masters, transitions, and supported animation edits.
- Retained inspection and extraction of media and opaque objects.
- Semantic validation and staged package rewrites.

## Use it

Applications register the public command plugin:

```ts
import { pptxCommands } from "@poe-platform/safe-bash/commands/pptx";

// shell is your configured Safe Bash instance.
shell.use(pptxCommands());
console.log((await shell.exec("pptx inspect slides.pptx")).stdout);
```

See the [presentation usage guide](../../docs/pptx/usage.md) for SDK creation, selection, and editing examples.

## Behavior and limits

The engine edits packages; it does not render slides or fetch external links. Limits are unlimited unless configured. Retained readers require `close()` and caller-owned storage; omitted cache sizes inherit SafeFS’s `defaultStorageCacheBytes`. This is a per-store allowance; simultaneous stores each add their own cache and working data. Memory filesystems retain backing data in RAM. Validation checks supported semantic rules, not XML schemas or complete PowerPoint conformance. Atomic output and multi-file publication require suitable host capabilities.

See [pptx](../safe-bash-command-pptx/README.md) and [the exported presentation API](src/index.ts).
