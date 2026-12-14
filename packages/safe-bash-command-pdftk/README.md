# `@poe-platform/safe-bash/commands/pdftk`

`createPdftkCommand(options?)` creates one command, `createPdftkCommands(options?)` returns the command family, and `pdftkCommands(options?)` registers it as a shell plugin. `PdftkCommandsOptions` describes configuration; all three factories accept no arguments.

Zero-dependency `pdftk` (PDF Toolkit) CLI for `@poe-platform/safe-bash` powered by `@poe-code/pdf-ast`. Assemble multi-handle page ranges, inspect and fill AcroForm fields from FDF/XFDF, flatten annotations into page content, burst documents, and apply backgrounds or stamps inside your virtual filesystem. Document, annotation and form-field inspection, FDF export and attachment extraction use retained random-access inputs and stages report output through the caller's filesystem, including stdin, encrypted inputs and atomic file publication. Document reports stream metadata, bookmarks, page geometry and labels with caller-backed traversal and deduplication. Scratch storage uses `TMPDIR`; use an external backend for large files. Attachment extraction stages decoded files before publication, preserves filename collisions and writes each destination atomically. FDF export preserves field hierarchy and duplicate-name behavior using caller-backed lookup and traversal records. Individual source COS values still require resident memory. `stamp`, `multistamp`, `background` and `multibackground` stream preserved content and caller-backed resource renames, fitting rotated crop boxes with PDFtk-compatible page origins. `attach_files` streams compressed payloads into caller storage, preserves duplicate names, and supports page attachment annotations. `rotate` iterates page ranges and stages the final rotation per page in caller storage, preserving relative rotations and last-selection-wins behavior. Plain `output` also uses caller-backed edits and streamed serialization, including XFA/XMP removal, appearance flags, stream compression, trailer IDs and output encryption. `cat` and `shuffle` iterate selections, copy one source graph at a time, preserve internal links to selected pages across ranges and input handles, and stage bookmark remapping and attachment collisions in caller storage. Named destinations resolve within their own input, so matching names in different PDFs keep separate targets. Internal links use the first selected occurrence of their target page; omitted target pages leave non-navigable links. Repeated pages keep independently fillable fields under PDFtk numeric parents (`field1`, `1.field1`, `2.field1`), skipping existing numeric names while retaining shared widgets within each source occurrence. `update_info` and `update_info_utf8` stream metadata stanzas and stage page overrides, labels and bookmark hierarchy through caller storage, preserving update order and trailer IDs. Long bookmark-title lines and numeric entities stream through caller storage without requiring a complete title string. `fill_form` reads text, XFDF and FDF from retained input, resolves duplicate fields on caller storage, and streams field edits and appearances. Generated text uses the selected simple font’s encoding, including custom character mappings; unsupported characters or font encodings return exit code 1 with a specific diagnostic through the command, `runPdftkCli`, and `runPdftkCliSync`, preserving input and existing output files. `burst` copies and atomically publishes one page at a time through caller storage, including compression and the document report. All supported command operations use retained execution, including form flattening: encoded appearances stream unchanged, traversal and widget identities use caller storage, and fallback text preserves existing behavior. `runPdftkCli` remains a buffered convenience API.

Pass `limits: { maxMemoryBytes }` to the command factory, or set
`maxMemoryBytes` on the shell execution limits to share an allowance across
nested commands and pipeline stages. The command limit also reserves against
the shell allowance. Values are nonnegative safe integers or `Infinity`; zero
admits no working buffers, and omission preserves existing defaults. This is
cooperative allocation admission, independent of input/output file sizes and
process RSS. Sources, decoded streams, parser/edit arenas, retained storage
caches and serialization buffers reserve before allocation. Operation cleanup
releases them on success, failure or cancellation. Caller-owned bytes outside the
operation, filesystem backing and runtime/GC overhead remain outside accounting; use a disk or external filesystem backend to spill large payloads.

The buffered APIs accept the same optional memory limit in their final options
argument. Pass a shared `memoryBudget` when composing calls. Buffered results
stay staged until success, preserving existing destinations on budget failure or
cancellation. Their AST arenas retain conservative charges until the call ends.

