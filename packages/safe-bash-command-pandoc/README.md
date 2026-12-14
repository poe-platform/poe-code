# Document conversion with pandoc

Convert documents between supported markup, office, and publication formats. Use a familiar shell command or a byte-oriented SDK to produce reports and move structured content between tools.

```mermaid
flowchart LR
    Input["Document bytes and resources"] --> Command["Document conversion with pandoc"]
    Command --> Output["Converted document"]
```

| Task                     | Use                                       |
| ------------------------ | ----------------------------------------- |
| Convert Markdown to text | `pandoc -f commonmark -t plain /input.md` |
| Create a Word document   | `pandoc /input.md -o /report.docx`        |
| Create a PDF             | `pandoc /input.md -o /report.pdf`         |

## Convert document bytes

```ts
import { convert } from "@poe-platform/safe-bash/commands/pandoc";

const result = await convert(
  [{ bytes: new TextEncoder().encode("# Hello\n") }],
  { from: "commonmark", to: "plain" },
  {}
);
```

For shell pipelines, register `pandocCommands()` from the same module and run the commands above.

## Behavior and limits

Use `inspectFormats` and `formatCapabilities` to select supported reader/writer combinations. The SDK also exposes `readDocument`, `writeDocument`, and structured `PandocError` diagnostics. Format support is specific to the implemented document model, not full native Pandoc parity.

DOCX preserves supported rich text, tables, footnotes/endnotes, bookmarks, links, and embedded raster images. Import reads final revision text and cached field/content-control results without evaluating fields, refreshing bindings, or changing the source. Markdown footnotes and EPUB note references survive supported round trips. PDF input extracts semantic text, tables, pictures, and supported link annotations.

DOCX exports supported TeX math as editable Word equations and imports basic Office Math as inline/display math nodes. Unsupported equations produce loss warnings; `--fail-if-warnings` stops before replacing the destination. Small caps survive supported JSON/HTML conversion but DOCX and PDF output reject them.

PDF output uses bundled fonts and supported raster codecs; text requiring shaping, bidirectional layout, or unsupported combining sequences fails explicitly. Supported image dimensions preserve physical sizing. Media is not downloaded implicitly. Resources, JSON/Lua filters, and citation processing use supplied capabilities. The citation engine is Frank Bennett's citeproc-js, licensed under CPAL or AGPL.

All exported default resource limits are `Infinity`. Set input, resource, output, AST, archive-expansion, page, image, and work limits for the conversion. See [the typed options](src/types.ts) for supported adapters and budgets.

For caller-backed conversions, `workingFiles.cacheBytes` inherits SafeFS `defaultStorageCacheBytes`. Multiple live page and integer-table caches add their memory costs; the per-cache budget is not a process-wide memory cap.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
