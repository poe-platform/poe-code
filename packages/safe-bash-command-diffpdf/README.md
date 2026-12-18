# diffpdf

Find changed pages and review their text edits after a PDF is regenerated. `diffpdf` compares extracted text and optional layout geometry, so changes in internal PDF serialization do not send a reviewer searching through an otherwise unchanged document.

Use text mode for wording checks and layout mode when page bounds or text placement also matter.

```mermaid
flowchart LR
    Input["Previous and regenerated PDFs"] --> Action["Compare page text and selected geometry"]
    Action --> Result["Changed pages and optional removed/added text"]
```

| Task                      | Use                                  |
| ------------------------- | ------------------------------------ |
| Compare page text         | `diffpdf --text /old.pdf /new.pdf`   |
| Compare word tokens       | `diffpdf --words /old.pdf /new.pdf`  |
| Compare characters        | `diffpdf -c /old.pdf /new.pdf`       |
| Review changed words | `diffpdf --words --details /old.pdf /new.pdf` |
| Review changed characters | `diffpdf -c --details /old.pdf /new.pdf` |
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

Both `diffpdf` and `pdfdiff` accept two virtual paths. Text mode compares extracted words per page, ignoring line breaks and positioning; layout mode adds MediaBox and visible CropBox bounds, UserUnit scale, rotation, word bounds, and each glyph’s position, font name, size, writing direction, and transform. Coordinate and font-geometry differences up to 0.001 PDF user-space units are ignored; page rotation and UserUnit scale remain exact. Inherited page boxes are resolved; an absent CropBox defaults to MediaBox and is clipped to it. Box origins are significant. Images and arbitrary vector changes are outside this comparison; it is not a pixel-difference tool. Exit status is 0 for equality, 1 for differences, and 2 for invalid input. Defaults allow 32 MiB cumulative input and 1,000 pages per document. Explicit zero and `Infinity` limits are honored. A supplied command-context `memoryBudget` is shared by both PDF readers, decoded content, retained glyphs, and the current page comparison, including detailed alignment. Admission failures stop the command; reservations and anonymous scratch storage are released on success, errors, and cancellation. Scratch uses the caller’s virtual filesystem. No working-memory ceiling is added when no budget is supplied; this is allocation admission, not a process RSS limit.

`--words` (`-w`) uses the same word comparison as the default `--text`: a line containing “one two” equals two lines containing “one” and “two”. Word boundaries and order still matter. `--characters` (`-c`) compares their concatenated characters, also ignoring word boundaries. Text, word, and character modes use DiffPDF 2.1.3.1’s character equivalences: U+00AD, U+2010, U+2011, and U+2043 compare as ASCII hyphens, and U+0093/U+0094 compare as U+201C/U+201D quotes. U+2212 (minus sign) remains distinct. This applies only to comparison text; layout and PDF extraction retain literal Unicode. The default remains `--text`; when multiple modes are supplied, the last wins. `--help` (`-h`) prints usage without reading files.

`--details` (or `diffpdfCommands({ details: true })` in the SDK) adds a plain-text review beneath each changed-page summary. `-` marks removals from the old PDF and `+` marks additions to the new PDF. Positions are one-based inclusive ranges within each compared page, after margin filtering: words in text/word/layout mode and Unicode code points in character mode. Values are JSON-escaped arrays of words or a quoted character string. Unchanged text is omitted. For example, changing “one old end” to “one new end” with `--words --details` prints:

```text
Page 1 differs (words)
- words 2: ["old"]
+ words 2: ["new"]
```

Details follow the selected mode and page pairing, preserve exit statuses, and never modify either input. Layout-only changes with identical words are identified as geometry changes. An unmatched blank page still gets a page summary. Detailed comparison trims equal ends before aligning the remaining text; `limits.maxDiffCells` caps the alignment matrix at 1,000,000 cells per page pair by default. Exceeding it fails the command instead of returning incomplete edits. Summary-only comparisons do not allocate this matrix.

This is a headless Safe Bash command, not the DiffPDF 2.1.3.1 desktop application. Upstream's paired-page viewer, interactive navigation, on-page colored highlights, and Save As export of highlighted PDFs/images require its GUI and are intentionally outside this command's sandboxed interface. `--details` is a Safe Bash extension for reviewing text edits in stdout, not an upstream switch or a rendered-page highlight export. The command opens no windows and creates no report files; use shell redirection to save its text report. `pdfdiff` is an alias for this same implementation, with no separate upstream compatibility target.

`--pages1` and `--pages2` independently select pages in the old and new PDFs. Lists contain one-based page numbers and inclusive ascending ranges, separated by commas; pairs follow list order. Each omitted list selects all pages. Unequal list lengths still count as differences, including unmatched blank pages. Diagnostics show both original page numbers when they differ (`Pages 2 / 3 differ`); `-` denotes an unmatched page. Invalid or out-of-bounds ranges return status 2. Each list is limited by `maxPages`, including repeated pages; selecting fewer pages does not bypass the document limit.

`--margins TOP,RIGHT,BOTTOM,LEFT` defines a rectangular comparison area by excluding nonnegative distances from each displayed page edge, in points (1/72 inch). It respects page rotation, inherited visible CropBox bounds, and UserUnit scale. Only words fully inside the area are compared, including words touching its boundary. Excluded words also disappear from layout bounds and font comparisons; page geometry itself is still compared in layout mode. Margins apply to both PDFs, and an empty area is an error. Without this option, extraction is unchanged. These are Safe Bash command options exposing page pairing and margin exclusion; upstream DiffPDF's experimental automatic text zoning is not implemented.

`--password1` and `--password2` authenticate the old and new PDFs independently with user or owner passwords. SDK callers can set `diffpdfCommands({ password1, password2 })`; CLI values override the corresponding SDK defaults. Omitted passwords retain the parser’s empty-password behavior. Missing option values or failed authentication return status 2 before reporting differences. These options expose password authentication without an interactive prompt.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
