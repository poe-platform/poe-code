# XLSX Workbook AST

Edit an Excel workbook as structured data while keeping the supported workbook details that users expect to find when they reopen it. XLSX Workbook AST reads and writes cells, formulas, styles, names, and metadata through the shared spreadsheet model.

Use it beneath an import/export workflow that needs more than rows of text, such as changing values while retaining supported comments and formatting. XLSB import and explicit rejection or loss diagnostics make the documented format boundaries visible.

`replaceXlsxText(bytes, { search, replacement }, context)` replaces case-sensitive whole names directly in an XLSX package, including hidden cells, rich strings, formula string literals, validation prompts, comments, authors, properties, and all print headers and footers. It preserves formulas outside string literals, print control codes, run formatting, and untouched package parts. Replacement text spanning rich-text runs takes the first run's formatting. Register it as a codec's `replaceText` handler to use `engine.replaceText` with explicit input and output capabilities.

```mermaid
flowchart LR
    Need["Workbook that must remain<br/>useful after an edit"] --> Work["Update supported cells and<br/>retained workbook metadata"]
    Work --> Result["Return a workbook the<br/>recipient can keep using"]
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
      probeSource: (source, context) => probeXlsx(source, context, true),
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

For a stable range input, `probeXlsx(source, context, true)` returns a reader bound
to the validated package, or `false` for a non-XLSX archive. Consume it once within
the same operation. Registered cleanup releases an unused reader; ordinary
boolean probes and direct reads retain their existing behavior.

With engine `workingFiles`, XLSX indexes and shared data use caller-backed scratch.
Integer-table entry caches are separate from `workingFiles.cacheBytes`; individual
rows, strings, parser tokens, and other metadata can remain resident. Memory-backed
scratch still occupies RAM.
