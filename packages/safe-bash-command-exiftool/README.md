# Virtual ExifTool metadata

Read PNG and JPEG dimensions and inspect and edit admitted metadata in virtual files. Use the public
`@poe-platform/safe-bash/commands/exiftool` export; this private implementation
workspace is never an installation dependency for consumers.

Standalone `--help`, `-help` and `-?` print usage without accessing files.
Help observes cancellation and output limits. Use `--` before literal file names
that look like options.

```sh
exiftool --help
exiftool -j -Title /image.png
exiftool -Title -Keywords -Category -LastModifiedBy /budget.xlsx
exiftool -n -s3 -ImageWidth /image.png
exiftool -csv -Title -Author /first.png /second.png
exiftool -Title=Example /image.png
exiftool -tagsFromFile /source.png -Title -overwrite_original /image.png
exiftool -Title= -overwrite_original /image.png
exiftool -@ /arguments.txt
```

These commands run inside the configured virtual Shell, not a host executable.
The shell input budget applies cumulatively to image files, chunked stdin, and argument files.
`ImageWidth`, `ImageHeight`, `BitDepth`, `ColorType`, `FileType`, `MIMEType` and `ImageSize` describe the PNG header. JPEG supports dimensions, file type, MIME type, bit depth (`BitsPerSample`) and image size, plus EXIF reads and writes for `Artist` (`Author` alias), `Copyright`, `ImageDescription` (`Description` alias), `Make`, `Model`, `Software`, `ModifyDate` (`DateTime` alias), `Orientation` (1–8), `XResolution`, `YResolution` (positive decimal or fraction), `ResolutionUnit` (1–3), JPEG `Comment`, `UserComment`, `DateTimeOriginal`, and `CreateDate`. JPEG also reads JFIF density and resolution units, preferring EXIF values when both are present. JPEG `Orientation` and `ResolutionUnit` use descriptions by default for reads and writes, such as `-Orientation="Rotate 180"` and `-ResolutionUnit=inches`. Use `-n` or `-TAG#` for numeric values. Unrecognized write descriptions warn and are skipped; if no assignments remain, no file is changed. JSON output preserves text metadata as strings, including values such as `1984` or `true`. PNG supports `Artist` text writes. `-all=` strips PNG text (including compressed/qualified text), timestamps, EXIF and ICC profile chunks while retaining rendering chunks, or JPEG APP1–APP15 and comment segments while preserving image data. JPEG scalar writes sort directories by tag ID and compact supported directory/value tails so repeated edits do not accumulate superseded data. Opaque metadata, MakerNotes and thumbnails retain their original offsets; padding or historical data outside the reclaimed tail stays intact. Comment-only writes preserve EXIF segment bytes. Metadata
deletion preserves the header and image data.
The runtime combines TypeScript ESM with shared Rust/WebAssembly codecs and
byte-stream input/output, with no external runtime dependencies, Perl, network access,
ambient files/configuration or downloaded code. The versioned registry qualifies
against ExifTool 13.59 source `2200871d9cef988051d2a99d67df3bda6cbb30a8`,
archive SHA256 `e1e2ad6c6fbf568afee5993ef8b2b91ab013d21698c9304e079e633ad82776f5`;
that source is a development reference, not a shipped interpreter or parity claim.

Packed Node, browser and workerd export-condition checks cover the admitted PNG
path and declarations without installed private workspaces. Browser/workerd
conditions were exercised under Node with global `Buffer` removed. Compressed PDF
metadata reads are also tested in workerd; actual browser engines remain unqualified. The default Node profile requires Node's
normal runtime globals.

Registration is opt-in. Importing this subpath does not add commands to a shell
or to `agentCommands()`. The plugin rejects an existing command of the same name
before changing the registry. Pass `replace: true` to replace that command only;
unrelated registrations remain intact. `replace` is SDK composition policy, not
a virtual command argument.

