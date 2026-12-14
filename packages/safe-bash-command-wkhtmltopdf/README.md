# wkhtmltopdf

Turn a generated HTML report into a PDF the recipient can keep. `wkhtmltopdf` renders supported static text, tables, images, and CSS layout, removing a manual print-to-PDF step from a reporting workflow.

Use the built-in renderer for its supported document profile or supply a trusted renderer when the report needs other fonts or layout capabilities.

```mermaid
flowchart LR
    Need["Generated static HTML report"] --> Action["wkhtmltopdf: render the supported layout"]
    Action --> Result["PDF ready to distribute"]
```

| Task                 | Command                                             |
| -------------------- | --------------------------------------------------- |
| Convert an HTML file | `wkhtmltopdf report.html report.pdf`                |
| Choose page size     | `wkhtmltopdf --page-size A4 report.html report.pdf` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { wkhtmltopdfCommands } from "@poe-platform/safe-bash/commands/wkhtmltopdf";

shell.use(wkhtmltopdfCommands());
const result = await shell.exec("wkhtmltopdf report.html report.pdf");
console.log(result.stdout);
```

## Behavior and limits

The default renderer handles static content and a limited CSS profile; it is not a browser. Unsupported layout features fail explicitly. Registration is opt-in, and `limits.maxPages` can cap the final page count. Flowing paragraphs paginate with supported font sizes, text colors, and links; tables can include embedded PNG images. Built-in fonts cover selectable WinAnsi text. Unsupported characters, including CJK, Cyrillic, and emoji, fail before publication; supply a renderer with appropriate fonts for those scripts. Failed rendering preserves existing output files.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.

The CLI and `runWkhtmltopdf(context)` share `context.memoryBudget` with sibling and nested work. Input buffers, HTML/CSS trees and layout, embedded-image work, PDF construction, and output staging reserve that caller-supplied allowance before allocation. Parsed HTML/layout and image scratch use conservative size estimates. Reservations retire on completion, failure, or cancellation; local resource, work, page, and output limits still apply. A trusted injected renderer receives the same allowance through `request.memoryBudget` and must reserve its own allocations. This accounts for explicit reservations, not filesystem backing, runtime overhead, native allocator internals, or process RSS.
