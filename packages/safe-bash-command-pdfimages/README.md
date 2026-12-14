# `@poe-platform/safe-bash/commands/pdfimages`

Zero-dependency Poppler `pdfimages` image extractor and inspector for `@poe-platform/safe-bash` powered by `@poe-code/pdf-ast`. List and extract embedded XObject, nested Form XObject, and inline PDF images to `.png`, `.tif`, `.jpg`, `.ppm`, or `.pbm`. Stencil bitmaps preserve stored-bit polarity (1 = black), regardless of `/Decode`. Soft masks and explicit stencil masks appear as separate numbered `smask` and `mask` images. Explicit masks export as 1-bit grayscale PNG or PBM files. The primary image retains its original colors without applying soft, stencil, or color-key masks.

## Features

| Option | Description |
| --- | --- |
| `-list` | Print Poppler metadata table with page, dimensions, color space, PPI, object ID, and size |
| `-min-width <pixels>` / `-min-height <pixels>` | Skip smaller images when listing or extracting |
| `-png` / `-tiff` | Extract PNG/TIFF at original dimensions, preserving grayscale and 1-bit black-and-white images; fractional `/Decode` shades use 8-bit grayscale, and TIFF also preserves CMYK ink channels |
| `-j` / `-all` | Extract DCTDecode streams directly as `.jpg`; `-all` selects TIFF for CMYK and PNG for other decoded images |
| `-p` | Include 3-digit zero-padded page numbers in output filenames (`root-001-000.png`) |
| `-f <page>` / `-l <page>` | Filter extraction or listing to a specific page range |
| `-upw <pw>` / `-opw <pw>` | Decrypt password-protected PDFs before listing or extracting images |

## Quick Start

```ts
import { createShell } from "@poe-platform/safe-bash";
import { pdfimagesPlugin } from "@poe-platform/safe-bash/commands/pdfimages";

const shell = createShell({
  plugins: [pdfimagesPlugin()]
});

await shell.exec("pdfimages -list paper.pdf");
await shell.exec("pdfimages -png paper.pdf fig");
```

The workspace entrypoint exports `pdfimagesCommands()` for plugin registration,
`createPdfimagesCommands()` for the command collection, and
`createPdfimagesCommand()` for a single command. Each accepts an optional
`PdfimagesCommandsOptions` object; existing factory names remain available.

Configure `limits: { maxInputBytes: 16 * 1024 * 1024 }` to bound command input. `PdfimagesLimits` is exported for typed configuration; omitted limits default to `Infinity`. Long-running command loops and PDF page traversal and image decoding yield to timers and cancellation, including Workers with frozen clocks.

`executePdfimages(context, options)` exposes the same retained handler used by
the command. Input uses retained range reads; stdin, decoded samples and output
use the caller's filesystem. Images are decoded one at a time and PNG/TIFF/PNM
encoders consume rows. Native JPEG, JPX, JBIG2 and CCITT payloads stream with
sidecars. The command shares `context.memoryBudget` across retained source and
index storage, decoder allocations, encoder scratch and staged outputs, for both
file and stdin inputs. Reservations precede allocation and are released as each
image and invocation closes, including cancellation and failure. Decoder cache
and codec allowances are conservative working-memory admissions, not a process
RSS limit; omitting the budget preserves unlimited admission.
Opaque sample, JPEG, JBIG2 and CCITT images stream into PNG compression
without staging a full RGBA plane; JPX retains automatic alpha detection.
JPX listing and native `.jp2` export validate image headers without
decoding pixels, including when color and depth exist only in the JPX header.
All results finish staging before publication; each destination is
published atomically. The filesystem must support retained reads and atomic
staging, with an existing `TMPDIR` (default `/tmp`). Use an external backend for
large jobs; a memory filesystem still stores its files in RAM. Intrinsic native
decoder state remains resident. The Map-based `runPdfimagesCli` and sync helper
remain optional buffering conveniences.

Output parent directories must already exist. Only input file operands count as file reads; existing output files and filenames matching option values are not preloaded.

Unknown options, missing option values, invalid numeric values, and extra operands return exit code `99`. Extraction requires an image root; `-list` accepts only the PDF filename. Use `-` as the PDF filename to read stdin. Empty PDF input returns exit code `1`. PDFs without usable pages return exit code `99`; valid pages without images succeed.

Malformed page content makes commands return status 1 with a PDF diagnostic naming the command and input, before publishing staged output files. Cancellation and resource-limit failures remain separate errors. The buffered APIs (`runPdfimagesCli` and `runPdfimagesCliSync`) can throw `PdfError` while extracting page content; async calls reject with the same typed error as synchronous calls. Callers should handle `E_PARSE` and `E_CAPABILITY` without swallowing cancellation, resource limits or unrelated exceptions.