```ts
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-platform/safe-fs/core";
import { Shell } from "@poe-platform/safe-bash";
import { exiftoolCommands, inspectPng } from "@poe-platform/safe-bash/commands/exiftool";

const fs = createMemoryFuseFileSystem();
// imageBytes is a valid PNG supplied by your application.
await writeFuseFile(fs, "/image.png", imageBytes);
const shell = new Shell({ fs }).use(exiftoolCommands());
try {
  const result = await shell.exec("exiftool -Title=Example /image.png");
  if (result.exitCode) throw new Error(result.stderr);
  // Default writes retain a byte-identical /image.png_original backup.
  const metadata = inspectPng(await readFuseFile(fs, "/image.png"), {
    signal: new AbortController().signal,
  });
  console.log(metadata.tags);
} finally {
  await shell.dispose();
}
```

| Feature | Current behavior |
| --- | --- |
| Office metadata | Read XLSX, DOCX and PPTX core and application properties, including Keywords, Category, LastModifiedBy, Application, AppVersion, Company, TitlesOfParts and HeadingPairs. Missing selected properties are omitted; JSON preserves lists as arrays. |
| PNG text | `tEXt`, uncompressed unqualified `iTXt`; Title, Author, Description, Comment and Copyright writes; non-ASCII writes use UTF-8 `iTXt` |
| PNG timestamp | `tIME`/ModifyDate inspection, assignment and deletion; fixed-width EXIF/ISO syntax, optional fractions and explicit offsets; native storage discards fractions/offsets without timezone conversion |
| Duplicate tags | Last repeated text value wins; `-a` emits source order; extracted tags retain raw keyword, chunk/index/offset, instance, bytes and interpreted text |
| System tags | `FileName` and `Directory` describe the literal virtual operand; `FileSize` reports bytes read (human-readable units, or exact bytes with `-n`/`-FileSize#`); `FileTypeExtension` follows detected PNG/JPEG/PDF content. PDF also reports `FileType` (`PDF`) and `MIMEType` (`application/pdf`) in the `File` group. Stdin omits path tags. |
| Input | Literal VFS paths, `--` option terminator and one `-` stdin byte stream for extraction; stdin editing and repeated stdin operands are explicitly refused |
| Presentation | `-s` (cumulative), `-ss`/`-s2`/`-S`, `-sss`/`-s3`, `-G1`, `-X`, `-T`, literal `-p '$Title'`, `-b`, `-j`, `-csv`, `-f`; text sanitization is separate from stored values |
| JSON | Conservative lexical numbers and booleans; `-api StructFormat=JSONQ` quotes every scalar; `1e999` stays lexical text in the SDK |
| Duplicate JSON | `-j -G4` distinguishes `Copy1:Title` and the primary `:Title`; lowercase `-g4` grouped output is independently unsupported |
| CSV extraction | Buffers all admitted files for union headers, preserves stored controls, quotes fields and supports `-f`; import, binary and ValueConv-qualified headers remain unsupported |
| Editing | `=`, empty deletion, matching text `-=`; scalar `+=` and temporal shifts are refused; standalone `-all=` removes text, timestamps, EXIF and ICC chunks; unknown chunk types are refused |
| Copying | `-tagsFromFile SOURCE` copies selected tags, or all admitted tags when no selectors are given, from one regular VFS PNG; absent tags leave target values intact |
| Publication | Default backup, replacement via `-overwrite_original`, identity-preserving `-overwrite_original_in_place`, exclusive `-o` destination |
| Limits | Configurable cumulative input, decoded, retained, output and algorithm work admission; explicit cancellation and invocation cleanup |
| Argument files | VFS `-@` expansion in argument order; initial BOM, physical lines, pinned whitespace/comment/CSTR rules and bounded nested includes |

