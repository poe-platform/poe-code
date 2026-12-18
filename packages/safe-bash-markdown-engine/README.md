# Structural Markdown parsing

Work with a Markdown document's headings, paragraphs, and inline content as structure instead of scanning raw text. This parser supplies blocks and nodes for converters and queries while retaining source positions for results that need to point back to the document.

Document-wide reference collection lets a consumer resolve links defined elsewhere in the file. Use it as the parsing layer for a document tool, before deciding how to render or query the content.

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

Link and image destinations replace unpaired UTF-16 surrogates with U+FFFD before URI encoding. Valid Unicode, existing percent escapes, and URI punctuation retain their normal encoding.

See [mdq](../safe-bash-command-mdq/README.md) for Markdown queries and [pandoc](../safe-bash-command-pandoc/README.md) for conversion.
