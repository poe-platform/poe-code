# DBF Spreadsheet Import

Bring an xBase table into a current spreadsheet workflow. The DBF reader maps supported records into typed worksheet cells so another registered writer can export them as CSV, XLSX, or another selected format.

Use it when a legacy data source still produces DBF files and downstream users need ordinary spreadsheet data. You supply the destination format instead of writing a dedicated DBF-to-destination converter.

```mermaid
flowchart LR
    Need["Legacy DBF table to reuse"] --> Work["Import records as typed worksheet cells"]
    Work --> Result["Export through the writer your users need"]
```

## What you can do

- Import `.dbf` files with `Gnumeric_xbase:xbase`.
- Preserve supported text, numeric, date and logical fields, using the declared
  database code page and skipping deleted records.
- Receive diagnostics for unsupported field types and unavailable code pages.

## Get started

```ts
import { createEngine } from "poe-code/ssconvert/core";
import { dbfFormat } from "poe-code/ssconvert/formats/dbf";

const engine = createEngine({ formats: [dbfFormat] });
```

## Usage notes

This module supports import only. Existing field fidelity, memo placeholders
and resource-limit contracts apply; it does not supply a DBF writer.
