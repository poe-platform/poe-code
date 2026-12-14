# Spreadsheet AST

Represent workbooks independently of Excel, OpenDocument, or text formats. Read and update typed cells, formulas, styles, names, and metadata using immutable snapshots and explicit storage budgets.

```mermaid
flowchart LR
    Input["Workbook data"] --> Work["Shared spreadsheet model"]
    Work --> Output["Edits or format writer"]
```

## What you can do

- Own immutable workbook snapshots and reuse their validation while enforcing each call’s storage and work budgets.
- Apply ordered cell updates without changing the original workbook.
- Parse and format A1 addresses and inspect populated cell ranges.
- Preserve raw byte-string cells, cached formulas and value-owned number formats.
- Keep repeated row and column metadata compact with `repetitions`; use `expandAxes` when individual records are needed.

## Get started

```ts
import { snapshotWorkbook, updateWorkbook } from "@poe-platform/safe-bash/spreadsheet-ast";

const limits = {
  inputBytes: 1_000_000,
  outputBytes: 1_000_000,
  cells: 10_000,
  sheets: 16,
  operations: 100
};
const workbook = snapshotWorkbook(
  {
    sheets: [
      {
        id: "sales",
        name: "Sales",
        cells: [{ row: 0, column: 0, value: { kind: "number", value: 42 } }]
      }
    ]
  },
  limits
);
const edited = updateWorkbook(
  workbook,
  [{ sheet: "sales", row: 0, column: 0, value: { kind: "number", value: 45 } }],
  limits
);
```

## Usage notes

Snapshots reject accessors, cycles and unsupported host objects instead of
retaining them. `Infinity` explicitly permits unbounded storage. Updating a cell
does not recalculate formulas; use a spreadsheet engine for calculation and
selected format modules for file conversion.

This private workspace is bundled into the containing products. It is not a
separately published npm package.
