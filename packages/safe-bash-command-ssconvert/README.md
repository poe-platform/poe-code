# ssconvert

Convert and recalculate spreadsheet workbooks from scripts. Import and export supported formats, update workbooks, and produce chart or print output using the spreadsheet engine.

```mermaid
flowchart LR
    Input["Spreadsheet workbook"] --> Command["ssconvert"]
    Command --> Output["Converted or recalculated workbook"]
```

| Task                | Command                            |
| ------------------- | ---------------------------------- |
| Convert XLSX to CSV | `ssconvert budget.xlsx budget.csv` |
| Convert CSV to XLSX | `ssconvert data.csv data.xlsx`     |
| Convert ODS to XLSX | `ssconvert report.ods report.xlsx` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { ssconvertCommands } from "@poe-platform/safe-bash/commands/ssconvert";

shell.use(ssconvertCommands());
const result = await shell.exec("ssconvert budget.xlsx budget.csv");
console.log(result.stdout);
```

## Behavior and limits

Built-in codecs are available without injected options. The default environment is the C locale and UTC; callers can provide codecs and environment bindings. Format and formula support varies by profile, and some conversions retain document models in memory. Retained pages and indexes share the shell’s `maxMemoryBytes` allowance; external filesystem backing is still needed to keep spilled data out of RAM. XLSX files with embedded OLE/package attachments or XML mappings fail before replacing output.

Use explicit recalculation and workbook-update options when converting derived data. Output fidelity depends on the source and destination formats: formulas, names, print settings and charts have format-specific representations. Set a UTF-8 character locale for Unicode option values such as worksheet names; the C locale uses ASCII unless `profile.argumentEncoding` overrides it. The SDK exposes workbook conversion and update APIs through `poe-code/ssconvert`.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