Accepted flags are exactly `--`, `-config ''`, `-j`/`-json`, `-csv`, `-G1`, `-G4`, `-X`, `-T`, `-p TEMPLATE`,
`-charset filename=UTF8`, `-api StructFormat=JSONQ`, `-a`, `-b`, `-f`, `-s`/`-s1`, `-ss`/`-S`/`-s2`, `-sss`/`-s3`, `-n`,
`-overwrite_original`, `-overwrite_original_in_place`, `-o PATH`, `-tagsFromFile SOURCE` and `-@ PATH`.
Selectors are `-Title`, `-Author`, `-Description`, `-Comment`, `-Copyright`,
`-ModifyDate`, `-FileName`, `-Directory`, `-FileSize`, `-FileTypeExtension` and the missing-value probe `-MissingTag`; a trailing `#` requests
ValueConv without PrintConv. Assignment forms are `-TAG=VALUE`, `-TAG=` and
`-TAG-=VALUE`, plus standalone `-all=`. Scalar `+=` is recognized but refused.
Most flags and tag names are case-insensitive; `-S` and `-G4` are case-sensitive.
No directory scanning, `-g4`, import or execute/stay_open protocol is admitted.

Copying uses the same resource limits and publication policies as assignments.
Multiple copy sources, source stdin/path templates, and combining copying with
explicit assignments are refused.

Flags have combination limits: `-o` requires one file and assignments or copying; `-G4`
requires JSON extraction; `-G1` requires text extraction. XML, tabular and template
output require extraction and cannot be combined with other output formats. Templates
accept literal text and admitted `$Tag` substitutions only; template files, braced
expressions and code evaluation are refused. XML identifies the registry reference
version 13.59; this is not a claim of complete native parity. JSON with binary output is refused. CSV cannot be
combined with JSON, binary output, assignments or trailing-`#` selectors.
`-api StructFormat=JSONQ` controls JSON serialization; it does not change stored
metadata or make CSV an import format.

Resource quotas are unlimited by default. Set independent byte/work limits with
`exiftoolCommands({ limits })` or `createExiftoolCommand({ limits })`.
`maxArguments`, `maxFiles` and `maxArgfileDepth` explicitly limit expanded
arguments, file operands and argument-file nesting. Explicit limits must be nonnegative safe integers; setting
one quota leaves all others unlimited. Argument-file cycles remain rejected.

XML emits RDF descriptions with tag-group namespaces and escaped values; `-T` emits
one tab-separated row per file with `-` for missing selected tags.
Text output uses aligned tag names by default, compact `Tag: value` with `-S`,
or LF-terminated values with `-s3`. Binary output has no final terminator.
PDF reads preserve XMP tag names and groups: `dc:creator` is `Creator` in
`XMP-dc`, and `xmp:CreatorTool` is `CreatorTool` in `XMP-xmp`. Genuine Info
`Author` and `Creator` remain PDF tags. XMP reads follow the current Catalog’s
Metadata reference, ignoring obsolete incremental revisions and unrelated streams.
Unrelated edits retain XMP in its original stream.

JSON returns an array of file objects with `SourceFile`; CSV emits the union
header and file rows. Writes report updated/created/unchanged counts and errors
on byte streams. Exit status is 0 for success and 1 for an error; native status 2
for all-files-fail conditional execution is not implemented. Resource exhaustion
and cancellation may reject the direct
SDK invocation rather than return a status, as qualified below.

Replacement publication requires VFS atomic owned staging; in-place publication
requires VFS atomic conditional mutation. Existing backups stay intact. Replacement
of multiply linked files is explicitly unsupported; in-place writes preserve
the inode and update aliases on a qualified VFS. Symlink inputs are refused.

