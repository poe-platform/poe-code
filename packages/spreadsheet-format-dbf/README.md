# DBF Spreadsheet Import

Import xBase tables into the shared spreadsheet model. Pair this reader with a CSV, XLSX, or other writer to convert DBF data into a format your application needs.

```mermaid
flowchart LR
    Input["DBF table"] --> Work["Typed worksheet cells"]
    Work --> Output["Selected output writer"]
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
