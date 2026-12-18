# html-to-markdown

Make saved HTML useful as reading material for an agent or a document pipeline. `html-to-markdown` turns supported page structure into Markdown, so headings, text, and links can be reviewed without carrying all the HTML markup into the next step.

Use it after fetching a page or receiving an HTML export to produce notes, searchable text, or input for another document tool.

```mermaid
flowchart LR
    Input["A saved page or HTML export"] --> Action["Convert supported structure into Markdown"]
    Action --> Result["Readable material for notes or an agent prompt"]
```

| Task                   | Use                                        |
| ---------------------- | ------------------------------------------ |
| Convert standard input | `html-to-markdown`                         |
| Save converted output  | `html-to-markdown < /page.html > /page.md` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { htmlToMarkdownCommands } from "@poe-platform/safe-bash/commands/html-to-markdown";

shell.use(htmlToMarkdownCommands());
const result = await shell.exec("html-to-markdown", {
  stdin: "<h1>Hello</h1><p>Read <strong>this</strong>.</p>"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Ordered lists preserve signed decimal starts, `reversed`, and item `value` resets. Lists whose numbering cannot be expressed by Markdown use bullets with explicit number labels, including negative and long integers. Ordinary ascending lists keep Markdown numbering.

Headings and table cells stay on one line while preserving spaces inside code spans. Preformatted blocks inside these containers become inline code; surrounding prose whitespace is normalized.

Tables expand `colspan` and `rowspan` into empty covered slots, keeping content in the top-left slot and later cells in their correct columns. `rowspan="0"` covers the remaining rows of its row group. The first cell `align` attribute in each column supplies its Markdown alignment (`left`, `center`, or `right`); CSS is not evaluated. Expanded and padded slots count toward `maxTableCells`.

Large documents made of plain paragraphs and headings use paged conversion without building a document tree. Unsupported markup falls back to the full parser before any output for that document is written.

Parsing and rendering share one page cache sized by SafeFS `defaultStorageCacheBytes`, with additional bounded integer-table entries. Caches allocate lazily and spill through the injected filesystem; their budgets do not bound total process memory. Large workloads require retained positioned reads/writes and owned cleanup; a memory filesystem still keeps spill data in RAM. Configure `maxInputBytes`, `maxWorkUnits`, and other limits for accepted workloads.

`Shell.exec` captures output by default. For large conversions, use `captureOutput: false` with a streaming stdout sink. HTML character references decode in text and attributes, including named accents, legacy references without semicolons, and numeric references such as `&#128;` → `€`. Ambiguous references in attributes remain literal. Anchors spanning paragraphs produce a separate link for each paragraph. Conversion preserves link and image titles, resolves relative destinations against the first `<base href>` when it is an HTTP(S) or protocol-relative URL, and keeps protocol-relative destinations when no scheme is available. Without a usable document base, relative destinations stay relative. Conversion does not fetch linked resources or execute page scripts.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
