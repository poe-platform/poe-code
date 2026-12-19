# ocrmypdf

Make the words in a PNG/JPEG scan or scanned PDF available to search and text-processing tools. `ocrmypdf` adds an OCR text layer, allowing a document workflow to work with pages that previously contained only pictures of text.

Keep existing text when appropriate, or write a text sidecar to feed a search index or agent alongside the searchable PDF.

```mermaid
flowchart LR
    Input["A PDF whose pages are scanned images"] --> Action["Recognize text and add a searchable layer"]
    Action --> Result["A searchable document and optional text input"]
```

| Task                    | Use                                                      |
| ----------------------- | -------------------------------------------------------- |
| Create a searchable PDF | `ocrmypdf /scan.pdf /searchable.pdf`                     |
| Convert an image scan   | `ocrmypdf --image-dpi 300 /scan.png /searchable.pdf`     |
| Write extracted text    | `ocrmypdf /scan.pdf /searchable.pdf --sidecar /text.txt` |
| Preserve existing text  | `ocrmypdf --skip-text /scan.pdf /searchable.pdf`         |
| Replace old OCR | `ocrmypdf --redo-ocr /scan.pdf /searchable.pdf` |
| Orient scanned pages | `ocrmypdf --rotate-pages --skip-text /scan.pdf /searchable.pdf` |
| Process selected pages | `ocrmypdf --pages 1,3-5 /scan.pdf /searchable.pdf` |
| Clean scan noise for OCR | `ocrmypdf --clean /scan.pdf /searchable.pdf` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { ocrmypdfCommands } from "@poe-platform/safe-bash/commands/ocrmypdf";

shell.use(ocrmypdfCommands());
const result = await shell.exec("ocrmypdf /scan.pdf /searchable.pdf");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

`--version` reports `16.10.4+poe`: the OCRmyPDF compatibility baseline and
this implementation's suffix. It does not report the Tesseract engine version
or imply support for upstream Python plugins.

Failures write a diagnostic to stderr and return OCRmyPDF statuses: 1 for
incompatible options, 2 for command syntax or invalid/missing input, 3 for
missing language models, 5 for filesystem access failures, 6 for existing OCR,
7 for recognition failure, 8 for encrypted PDFs, 9 for invalid OCR configuration,
and 10 for PDF/A conversion failure. Unexpected errors and sandbox resource
limits return 15. The standalone Node CLI returns 130 on interruption; Safe Bash
preserves the caller's cancellation reason.

The packaged native OCR engine and English model target glibc Linux x64 and require Node.js. Supply `models: { kor: modelBytes }` for an additional language and select it with `-l kor`.

`--image-dpi` sets an input image’s resolution and PDF page size. PNG/JPEG images
can also use embedded density; images without usable density need this option.
Remove alpha channels before conversion.

`--redo-ocr` replaces invisible OCR while retaining visible text and images.
`--pages` selects one-based pages or ranges and retains the remaining pages.
`--rotate-pages` uses the bundled orientation model; lower
`--rotate-pages-threshold` from its default 15 for sparse pages when necessary.
Rotation retains the original PDF content and aligns the new text layer.
`--clean` removes isolated dark speckles before recognition without changing
the visible scan. `--clean-final` also cleans the output image, while
`--remove-background` normalizes paper color and uneven lighting.

`--skip-text` retains pages with existing text; `--force-ocr` rasterizes and replaces their OCR. `--deskew`, `--oversample`, and `--optimize 0` control processing. Limits cover bytes, pixels, pages, and time. See [the OCR engine](../tesseract-rust/README.md) for platform and option support.

Optimization levels 2/3 support `--jpeg-quality` and `--png-quality` (0–100);
level 1 stays lossless. Grayscale, RGB, indexed, Flate, and masked images are
optimized with their transparency retained. The optional JBIG2 encoder is
unavailable; `--jbig2-lossy` fails explicitly when optimization is enabled.

Output defaults to PDF/A-2b. Select `--output-type pdfa-1`, `pdfa-2`, or `pdfa-3`
for archival conformance level B; `pdfa` and `auto` select PDF/A-2b.
`--output-type pdf` preserves ordinary PDF output. Incompatible retained source
features fail with status 10 before publishing the PDF or sidecar; use
`--force-ocr` to replace page content with its rendered image and new OCR.

Combine languages with `-l eng+deu` or repeated `-l eng -l deu`. Supply each
additional model in `models` or read all models from the virtual `--tessdata-dir`.
Use `--tesseract-pagesegmode 6` for a single text block, and `--tesseract-oem 3`
for automatic engine selection (legacy modes need compatible models).
Repeat `--tesseract-config /config` to read virtual files containing character
whitelist/blacklist or interword-spacing settings; configuration is limited to
64 KiB in total. Host-file/debug parameters remain unsupported.

Models that request another script load that referenced model from `models`
or the same virtual `--tessdata-dir` directory. Without an explicit directory,
missing `eng` and `osd` models use the bundled data. An explicit directory must
contain every referenced model. For Azerbaijani or Uzbek, provide both Latin and
Cyrillic models. All model bytes, including bundled models, share `maxModelBytes`;
other missing models or invalid supplied models fail the command.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.

The command also cooperates with `CommandContext.memoryBudget.reserve(bytes)`.
The shell and direct command SDK use the same caller-owned budget; there is no
separate OCR memory cap. Reservations cover streamed file read buffers, retained
stdin backing buffers, PDF/model collection (including overlapping growth),
injected model backing storage, the native input/model copies and PDF input
staging, and output/sidecar buffers. Supplied model storage and stdin chunks are
charged while the command uses them; their original allocation belongs to the
caller or producer.

Before native OCR starts, the command reserves **four times `maxOutputBytes`**
(default output limit: 16 MiB) for bounded PDF serialization, the native-to-JS
PDF/text handoff, retained results and file-write copies. This conservative
allowance stays reserved through publication, even for small or text-only
results; lower `limits.maxOutputBytes` when a smaller output allowance is
appropriate. Sidecar UTF-8 bytes are admitted and encoded before publishing
anything. Shared-budget rejection leaves existing PDF and sidecar destinations
unchanged. Completion, failure and cancellation release reservations; invocation
cleanup cancels and waits for native work to finish first.

This is cooperative allocation admission, **not a bound on native/process RSS**.
PDF object graphs, renderer/decoder scratch space, Tesseract's model structures
and recognition workspace, allocator overhead and filesystem-owned storage are
not measured by these reservations. Native input, model, page, pixel, output and
time limits remain independent controls; use process isolation for an OS memory
boundary.

Document metadata accepts `--title`, `--author`, `--subject`, and `--keywords`
(including Unicode and empty strings). The JavaScript `recognizePdf` API exposes
matching `title`, `author`, `subject`, and `keywords` options. With
`--output-type=pdf`, unspecified information fields are retained; when editing metadata, the old XMP packet is
removed so readers do not display conflicting values.

`--jobs` / `-j` accepts 0–256 as a worker ceiling; processing remains serial
under the existing memory, page and time limits. `--use-threads` and
`--progress-bar` / `--no-progress-bar` are accepted for scripts; this engine has
no interactive progress display. `--quiet` / `-q` keeps successful processing
silent; `--verbose` / `-v` (0–2) writes a processing summary to stderr without
mixing it into PDF or sidecar stdout. Quiet and positive verbosity conflict.
`--pdf-renderer auto` and `sandwich` use the built-in searchable text overlay.
The upstream hOCR renderer and Python `--plugin` extensions are unavailable;
requests fail explicitly before reading input or writing output. Python code
is never loaded from the host or virtual filesystem.
