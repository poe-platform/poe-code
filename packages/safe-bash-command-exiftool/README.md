# exiftool

Build a useful catalog from image and document metadata before deciding which files to process. `exiftool` reports supported tags as JSON or CSV and can edit selected tags, so a pipeline can inspect dimensions, organize assets, and apply supported metadata corrections in place.

The read and write capabilities depend on the file format; a tag being visible does not automatically make it editable. Office metadata decodes OOXML text escapes such as `_x0041_` to `A`, including list items; escaped underscores remain literal.

```mermaid
flowchart LR
    Input["Images or documents needing identification"] --> Action["Read tags and apply supported edits"]
    Action --> Result["A metadata catalog or corrected files"]
```

| Task                | Use                                      |
| ------------------- | ---------------------------------------- |
| List supported formats | `exiftool -listf -l` |
| Sort selected tags | `exiftool -s -sort -Title -Author /image.png` |
| Read one list item | `exiftool -listItem -1 -s3 -TitlesOfParts /report.docx` |
| Choose a CSV separator | `exiftool -csv -csvDelim ";" -Title /image.png` |
| Read descriptions and raw values | `exiftool -j -l -Orientation /image.jpg` |
| Read JSON metadata  | `exiftool -j /image.png`                 |
| Read tab-separated labels and values | `exiftool -t -s -Title /image.png` |
| Read a single value | `exiftool -n -s3 -ImageWidth /image.png` |
| Set a title         | `exiftool -Title=Example /image.png`     |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { exiftoolCommands } from "@poe-platform/safe-bash/commands/exiftool";

shell.use(exiftoolCommands());
const result = await shell.exec("exiftool -j /image.png");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Select tags by name, group, or wildcard: `-EXIF:Artist`, `-XMP:all`, and `-GPS*`. `-x XMP:Title` excludes a matching group/tag; `-j -G1` qualifies JSON keys such as `IFD0:Artist`. GPS extraction remains available through `-GPSLatitude` and related tags.

Use `-d "%Y-%m-%d %H:%M:%S"` to format stored dates, including numeric timezone offsets with `%z`; `-n` and per-tag `#` keep raw values. `-sep "/"` joins list members, including JSON output, without splitting commas inside members. The SDK exposes `dateFormat` and `separator`. Supported `-api NAME=VALUE` settings are `DateFormat`, `ListJoin`, `PrintConv`, `Duplicates`, `Composite`, and `StructFormat=JSON|JSONQ`; SDK callers use `api`. `ListJoin` changes text presentation while JSON retains arrays. Unsupported date conversions and API settings fail explicitly; expressions are never evaluated.

Import metadata with `-json=tags.json` or `-csv=tags.csv`. Each record needs `SourceFile`, resolved in the virtual filesystem; CSV supports quoted fields, multiline values, and `-csvDelim`. Select imported fields with `-Title` or other selectors. Empty/null values are skipped, read-only fields are ignored, and malformed records fail before editing the current target. Repeated `-tagsFromFile` sources retain their own following selectors and run in order with explicit assignments. Source paths accept filename formats such as `%d%f.xmp` and `@` for the target itself. Use `-Title<Artist` or `-Title<${Artist}: $Model` to copy or combine admitted tags. Normal backup and overwrite rules apply. Imports require an explicit VFS file; templates support literal substitutions only. The SDK provides `importFile: { format: "json", file: "tags.json" }`, `tagsFromFile: [{ file: "source.png", tags: ["Title"] }]`, and `tagCopies: { Title: "${Artist}: $Model" }`.

Use `-ext png` (or `-extension png`) to process only explicit files with that extension, and `--ext jpg` to skip an extension. Matching ignores case and one leading dot. Repeat filters for multiple extensions; `*` matches all files and `.` selects files without an extension. An exact extension takes priority over `*`; the last filter for the same extension wins. Skipped files are never opened or written. The SDK exposes `extensions` and `excludedExtensions` arrays.

`-echo TEXT` (or `-echo1`) prints literal text plus a newline to stdout before file processing; `-echo2` uses stderr. `-echo3`/`-echo4` print afterward to stdout/stderr, replacing only the exact `${status}` token with the exit code. Messages retain their order within each phase and remain literal UTF-8 regardless of metadata escaping, charset or quiet options. The SDK accepts `echo: [{ number: 1, text: "before" }, { number: 4, text: "status=${status}" }]`. Messages share the invocation’s output/work/memory limits and await their sinks.

