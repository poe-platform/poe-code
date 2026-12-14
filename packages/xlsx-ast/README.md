# XLSX Workbook AST

Read, inspect, edit, and write Excel workbooks through the shared spreadsheet model. Preserve supported formulas, styles, names, and metadata with explicit resource limits and cancellation.

```mermaid
flowchart LR
    Input["XLSX bytes"] --> Work["Workbook model"]
    Work --> Output["Edited XLSX bytes"]
```

## Get started

```ts
import { createEngine } from "@poe-code/spreadsheet-engine";
import { readXlsx, probeXlsx, createXlsxWriter, createXlsxStreamWriter } from "@poe-code/xlsx-ast";

const engine = createEngine({
  codecs: [
    {
      id: "xlsx",
      description: "XLSX workbook",
      extensions: ["xlsx"],
      probeContent: probeXlsx,
      probeSource: probeXlsx,
      contentProbe: true,
      read: readXlsx,
      readSource: readXlsx,
      readWorkbookSource: (source, context) => readXlsx(source, context, true),
      write: createXlsxWriter("2008"),
      writeStream: createXlsxStreamWriter("2008"),
      writeWorkbookSource: createXlsxStreamWriter("2008")
    }
  ]
});
```

## Usage notes

XLSB input is detected automatically. Supported binary imports preserve sheet
order, visibility, scalar cells, number formats, dates, hyperlinks, and editable
arithmetic/reference/SUM formulas. Unsupported binary formula tokens fail
explicitly; unsupported formatting produces loss diagnostics. Imported binary
parts and cells remain resident within the configured limits.

XLSX saves preserve supported threaded comments, icon sets, row/column formats,
protected ranges, dynamic-array metadata, and rich CALC/SPILL errors. Recalculation
still requires locally supported functions. Power Pivot models, XML mappings,
and embedded OLE/package attachments reject before conversion can discard them.
Embedded VBA is reported as dropped; macros are never executed or preserved.

For table import, `readCachedXlsx` accepts an admitted ZIP archive, its codec and
limits, a cancellation signal, and aggregate `work`/`retain` admission callbacks.
It returns stored values without parsing formulas, preserves ISO date strings and
declared dimensions, and exposes the workbook epoch and active sheet index.
Built-in number formats remain numeric IDs; custom formats remain strings.
Its UTF-8 XML parser starts before the member finishes decoding and closes the
producer on parse, cancellation or admission failure. It still returns resident
cells and retains parsed XML trees while extracting values.

This private workspace is shipped through the containing products. The full
`readXlsx` reader retains its Gnumeric compatibility profile and documented
fidelity limits.

With engine `workingFiles`, XLSX indexes and shared data use caller-backed scratch.
Integer-table entry caches are separate from `workingFiles.cacheBytes`; individual
rows, strings, parser tokens, and other metadata can remain resident. Memory-backed
scratch still occupies RAM.
