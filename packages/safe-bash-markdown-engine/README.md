# Structural Markdown parsing

Turn Markdown into blocks and inline nodes for document conversion and queries. The parser preserves source positions and resolves inline references after collecting document-wide definitions.

```mermaid
flowchart LR
    A["Markdown source"]
    B["Blocks and reference definitions"]
    C["Inline nodes for queries or conversion"]
    A --> B --> C
```

- CommonMark headings, fenced code, lists, quotes, links, and emphasis.
- Character references and source positions.
- Optional GFM tables, autolinks, strikethrough, and footnotes.
- Host-supplied work and allocation accounting.

## Use it

Internal consumers supply an `AdapterContext` named `accounting`:

```ts
import { parseCommonMarkBlocks, parseCommonMarkInlines } from "safe-bash-markdown-engine";

const document = await parseCommonMarkBlocks("# Hello\n\nA **small** document.", accounting);
const paragraph = document.blocks.find((block) => block.kind === "paragraph");
if (paragraph?.kind === "paragraph") {
  const inline = await parseCommonMarkInlines(paragraph.inline, document.definitions, accounting);
}
```

The context supplies checkpoints, allocation charges, bounds, cooperative yielding, and entity decoding.

## Behavior and limits

Raw HTML remains source text; parsing does not sanitize it. The engine performs no host-file reads, subprocess execution, or URL fetching. Callers own resource limits and cancellation through [AdapterContext](src/types.ts).

See [mdq](../safe-bash-command-mdq/README.md) for Markdown queries and [pandoc](../safe-bash-command-pandoc/README.md) for conversion.