`-fast2` (SDK: `fast: 2`) reads PNG metadata only before the first `IDAT` chunk. Later metadata and image payload validation are skipped; ordinary extraction reads the full file. Acquisition limits still apply to the entire input. This profile supports fast extraction only for PNG and ignores the option when writing.

`-listf` lists this package’s supported extensions without opening input files. Add `-l` or `-long` for descriptions. The SDK exposes the same operation with `{ files: [], listFormats: true, long: true }`. The list includes only admitted metadata readers; it does not imply full upstream format or tag support.

Use `-q` (or `-quiet`; SDK: `quiet: 1`) to suppress informational summaries while retaining metadata output and errors. Repeat `-q` (SDK: `quiet: 2`) to suppress warnings too. Edits, backups and exit status keep their ordinary behavior.

`-L` (or `-latin`, `-charset latin`; SDK: `latin: true`) emits Windows Latin1 (cp1252) text bytes, including the Euro sign. Default output and `-charset UTF8` use UTF-8; JSON and XML always remain UTF-8. Arguments retain the existing UTF-8 input requirement.

`-e` (or `--composite`; SDK: `composite: false`) skips generated tags such as `ImageSize`, preserving stored `ImageWidth` and `ImageHeight`. Explicitly requesting `ImageSize` produces no value; add `-f` for the missing marker.

`-fileOrder FileName` (SDK: `fileOrder: "FileName"`) processes explicit files in filename order, including embedded numbers such as `image2.png` before `image10.png`. Use `-fileOrder -FileName` to reverse the order. Equal keys keep caller order; without this flag all files keep caller order. This profile admits only `FileName` (optionally suffixed with `#`) and rejects stdin sorting. Ordering uses paths without an extra metadata read.

`-sort` (SDK: `sort: true`) sorts descriptions, or tag names with `-s`, JSON and XML output. Equal keys retain duplicate extraction order. With `-G1` and no selectors, groups retain file order and tags sort within each group; explicit selectors sort across groups. `--sort` (`sort: false`) preserves request/extraction order and disables automatic grouping.

CSV defaults to commas. `-csvDelim STR` (SDK: `csvDelimiter`) selects another separator and accepts `\t`, `\n`, `\r` and `\\` escapes. Values containing the separator, quotes or line breaks are quoted; double quotes are forbidden in the separator.

Extraction accepts the long aliases `-binary`, `-forcePrint`, `-duplicates`, `-short`, `-veryShort`, `-table`, `-xmlFormat`, and `--printConv` for `-b`, `-f`, `-a`, `-s`, `-S`, `-T`, `-X`, and `-n`. Long names are case-insensitive; repeated `-short` behaves like repeated `-s`. `-printFormat` and `-out` accept the same value as `-p` and `-o`.

WebP reads embedded EXIF, XMP and ICC chunks, including `-b -XMP` and `-b -ICC_Profile` extraction. Office ZIP documents expose custom properties alongside core and application metadata; select a custom property with `-XML:ProjectCode` (SDK: `tags: ["XML:ProjectCode"]`). ZIP metadata supports stored and deflated members and skips unrelated document content.

WebP extended headers expose `WebP_Flags` (Animation, XMP, EXIF, Alpha, and ICC Profile) alongside image dimensions. Use `-n` or `-WebP_Flags#` for the unsigned bitmask; zero flags display as `(none)`.

BMP Windows V3 headers expose `ImageWidth` and absolute `ImageHeight`, including top-down images, without decoding pixel rows; BMP editing is not supported.

Binary Netpbm PBM (P4), PGM (P5), and PPM (P6) expose `ImageWidth` and `ImageHeight` from headers, including comments, without decoding pixels. Headers are limited to 64 KiB; Netpbm editing is not supported.

JPEG 2000 (`.jp2` and `.jpeg2000`) exposes `ImageWidth` and `ImageHeight` from the JP2 image header without decoding the codestream; JPEG 2000 editing is not supported.