This is an initial implementation, not complete ExifTool compatibility. Compressed
PNG metadata, qualified/XMP namespaces, TIFF, Office
editing, broader timestamp syntax/conversions, import, extended tag catalogs and execute
protocols remain open. Known unsupported readers and writers fail explicitly.
PDF metadata removal is reversible and does not erase historical revisions or
guarantee redaction. Accepted metadata edits preserve active application trailer entries
and document IDs through incremental revisions.
PDF Title/Author/Producer edits (including deletion) are refused when metadata streams or
compressed objects are present: the current writer cannot safely synchronize
active XMP with Info. This conservative check also refuses historical metadata
streams. Such failures publish no output or backup; PDFs without these structures
retain Title/Author/Producer edit support. The synchronous callback API returns `undefined`
without calling its writer for unsupported edits.
PDF XMP CreateDate and ModifyDate use ExifTool date rendering, including with
`-n`, preserving timezone offsets and fractional seconds. PDF Info dates take precedence.
Encrypted PDF writes are refused; reads omit protected document tags while retaining
readable XMP dates, so ciphertext is never returned as tag text.
Native code evaluation, user config modules, host utilities and ambient polling
are unavailable. Only UTF-8 argv is currently admitted. `-charset filename=UTF8` explicitly
selects that existing filename encoding; other charsets are refused. The typed
SDK exposes this as `filenameCharset: "UTF8"`. `-config ''` is accepted.

Argument files must be regular UTF-8 VFS files, resolved against the invocation's
working directory. They never search an executable directory or apply shell
quoting. Cycles, more than 15 nested includes, more than 4096 expanded arguments,
`-@ -` stdin, symlink inputs and configuration/common arguments in files are
refused. File bytes, decoding, retained arguments and parsing work share the
invocation budget. Execute/stay_open and ambient polling remain unsupported.

Timestamp assignment currently accepts years 0001–9999, months 01–12, days
01–31, hours 00–23 and minutes/seconds 00–59. Relative dates, time shifts,
leap seconds and host/VFS file-time changes remain unsupported. Unsupported date
syntax fails explicitly; the full native warning/no-op policy remains open.
`-b` emits converted values without a terminator; SDK `raw` retains stored bytes.

`createExiftoolCommand({ limits })` exposes the same handler used by the Shell
plugin for direct SDK invocation. `inspectPng`, `editPng`, `inspectJpeg` and `editJpeg` operate on owned
byte results with mandatory signals. Limits conservatively charge transient
allocations and cumulative bytes, so an operation may be refused before its
exact final extent is known. Output limits include backups and diagnostics.
Text and binary output may already have reached a consumer when a later file,
quota or cancellation fails. JSON and CSV are buffered before emission, but sink
failure can still leave partial bytes. Conditional publication is atomic per file;
an invocation is not a transaction across files, backups and diagnostic output.
Completed writes and backups are not rolled back by later failures.

Use `createExiftoolArguments` for typed CLI-equivalent options. It returns the
canonical argument carrier; pass both fields together to the handler:

```ts
import { createExiftoolArguments, createExiftoolCommand } from "@poe-platform/safe-bash/commands/exiftool";

// context supplies the VFS, cwd, signal, byte streams and invocation cleanup.
const argv = createExiftoolArguments({
  files: ["/image.png"], tags: ["Title"], format: "json", quoteScalars: true,
}, { signal: context.signal });
const result = await createExiftoolCommand().execute({
  ...context, command: "exiftool", args: argv.args, argumentValues: argv,
});
```

Typed options cover the admitted output styles, duplicate/missing-tag policies,
ValueConv selectors, ordered assignments, overwrite policy, output destination and `tagsFromFile` source.
File operands remain literal even when they start with `-`; `-` selects stdin.
Argument construction has its own explicit cancellation and resource bounds,
independent of command execution limits. Unsupported combinations use the CLI
parser's admission rules. Argument-file expansion remains available through raw
CLI argv. Resource exhaustion throws from the direct handler; Shell currently
maps it to an internal-error diagnostic, so failure diagnostic parity is pending.

The workspace entrypoint exports `exiftoolCommands()` for plugin registration,
`createExiftoolCommands()` for the command collection, and
`createExiftoolCommand()` for a single command. Each accepts an optional
`ExiftoolCommandsOptions` object; existing factory names remain available.
