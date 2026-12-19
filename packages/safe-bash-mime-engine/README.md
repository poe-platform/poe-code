# Identify media from bytes

Choose how to handle an uploaded or generated file even when its name is missing or misleading. This engine checks byte signatures for common media, archive, document, and text formats, then falls back to filename extensions where needed.

Use the result to route content to a previewer, extractor, or converter. Type recognition helps choose a handler; it does not replace that handler's validation of the file.

```mermaid
flowchart LR
    A["Filename and leading bytes"]
    B["Signature detection and fallback"]
    C["MIME type and acceptance decision"]
    A --> B --> C
```

| API                                | Purpose                                         |
| ---------------------------------- | ----------------------------------------------- |
| `sniffMimeType(path, bytes)`       | Identify a content type                         |
| `acceptsMimeType(types, mimeType)` | Match exact types or families such as `image/*` |

## Use it

Within a workspace that provides the engine:

```ts
import { sniffMimeType, acceptsMimeType } from "safe-bash-mime-engine";

const type = sniffMimeType("report.pdf", new TextEncoder().encode("%PDF-1.7"));
console.log(type); // application/pdf
console.log(acceptsMimeType(["application/pdf"], type)); // true
```

## Behavior and limits

Sniffing classifies supplied bytes; it does not validate a whole file or establish that the content is safe to render. Provide enough header bytes for the relevant format. Binary Netpbm bitmap, greymap and pixmap recognition uses the P4/P5/P6 prefix followed by whitespace, without decoding pixels. PAM recognition checks a P7 newline prefix and searches the next 256 bytes for WIDTH and optional HEIGHT, reporting image/x-portable-arbitrarymap and the available dimensions. PCX recognition checks the first four bytes for a supported version, compression flag and nonzero bit depth; descriptions use only available header fields through byte 68, without decoding pixels. OpenEXR recognition uses its four-byte magic number and reports `image/x-exr` without decoding pixels or relying on a filename extension. DDS recognition requires the eight-byte `DDS ` and little-endian 124 prefix, reports `Microsoft DirectDraw Surface (DDS)`, and retains `application/octet-stream` without decoding pixels. JPEG 2000 recognition distinguishes JP2 containers (`image/jp2`, signature and `jp2 ` major brand) from raw codestreams (`image/x-jp2-codestream`, SOC/SIZ markers), without decoding images. JSON recognition requires a complete document in the supplied bytes, including scalar values such as strings, numbers, booleans, and null; text is not truncated to a header prefix. Callers retain control of sample size, and `classify(bytes, false)` never treats an incomplete sample as JSON. Office ZIP recognition follows entry headers, including ZIP64 sizes and signed or unsigned data descriptors, within the supplied sample without inflating contents. It identifies Office documents by their main part (`xl/workbook.xml`, `word/document.xml`, or `ppt/presentation.xml`); unrelated files under those directories remain generic ZIPs. Entries beyond the sample remain unidentified. Unknown content can resolve to `application/octet-stream`. Farbfeld descriptions use the eight-byte signature and available big-endian dimensions within the first 16 bytes; its MIME remains `application/octet-stream`, matching file 5.45. Human descriptions include GIF versions and logical screen dimensions, PNG dimensions, bit depth, color and interlace, ELF byte order, architecture and available linking metadata, and text line terminators. ELF tables outside the supplied sample are not followed. `classify(bytes, complete, { exclude, keepGoing, parameters })` can skip named checks, collect supported matches separated by `\n- `, and cap byte, encoding, source-search and ELF table inspection. `exclude` is a set of file(1) check names; parameters for external magic recursion and ELF notes have no work to limit in this engine. Text recognition includes UTF-8, BOM-marked UTF-16/UTF-32 in either byte order, Latin-1, and IBM-037 EBCDIC with distinguishing control bytes. It recognizes C-family source signatures and shell, Python, Perl, Ruby, Node.js, PHP, Lua, awk, and Tcl shebangs within the supplied sample. Language recognition is heuristic; incomplete signatures and unknown languages remain plain text.

QuickTime recognition uses the `qt  ` major brand in the first 12 bytes of an `ftyp` box and reports `video/quicktime`, without decoding media or relying on a filename. HEIF recognition uses the `ftyp` major brand in the first 16 bytes. Image and sequence brands retain their distinct `image/heif`, `image/heif-sequence`, `image/heic`, and `image/heic-sequence` MIME types, without decoding pixels or inspecting compatible brands.

See [file](../safe-bash-command-file/README.md) for command-line inspection.
