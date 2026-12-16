# diffpdf

Find which pages deserve review after a PDF is regenerated. `diffpdf` compares extracted text and optional layout geometry, so changes in internal PDF serialization do not send a reviewer searching through an otherwise unchanged document.

Use text mode for wording checks and layout mode when page bounds or text placement also matter.

```mermaid
flowchart LR
    Input["Previous and regenerated PDFs"] --> Action["Compare page text and selected geometry"]
    Action --> Result["Changed pages to focus review on"]
```

| Task                      | Use                                  |
| ------------------------- | ------------------------------------ |
| Compare page text         | `diffpdf --text /old.pdf /new.pdf`   |
| Compare word tokens       | `diffpdf --words /old.pdf /new.pdf`  |
| Compare characters        | `diffpdf -c /old.pdf /new.pdf`       |
| Compare text and geometry | `pdfdiff --layout /old.pdf /new.pdf` |
| Compare encrypted PDFs | `diffpdf --password1 old-secret --password2 new-secret /old.pdf /new.pdf` |
| Skip an inserted page | `diffpdf --pages1 1-3 --pages2 1,3-4 /old.pdf /new.pdf` |
| Ignore headers and footers | `diffpdf --margins 36,0,36,0 /old.pdf /new.pdf` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { diffpdfCommands } from "@poe-platform/safe-bash/commands/diffpdf";

shell.use(diffpdfCommands());
const result = await shell.exec("diffpdf --text /old.pdf /new.pdf");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Both `diffpdf` and `pdfdiff` accept two virtual paths. Text mode compares extracted text per page; layout mode adds MediaBox and visible CropBox bounds, UserUnit scale, rotation, word bounds, and font geometry. Inherited page boxes are resolved; an absent CropBox defaults to MediaBox and is clipped to it. Box origins are significant. Images and arbitrary vector changes are outside this comparison; it is not a pixel-difference tool. Exit status is 0 for equality, 1 for differences, and 2 for invalid input. Defaults allow 32 MiB cumulative input and 1,000 pages per document.

`--words` (`-w`) compares extracted word tokens, ignoring line breaks and positioning. `--characters` (`-c`) compares their concatenated characters, also ignoring word boundaries. The default remains `--text`; when multiple modes are supplied, the last wins. `--help` (`-h`) prints usage without reading files.

`--pages1` and `--pages2` independently select pages in the old and new PDFs. Lists contain one-based page numbers and inclusive ascending ranges, separated by commas; pairs follow list order. Each omitted list selects all pages. Unequal list lengths still count as differences, including unmatched blank pages. Diagnostics show both original page numbers when they differ (`Pages 2 / 3 differ`); `-` denotes an unmatched page. Invalid or out-of-bounds ranges return status 2. Each list is limited by `maxPages`, including repeated pages; selecting fewer pages does not bypass the document limit.

`--margins TOP,RIGHT,BOTTOM,LEFT` defines a rectangular comparison area by excluding nonnegative distances from each displayed page edge, in points (1/72 inch). It respects page rotation, inherited visible CropBox bounds, and UserUnit scale. Only words fully inside the area are compared, including words touching its boundary. Excluded words also disappear from layout bounds and font comparisons; page geometry itself is still compared in layout mode. Margins apply to both PDFs, and an empty area is an error. Without this option, extraction is unchanged. These are Safe Bash command options exposing page pairing and margin exclusion; upstream DiffPDF's experimental automatic text zoning is not implemented.

`--password1` and `--password2` authenticate the old and new PDFs independently with user or owner passwords. SDK callers can set `diffpdfCommands({ password1, password2 })`; CLI values override the corresponding SDK defaults. Omitted passwords retain the parser’s empty-password behavior. Missing option values or failed authentication return status 2 before reporting differences. These options expose password authentication without an interactive prompt.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