Supported profiles include PNG/JPEG image metadata, selected TIFF EXIF tags, standalone UTF-8 XMP sidecars, and admitted document/container tags. TIFF edits preserve image data and offsets; XMP edits preserve unrelated RDF properties. JPEG and TIFF `ImageDescription` edits target EXIF; `Description` is a separate XMP field and its edits are rejected for these formats without changing the file. GIF87a and GIF89a expose logical-screen `ImageWidth` and `ImageHeight`, including animated GIFs, without decoding frames; GIF editing is not supported. PCX exposes header `ImageWidth` and `ImageHeight` using inclusive image bounds, without decoding raster data; PCX editing is not supported. Other formats, including HEIF and audio/video containers, fail explicitly instead of returning a filesystem-only catalog. Camera-specific RAW metadata is not supported; TIFF-based files expose only the selected TIFF tags. PNG reads background samples (`-BackgroundColor`) from `bKGD` as a palette index or space-separated unsigned samples, header `Compression`, `Filter` and `Interlace` methods (add `-n` for their numeric codes), significant channel depths (`-SignificantBits`) from `sBIT` as space-separated unsigned bytes in channel order (including three palette component depths for indexed images), sRGB rendering intent (`-SRGBRendering`, or `-n -SRGBRendering` for its numeric value), decoding gamma (`-Gamma`) from `gAMA` without decoding pixels, chromaticity coordinates (`WhitePointX`, `WhitePointY`, `RedX`, `RedY`, `GreenX`, `GreenY`, `BlueX`, and `BlueY`) from `cHRM`, physical pixel density (`PixelsPerUnitX`, `PixelsPerUnitY`, and `PixelUnits`), subject pixel dimensions from `sCAL` (`SubjectUnits`, `SubjectPixelWidth`, and `SubjectPixelHeight`; units display as meters or radians, with `-n` returning 1 or 2), image placement (`ImageOffset` from `oFFs`, with pixels or microns retained under `-n`), plain, compressed and language-qualified text, embedded EXIF/XMP, and ICC profile names, descriptions, copyright and device descriptions. Use `-b -ICC_Profile` to extract the decoded profile. Trailing bytes and unrelated metadata survive selected text edits. Readable tags are not necessarily writable in every format. Default text uses descriptive labels such as `Image Width`; `-s` keeps tag identifiers and `-s3` prints values only. `-n` requests numeric tag values; append `#` to one tag name for per-tag numeric reads or writes. The typed SDK accepts the same qualifier in assignment names, so `{ name: "Orientation#", operation: "set", value: "6" }` can be combined with label writes such as `ResolutionUnit=inches`. `-j` and `-csv` produce structured reports. Add `-l` or `-long` to JSON extraction (SDK: `long: true`) for each tag’s `desc` and `val`, plus `num` when its unconverted value differs. `-n` or a tag’s `#` qualifier suppresses print conversion, so no redundant `num` is included. Long tag output requires JSON extraction. `-h` (or `-htmlFormat`) produces an HTML table with escaped values; the typed SDK exposes this as `format: "html"`. `-D`/`-decimal` and `-H`/`-hex` show readable EXIF tag IDs in decimal or hexadecimal, including `id` and `val` fields in JSON. The typed SDK exposes the same selection as `tagIds: "decimal"` or `tagIds: "hex"`. `-args` (or `-argFormat`) emits argument-file lines such as `-Title=Hello`; combine it with `-G1` to include group names. The typed SDK exposes this as `format: "args"`. `-x Title` (or `-exclude Title`) omits an exact tag name from extraction or tag copying; tag names are case-insensitive. The typed SDK exposes the same behavior as `excludedTags: ["Title"]`. Uppercase `-X` selects XML output. `-E`/`-escapeHTML`, `-ex`/`-escapeXML`, and `-ec`/`-escapeC` escape tag values for HTML, XML, or C; writes decode the corresponding escapes. HTML also escapes non-ASCII characters. CSV ignores these flags. The typed SDK accepts `escape: "html"`, `"xml"`, or `"c"`. Use `--` before filenames beginning with a dash. `-tagsFromFile` copies selected tags and `-overwrite_original` controls backup behavior.
`-t` (or `-tab`; SDK: `format: "tab"`) separates descriptions and values with a tab. Add `-s` for tag names, or `-S` for one line of tab-separated values. Missing tags are omitted unless `-f` is given; `-T` continues to include missing-value placeholders. Controls become dots by default; `-ec` preserves them as C escapes.


