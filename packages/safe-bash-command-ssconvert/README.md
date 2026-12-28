# ssconvert

Make spreadsheet data usable by the next tool without manually opening and saving each workbook. `ssconvert` converts supported formats and can recalculate or update workbooks, letting a scripted workflow prepare CSV data, an editable workbook, or print output.

Use explicit recalculation when the handoff depends on derived values, and choose the output format according to which workbook features the recipient needs.

```mermaid
flowchart LR
    Need["Workbook awaiting an update or handoff"] --> Action["ssconvert: recalculate and convert"]
    Action --> Result["Data or workbook ready for its consumer"]
```

| Task                | Command                            |
| ------------------- | ---------------------------------- |
| Convert XLSX to CSV | `ssconvert budget.xlsx budget.csv` |
| Convert CSV to XLSX | `ssconvert data.csv data.xlsx`     |
| Convert ODS to XLSX | `ssconvert report.ods report.xlsx` |
| Replace exact names in XLSX | `ssconvert --replace-text="Mira Vale" --replacement="Reviewer 7" review.xlsx edited.xlsx` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem. Raw filename bytes are preserved, including non-UTF-8 names on byte-capable filesystems:

```ts
import { ssconvertCommands } from "@poe-platform/safe-bash/commands/ssconvert";

shell.use(ssconvertCommands());
const result = await shell.exec("ssconvert budget.xlsx budget.csv");
console.log(result.stdout);
```

## Use the SDK

The leaf package exposes workbook conversion and update APIs through its
`safe-bash-command-ssconvert` entrypoint:

```ts
import { createEngine } from "safe-bash-command-ssconvert";

const engine = createEngine();
// Use engine.convert(...) or engine.replaceText(...) with your input and destination.
await engine.dispose();
```

## Behavior and limits

Text replacement preserves the XLSX package and uses case-sensitive whole-name
matching. It edits hidden cells, rich text, formula string literals, validation
prompts, comments, authors, document properties, and all print headers and footers.
Print controls, unrelated formulas, formatting, and unknown package parts remain
intact. It requires an output file and cannot be combined with conversion or
recalculation options. The SDK offers the same operation as
`engine.replaceText({ input, destination, search, replacement }, { signal })`.

Built-in codecs are available without injected options. The default environment is the C locale and UTC; callers can provide codecs and environment bindings. Format and formula support varies by profile, and some conversions retain document models in memory. Retained pages and indexes share the shell’s `maxMemoryBytes` allowance; external filesystem backing is still needed to keep spilled data out of RAM. Import working storage uses `TMPDIR` (relative to the current directory when needed), falling back to the current directory when unset or empty; the SDK’s `workingFiles.directory` takes precedence. XLSX files with embedded OLE/package attachments, XML mappings, or Power Pivot models allow worksheet-cell extraction (for example, to CSV) with loss warnings; saving them back to XLSX fails before replacing output. Embedded payloads are not extracted or fetched.

Use explicit recalculation and workbook-update options when converting derived data. PDF output uses bundled DejaVu sans, serif and monospace fonts with regular, bold, italic and bold-italic faces. Common Times and Courier names select serif and monospace fallbacks; other unavailable families use sans. Supply the SDK `fonts.resolve` capability when exact source-font metrics are required. PDF output uses bundled DejaVu sans, serif and monospace fonts with regular, bold, italic and bold-italic faces. Common Times and Courier names select serif and monospace fallbacks; other unavailable families use sans. Supply the SDK `fonts.resolve` capability when exact source-font metrics are required. Output fidelity depends on the source and destination formats: formulas, names, print settings and charts have format-specific representations. Set a UTF-8 character locale for Unicode option values such as worksheet names (`C.UTF-8`, `en_US.UTF-8`, `de_DE.UTF-8`, `en_GB.UTF-8`, or `pl_PL.UTF-8`, also accepting `.utf8` aliases); the C locale uses ASCII unless `profile.argumentEncoding` overrides it. Headless conversions accept `--display`, `--class`, `--name` and `--g-fatal-warnings`. `--gtk-module` reports unavailable modules on stderr and continues; it never loads host libraries. Module messages omit native timestamps for reproducible output. Headless conversions accept `--display`, `--class`, `--name` and `--g-fatal-warnings`. `--gtk-module` reports unavailable modules on stderr and continues; it never loads host libraries. Module messages omit native timestamps for reproducible output.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