```ts
const options = { limits: { maxMemoryBytes }, memoryBudget };
await runPdftkCli(argv, files, signal, options);
runPdftkCliSync(argv, files, signal, options);
```

## Features

| Operation | Description |
| --- | --- |
| `cat` / `shuffle` | Multi-handle page assembly (`A=a.pdf B=b.pdf cat A1-2 B1east A3-end`); exclude pages with `1-end~3-5` or `~2`; space-separated ranges reject malformed tokens and unknown handles without publishing output |
| `dump_data` / `dump_data_utf8` / `update_info` / `update_info_utf8` | Inspect and update PDF metadata (`InfoBegin` is optional before `InfoKey`), hierarchical bookmarks (`BookmarkBegin`), and page labels (`PageLabelBegin`). Updates accept files, stdin (`-`, `/dev/stdin`, `/dev/fd/0`), and shell process substitution. |
| `dump_data_fields` / `dump_data_fields_utf8` / `generate_fdf` | Inspect AcroForm fields (`FieldType`, `FieldName`, `FieldValue`, `FieldStateOption`) or export FDF |
| `dump_data_annots` / `dump_data_annots_utf8` | Stream annotation types, decimal rectangles, page numbers and URI action chains with pdftk-compatible field names |
| `fill_form <fdf\|xfdf>` + `flatten` | Fill AcroForm fields and bake appearances into static page content; `replacement_font /Courier` uses the selected font for alignment, wrapping, and automatic sizing |
| `burst` | Split PDF into individual pages (`page_%04d.pdf`) and `doc_data.txt` |
| `rotate` / `background` / `multibackground` / `stamp` / `multistamp` | Page rotation and single-page or multi-page watermark/stamp composition |
| `attach_files` / `unpack_files` | Embed document-level or page-level (`to_page <n>`) file attachments and unpack embedded files |
| `input_pw` / `user_pw` / `owner_pw` / `allow` | Decrypt inputs and encrypt outputs, including burst pages; permissions default to none unless granted with `allow`. `encrypt_40bit` selects RC4/R2 and `encrypt_128bit` selects RC4/R3; the last strength flag wins. Without a strength flag, password-protected output uses AES-256/R6. |

## Quick Start

```ts
import { createShell } from "@poe-platform/safe-bash";
import { pdftkPlugin } from "@poe-platform/safe-bash/commands/pdftk";

const shell = createShell({
  plugins: [pdftkPlugin()]
});

await shell.exec("pdftk tax-form.pdf fill_form answers.fdf output filled.pdf flatten");
```

The workspace entrypoint exports `pdftkCommands()` for plugin registration,
`createPdftkCommands()` for the command collection, and
`createPdftkCommand()` for a single command. Each accepts an optional
`PdftkCommandsOptions` object; existing factory names remain available.

Configure `limits: { maxInputBytes: 16 * 1024 * 1024 }` to bound command input. `PdftkLimits` is exported for typed configuration; omitted limits default to `Infinity`. Long-running command loops yield to timers and cancellation, including Workers with frozen clocks.

Retained assembly, inspection, rotation and attachment extraction inherit SafeFS's `defaultStorageCacheBytes` for each paged backing store and `IntegerTable`'s default entry capacity for each lookup table. Pages allocate lazily and spill through the caller's filesystem. Tables within an operation keep sharing their existing backing store; assembly retains lookup tables per input. Account for the sum of live page caches, table entries and PDF source/object caches, plus decoded COS values and temporary buffers: the shared byte default is per cache, not a command-wide memory limit. `maxInputBytes` remains a separate input limit, and a memory filesystem also retains spilled bytes in memory.

PDF output requires `output <filename>`; use `output -` to write a PDF to stdout. Omitting the filename fails without emitting PDF bytes. Reports and FDF export default to stdout; `burst` and `unpack_files` retain their default filenames and directory. Page ranges beyond the selected input’s page count fail with exit code 1 without creating or replacing output. Output parent directories must already exist. Only input file operands count as file reads; existing output files and filenames matching option values are not preloaded.
Embedded attachment filenames are reduced to their final path component when extracting, keeping them in the chosen output directory.
