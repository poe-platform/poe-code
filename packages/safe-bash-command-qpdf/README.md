# `@poe-platform/safe-bash/commands/qpdf`

`createQpdfCommand(options?)` creates one command, `createQpdfCommands(options?)` returns the command family, and `qpdfCommands(options?)` registers it as a shell plugin. `QpdfCommandsOptions` describes configuration; all three factories accept no arguments. `QpdfLimits` configures cumulative `maxInputBytes`, `maxOutputBytes`, and `maxArgumentBytes` through `options.limits`; omitted limits default to `Infinity`. Asynchronous execution yields between bounded work batches and honors cancellation.

Inspect, check, encrypt, decrypt, merge, split, rotate, and transform PDFs at the COS and page-tree level inside `safe-bash` virtual shells or directly from TypeScript. Page selection keeps the highest effective version of the primary and selected PDFs, including catalog version overrides; splitting preserves that version. `--min-version=1.7` raises the output PDF header version without lowering newer inputs; `--force-version=1.4` sets it exactly and disables incompatible object streams and encryption. Both apply to split outputs and accept `major.minor` versions. Output compresses unfiltered streams by default, including images; `--stream-data=compress` selects this explicitly, and `--stream-data=preserve` keeps existing stream encoding. `--overlay` and `--underlay` center stamps without enlarging them, shrink oversized stamps to fit, and account for page rotation and nonzero origins. Use `--password-file=pw.txt` to read the input password from the first line of a file in the shell filesystem, keeping it out of command arguments; `--password-file=-` reads it from stdin. Use `-` as the input to read a PDF from stdin or as the output to write a PDF to stdout. `qpdf in.pdf -` leaves stdin unread; `qpdf - -` transforms stdin to stdout. `qpdf @args.txt` reads one argument per line and resolves referenced files from the shell working directory.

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
await runQpdfCli(argv, files, undefined, signal, options);
runQpdfCliSync(argv, files, options);
```

## Features

| Capability | CLI Flag | Description |
| --- | --- | --- |
| Structural Check | `--check` | Validates COS xref/trailer/object graph and stream encodings, and reports version & repair status. Missing inherited MediaBox values warn and return `3` during checks, JSON export, and linearization; JSON and linearized output receive a Letter box. Missing or invalid page Resources warn and are repaired to an empty dictionary during checks, JSON export, page display, QDF output, linearization, rotation, annotation flattening, and appearance generation; valid inherited dictionaries are preserved. Ordinary copies remain clean. Page widgets missing from the catalog AcroForm field tree warn and return `3`; checks leave fields and annotations unchanged. Cyclic `/Pages` child links fail `--check` with status `2`; shared resources and valid inherited page trees remain supported. Invalid encoded streams fail checks with status `2`, even with `--warning-exit-0`. Ordinary rewrites preserve encoded bytes; detected decoding failures warn and return `3`. Flate backward-distance corruption fails `--check`; uncompressing or normalizing these streams fails with status `2` before replacing output files. Header-relative offsets in PDFs with leading bytes are read without reconstruction; `--show-xref` keeps offsets relative to `%PDF-`. Inputs without a usable `/Root` dictionary fail with status `2` before publishing output. Checks and transformations emit recovery warnings on stderr and exit `3`, including recovered secondary inputs selected with `--pages` or `--collate`. Warnings identify the source file and are not repeated when it is reopened. `--warning-exit-0` preserves warnings while returning `0`. `--no-warn` suppresses warning text without changing exit status or hiding errors; combine both flags for silent success. |
| Page & Object Inspection | `--show-npages` / `--npages`, `--show-xref`, `--show-object=<n\|trailer>`, `--json` | Combines page counts with object, xref, page-list, linearization, encryption, and validation reports in native qpdf order. Inspects page count, xref offsets and object-stream indexes, individual COS objects or the trailer dictionary, or QPDF v1/v2 JSON, including attachment names, references, descriptions, MIME types, checksums, and dates. |
| Encryption & Predicates | `--encrypt --user-password=… --owner-password=… --bits=256 --` (or `--encrypt user-password owner-password 256 --`), `--decrypt`, `--show-encryption`, `--is-encrypted`, `--requires-password` | Reports the permission mask, owner/user password matches, granular permissions and stream/string/file ciphers with `--show-encryption`, even when the password is omitted or incorrect. Preserves input passwords, encryption and permissions when rewriting or splitting unless `--decrypt`, `--encrypt` or an incompatible `--force-version` is supplied. Ordinary rewrites preserve PDF 1.7 Adobe extension level 8 with AES-256 encryption. Writes AES-256 encrypted PDFs (`--cleartext-metadata` leaves XMP streams unencrypted), decrypts PDFs and evaluates encryption status codes (`0`, `2`, `3`). Unknown encryption options fail with exit code `2` before writing output. Other encryption lengths are rejected with exit code `2`, including with `--allow-weak-crypto`. |
| Page Selection & Merge | `--empty --pages fileA.pdf 1-3,r1 fileB.pdf 1-5:odd -- out.pdf` | Supports `rN`/`z`, descending ranges, `x` exclusions, and terminal `:odd`/`:even` positional filters applied after all groups and exclusions. Keeps the primary input’s complete document information, bookmarks, named destinations, and embedded files. Page labels follow selected pages through reordering and collation. Each page source must have a valid Root dictionary and page tree; invalid sources fail before replacing output, including with `--empty` and `--collate`. |
| Page Splitting | `--split-pages[=n]` | Splits multi-page PDFs into numbered single-page or N-page files; zero or nonnumeric values keep one unsplit output. |
| Page Rotation | `--rotate=[+\|-]angle:range` | Applies relative (`+90`, `-90`) or absolute (`0`, `90`, `180`, `270`) rotation to page ranges. |
| QDF & Stream Modes | `--qdf`, `--stream-data=uncompress\|compress`, `--replace-input` | Writes editable QDF with indirect stream lengths for `fix-qdf`, normalizes and uncompresses/recompresses streams, or updates files in-place. Uncompression defaults to `--decode-level=generalized`, preserving RunLength streams and chains containing RunLength; `specialized` and `all` decode them. `none` preserves encoded streams, although requested content normalization can still decode Flate. |

## Quick Start

```ts
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";
import { Shell } from "@poe-platform/safe-bash";
import { qpdfCommands } from "@poe-platform/safe-bash/commands/qpdf";