JPEG reads include the Adobe APP14 DCT encoder version (`-DCTEncodeVersion`, an unsigned number unchanged by `-n`), chroma subsampling (`-YCbCrSubSampling`, such as `YCbCr4:2:0 (2 2)`; `-n` returns `2 2`; grayscale has no value), the frame component count (`-ColorComponents`, identical with `-n`), the frame encoding process (`-EncodingProcess`, such as `Baseline DCT, Huffman coding` or `Progressive DCT, Huffman coding`; `-n` returns the SOF marker code, such as `0` or `2`), the JFIF header version (`-JFIFVersion`, displayed as `1.01` or as `1 1` with `-n`), standard EXIF and GPS directories, interoperability fields, Canon camera settings and common Canon/Nikon/FujiFilm MakerNote tags, IPTC IIM datasets, XMP RDF properties, ICC headers and descriptions, and EXIF thumbnails. `-b -ThumbnailImage` and `-b -ICC_Profile` extract the original embedded bytes. Unknown proprietary MakerNote data remains available as binary `MakerNote`; vendor-specific encrypted and nested camera records are not decoded. Reading these fields does not make them writable. JPEG and TIFF write ExposureTime, FNumber, ISO, FocalLength and LensModel alongside the selected descriptive EXIF tags. Use `-ISO+=100` to shift a stored number, or `-Artist-=Alice` to delete only a matching value. PNG text supports numeric shifts too. PNG and EXIF dates accept hour/minute/second shifts such as `-ModifyDate+=1:30`, optionally preceded by a year/month/day duration (`-ModifyDate-="0:0:1 0:0:0"`). JPEG `-all=` removes metadata while preserving Adobe APP14 color transforms and the original image bytes.

PDF Title, Author and Producer edits synchronize existing XMP with Info, including compressed object files. Empty-user-password encrypted PDFs retain their encryption when edited; password-locked PDFs are refused. PDF `-all=` removes active Info and catalog XMP metadata. It does not redact historical metadata or other retained objects. PDF Keywords edits preserve list order: repeated `-Keywords=value` assignments collect values, `-Keywords+=value` appends, and `-Keywords-=value` removes matching stored members. Combining additions or removals with assignments keeps the remaining stored members before the new values. Scalar tags such as Title still use the last assignment.

Write edited stdin with `exiftool -Title=Example -` (binary stdout), or select a virtual destination with `-o edited.png`. `-o -` also sends an edited file to stdout. Use `-o copies/` for multiple files, or `-o "%d%f-edited%-c.%e"` to format names and number collisions. Directories are created as needed; existing destination files are never overwritten. Filename formats support `%d`, `%D`, `%f`, `%e`, `%c`, `%%`, substring widths, directory levels, and letter-case modifiers. Use `-P` (or `-preserve`; SDK: `preserve: true`) to keep the original filesystem modification time when editing or writing to `-o`. Lowercase `-p` still selects a print template. Replacement writes detach hardlinks; `-overwrite_original_in_place` updates the shared inode.

Writes publish conditionally per file, not as a transaction across an entire invocation. Earlier writes and backups remain after later failure. Input budgets include files, stdin, and argument files. When a command context supplies `memoryBudget`, retained working-storage estimates reserve from that shared owner before allocation. Reservations cover overlapping input copies, parsed metadata, edited images, and output staging, and remain held until pending I/O and cleanup finish, including failure and cancellation. The allowance is conservative and cumulative for the invocation. Caller-owned argv, incoming stream chunks, filesystem contents, and bytes retained by output sinks stay with their owners; ExifTool reserves its own copies. A refused reservation propagates its original reason before the corresponding allocation or publication. Source, output, and work limits are configurable; unsupported edits fail explicitly. PDF writes admit metadata, serializer storage, and the final revision against the cumulative retained-memory budget before allocation. Output limits count each emitted PDF revision and backup once, across all files in the invocation. Document ZIP inspection skips unused member bodies. OpenDocument text (ODT), spreadsheet (ODS), and presentation (ODP) containers use their stored MIME type for identification even when renamed; this does not extract spreadsheet cells or presentation content. Required metadata and MIME entries share cumulative decoded, retained-memory, and work budgets, including decoder storage and output buffers; ZIP size declarations do not bypass these limits.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
