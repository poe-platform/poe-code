# pptx

Inspect and edit PowerPoint presentations from a virtual shell. Read slide text and notes, inspect document structure, and work with presentation objects through the built-in document engine.

```mermaid
flowchart LR
    Input["PowerPoint presentation"] --> Command["pptx"]
    Command --> Output["Text, structure or edited presentation"]
```

| Task                    | Command                     |
| ----------------------- | --------------------------- |
| Inspect a presentation  | `pptx inspect slides.pptx`  |
| Read slide text         | `pptx text get slides.pptx` |
| Validate a presentation | `pptx validate slides.pptx` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { pptxCommands } from "@poe-platform/safe-bash/commands/pptx";

shell.use(pptxCommands());
const result = await shell.exec("pptx inspect slides.pptx");
console.log(result.stdout);
```

## Behavior and limits

The built-in engine owns document operations; an optional `engine` binding can replace it. `limits.maxArgumentBytes` bounds argument admission. Large documents need caller-backed scratch storage; some operations still use buffered document models.

Useful operation groups include slide text, frames, runs and paragraphs; speaker notes; properties, tags and settings; sections and shows; objects and fonts; XML parts; and package extraction. Semantic validation does not claim XML Schema validation. Extraction can require an explicit partial-output policy when the host cannot publish a complete transaction.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