const fs = createMemoryFuseFileSystem();
const shell = new Shell({ fs }).use(qpdfCommands());

await shell.exec("qpdf --empty --pages /part1.pdf 1-2 /part2.pdf z -- /merged.pdf");
```

The workspace entrypoint exports `qpdfCommands()` for plugin registration,
`createQpdfCommands()` for the command collection, and
`createQpdfCommand()` for a single command. Each accepts an optional
`QpdfCommandsOptions` object; existing factory names remain available.
`iterateQpdfPageRange(spec, pageCount)` yields selected page numbers on demand;
`parseQpdfPageRange` remains available when you need an array.

`--set-page-labels 1:D z:r --` starts decimal labels on page 1 and lowercase Roman labels on the last page. Label positions accept `z` and `rN` relative to the output page count after page selection; specifications must start on page 1 and increase in page order.

`--json-key=acroform` reports native QPDF widget records with field names, inherited values and flags, annotation metadata, and page positions. Fields without page widgets are omitted.

`--flatten-annotations` preserves form widgets and warns with exit code 3 when `NeedAppearances` is true. Combine it with `--generate-appearances` to regenerate their appearance streams before flattening.

Missing output parent directories are created recursively. Attachment and raw/filtered stream output preserves binary bytes. Only input file operands count as file reads; existing output files and filenames matching option values are not preloaded.

Ordinary rewrites discard unreachable objects, including deleted pages and their
unreferenced content streams. Live trailer metadata and shared resources remain.

Ordinary rewrites, `--decrypt`, and removal of info, metadata, structure, forms or
page labels, plus `--rotate`, `--overlay`, `--underlay` and `--flatten-annotations` page edits, use retained random-access input and caller-backed output staging,
including stdin/stdout, password-protected input and `--replace-input`. File
publication requires retained atomic staging from the injected filesystem; scratch
storage uses `TMPDIR`. Scratch page caches inherit SafeFS’s
`defaultStorageCacheBytes` per backing store; integer tables inherit SafeFS’s
entry-count default. Tables sharing a backing store share its page cache.
These bounds exclude PDF input caches, table bookkeeping, and output staging.
Spilled bytes remain on the caller’s filesystem; use an external backend for
large files. `--pages`
selections and ordinary merges use lazy ranges and process source documents
sequentially, including `--empty`, per-source passwords, stdin and repeated
sources. Repeated selections of the primary input reuse its completed object validation when the password is unchanged. Inactive inputs release range caches while retaining their acquired
identity. `--collate` interleaves lazy page batches with only one source document
active at a time; batch boundaries preserve independent resource copies.
Use `--collate=1,2` for different batch sizes per input; a multi-value list must have
one value per page specification. A single value applies to every input.
`@argument-file` inputs use retained range reads and incremental UTF-8 line
decoding. File sizes are admitted before reading, and expanded lines count
toward the configured argument budget.

`--copy-encryption` and `--encryption-file-password` are unsupported and fail before
writing output. Use `--encrypt` to set password protection explicitly.

`--split-pages` stages grouped results and their names on caller storage before
atomic file publication, including filename patterns, rotations and information/metadata/structure/form/label
removals. Page selections and collation compose with splitting through an unsaved
caller-backed graph, preserving indirect values between transformations.

`--show-linearization` prints the linearization dictionary fields and decoded page,
shared-object, and outline hint tables, followed by computed object assignments
for the document-open, first-page, private, shared, and remaining linearization parts. `--check-linearization` prints the validation
result after checking file offsets, compressed-object ordering, and page/shared-object
hints against actual page dependencies. Stale linearization metadata after an
incremental save is reported as not linearized. Malformed active
linearization produces warnings and exit code `3` in both `--check-linearization`
and `--check`; `--warning-exit-0` keeps the warnings but returns `0`. Both preserve revision and repair ordering through caller-backed traversal. `--check`, `--show-pages`, `--show-xref`, `--show-npages` and `--show-encryption` inspect retained inputs
through caller-backed object and page indexes, preserving repair and password
diagnostics without collecting input payloads. `--is-encrypted` and
`--requires-password` scan retained input in bounded chunks and validate supplied
passwords through caller-backed object storage. Page listings with `--with-images`
keep nested-form traversal state in caller storage. `--list-attachments` and
`--show-attachment` use caller-backed name traversal and key indexes, decoding
attachment payloads sequentially and validating all attachments before publishing
stdout. Listings print `key -> object,generation` for the embedded-file stream,
matching native qpdf. Add `--verbose` to include descriptions, preferred and platform-specific names, stream references, dates, MIME types, and stored checksums. `--show-attachment=key` selects an exact attachment key, never a preferred filename. Binary extraction preserves the original bytes.

`--json=1` and `--json=2` use retained input and caller-backed object, page,
outline and attachment traversal. Default `--json` (version 2) emits top-level document sections and page records, with COS objects in `qpdf`. Version 1 emits page records, encryption details, `objects`, and `objectinfo` by default. `--json-key` emits only the requested top-level sections plus `version` and
`parameters`; repeat it to select multiple sections. `--json-key=pages` includes
content references, image properties, page labels, and destination outlines using
native qpdf reference syntax. `--externalize-inline-images` applies before JSON
reporting in both the command and TypeScript SDKs, honoring `--ii-min-bytes`. `--json-object` filters
object entries. Inline base64 and `--json-stream-data=file` apply only when
object output is selected. `--decode-level=none` preserves the original compressed
stream bytes and filters in inline and file output; the default is `generalized`.
JSON and stream files are staged before publication; stdout and file
writes remain bounded and honor output limits and cancellation. `--json-input`
and `--update-from-json` parse incrementally into caller-backed object indexes,
including inline base64, external stream datafiles, stdin and repeated updates.
Reconstruction finishes before inspection, transformation or publication; invalid
JSON preserves native parser diagnostics using a bounded input window.

`--show-object` emits object syntax in bounded chunks. Combine it with
`--raw-stream-data` or `--filtered-stream-data` for binary stream output. The
command stages output on caller storage before writing stdout, so an output
limit or decoding failure does not publish a partial result.
