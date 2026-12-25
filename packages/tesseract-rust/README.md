# Tesseract OCR

Make scanned pages searchable and image-based text available to the rest of your workflow. Tesseract OCR recognizes supported images and creates searchable PDFs through Rust and asynchronous Node bindings, with an English model included.

Use it for a scanned report that an agent needs to read or a document archive that needs text extraction. Supply additional supported language models as bytes; the host controls model acquisition, processing limits, and native-runtime availability.

```mermaid
flowchart LR
    Need["Scan whose text cannot be selected"] --> Work["Recognize text with the<br/>selected language model"]
    Work --> Result["Search the PDF or feed<br/>extracted text to another step"]
```

## JavaScript

```js
import { readFile, writeFile } from "node:fs/promises";
import { recognize, recognizePdf, tesseractConfigs } from "@poe-platform/tesseract";

const result = await recognize(await readFile("scan.png"), { inputName: "scan.png" });
console.log(result.text, result.tsv, result.hocr);

const outputs = await recognize(await readFile("scan.png"), {
  config: [tesseractConfigs.pdf, tesseractConfigs.txt]
});
for (const { extension, data } of outputs.artifacts) {
  await writeFile(`scan.${extension}`, data);
}

const searchable = await recognizePdf(await readFile("scan.pdf"), {
  skipText: true,
  maxPages: 100,
  signal: AbortSignal.timeout(30_000)
});
await writeFile("searchable.pdf", searchable.pdf);

const scan = await recognizePdf(await readFile("scan.png"), { imageDpi: 300 });
await writeFile("scan.pdf", scan.pdf);
```

`tesseract --help-extra`, `--help-psm`, and `--help-oem` describe options and modes.
`--print-parameters` prints the native parameter table and accepts supported `-c`
settings. `TESSDATA_PREFIX` supplies the default model directory for the CLI;
`--tessdata-dir` overrides it.

`recognize` and `tesseract` use embedded image resolution when available and
otherwise let Tesseract estimate it. Set `dpi` (`--dpi`) to override it.
`inputName` labels hOCR pages without reading a path; the CLI preserves its input
operand, including relative spelling, on every page.

Automatic and sparse page segmentation recover isolated digits inside rectangular
frames when the selected model recognizes them confidently. The recovered words
retain their image coordinates in text layouts and searchable PDFs; the original
scan pixels and explicit block, line, word, and character modes are preserved.

For `recognizePdf`, PNG and JPEG inputs use embedded density or an explicit `imageDpi` (`--image-dpi`
on the CLI). DPI sets the PDF page size; `oversample` controls OCR rasterization.
Images without usable density require an explicit DPI. Remove alpha channels
before conversion.

`recognizePdf` output defaults to PDF/A-2b. `outputType` (`--output-type` on the CLI)
accepts `pdfa-1`, `pdfa-2`, and `pdfa-3` for archival conformance level B;
`pdfa` and `auto` select PDF/A-2b. Use `pdf` for ordinary PDF or `none` for
sidecar-only processing. Archival output embeds an sRGB output intent and OCR
fonts while retaining the original scan. Source features that cannot be retained
conformingly, such as unembedded fonts or PDF/A-1 transparency, fail with exit
code 10; `--force-ocr` replaces page content with its rendered image and new OCR.

Defaults bound input and aggregate model bytes to 64 MiB each, decoded pixels to 40 million,
output to 16 MiB, and processing to 30 seconds. Override these with `limits`:
`maxInputBytes`, `maxModelBytes`, `maxPixels`, `maxOutputBytes`, `timeoutMs`.
For image lists and TIFFs, pixels, output bytes, and processing time are cumulative across the
whole document. A failed or cancelled page rejects the entire result. The JavaScript
result's `width`, `height`, and `confidence` describe the first page.
Cancellation is cooperative; native decoding and PDF parsing cannot be forcibly
interrupted. These limits are not an OS memory or process isolation boundary.

The `tesseract` CLI accepts a newline-delimited list of image filenames, resolved
from the current working directory. List bytes and all referenced images share
`maxInputBytes`. The SDK accepts an array of image byte buffers in `recognize`;
`readTesseractImages` resolves lists using a caller-supplied bounded reader.
Supported image codecs remain PNG, JPEG, TIFF, PNM, BMP and WebP; this is not
Leptonica's full codec set (GIF and JPEG2000 are not enabled).

Multipage TIFF results follow source order: text uses form-feed separators,
TSV has one header and numbered pages, and hOCR keeps each page's coordinates.
Scans with RGB ICC profiles are color-managed for recognition while their original
image and profile remain in the searchable PDF.

`recognizePdf` also accepts `redoOcr`, `pages` (for example `"1,3-5"`),
`rotatePages`, `rotatePagesThreshold` (default 15), `clean`, `cleanFinal`, and
`removeBackground`. The CLI exposes the corresponding hyphenated options.
Page selection retains all pages and reports skipped ranges in the sidecar.
Rotation uses the bundled Tesseract orientation model and preserves the original
PDF content, with the searchable text positioned in the corrected orientation.
PDF pages with a nondefault `UserUnit` retain their physical scale, page boxes,
and fitted text positions; oversampling and pixel limits use the physical size.

Redo replaces invisible OCR while retaining visible text and images. It cannot
be combined with deskew, final cleaning, or background removal. Text used as a
clipping path, or visible text positioned relative to removed invisible text,
is rejected rather than moved. `--clean` removes isolated dark speckles only
from the OCR image. `--clean-final` also updates the output image;
`--remove-background` normalizes paper color and uneven illumination in both.

## Additional languages

The 4.1 MB `tessdata_fast` English model and the 10 MB orientation model are embedded.
They are also available as secondary `eng`/`osd` models and count toward the aggregate
model limit. Explicitly supplied model bytes take precedence. Pass a compatible
LSTM `.traineddata` model per call, for example `chi_sim`, `chi_tra`, or `kor`:

```js
const result = await recognize(imageBytes, {
  language: "kor",
  model: await readFile("models/kor.traineddata")
});
```

```sh
tesseract scan.png stdout -l chi_sim --tessdata-dir ./models
ocrmypdf -l kor --tessdata-dir ./models scan.pdf searchable.pdf
```

Models come from [tessdata_fast](https://github.com/tesseract-ocr/tessdata_fast).
The bundled English revision is recorded in NOTICE. Models are validated before
initialization; embedded configuration permits audited CJK spacing and the exact
recognition settings in official Hindi, Marathi, Nepali and Sanskrit models.
Host-file and debug settings remain rejected.

Azerbaijani and Uzbek models request their opposite script as a sublanguage.
Supply those original bytes explicitly; `modelSublanguages(model)` lists direct
dependencies. The CLI loads them from the same `--tessdata-dir` directory.

```js
const result = await recognize(imageBytes, {
  language: "aze",
  model: await readFile("models/aze.traineddata"),
  sublanguages: { aze_cyrl: await readFile("models/aze_cyrl.traineddata") }
});
```

The CLI accepts `-l eng+deu` and script identifiers such as `-l script/Latin`.
`--list-langs` lists bundled English and orientation data; add `--tessdata-dir`
to discover models in that directory, including script subdirectories.

Compose languages with `language: "eng+deu"`: `model` supplies the first language
(or omit it for bundled English), and `sublanguages: { deu: germanBytes }`
supplies the others. On the PDF CLI, `-l eng+deu` and `-l eng -l deu` are equivalent;
`--tessdata-dir` reads each model separately from that directory.
Searchable PDFs retain Arabic reading order for copy and search, including mixed
Latin codes and Arabic numbers, while preserving the original page image.

`--tesseract-pagesegmode` selects modes 3–11 or 13, and `--tesseract-oem` selects
engine modes 0–3 (default: automatic). Legacy modes require legacy model components.
Repeat `--tesseract-config FILE` to read configuration from caller-selected files.
Supported settings are `tessedit_char_whitelist`, `tessedit_char_blacklist`, and
`preserve_interword_spaces` (0 or 1), with a combined 64 KiB configuration limit.
Tesseract renderer configs (`txt`, `tsv`, `hocr`, `pdf`, `alto`, `page`, `makebox`,
`lstmbox`, `wordstrbox`, `unlv`, `get.images`) can be combined:
`tesseract scan.png result pdf txt alto`. Custom files and `-c NAME=VALUE` accept
renderer flags and `textonly_pdf` as well as recognition settings. Artifacts share
`maxOutputBytes`; ALTO uses `.xml`, PAGE uses `.page.xml`, box renderers share
`.box` (select one), and processed images use `.processed.tif`. The image PDF
renderer creates ordinary searchable PDFs from the same OCR pass. Native training
execution and host-file/debug settings remain unavailable; training boxes are
supported. The SDK exposes `psm`, `oem`, and
`config: ["tessedit_char_whitelist 0123456789"]` with file **contents**, not paths.

For Tesseract recognition, use `--oem 0–3`, repeated `-c NAME=VALUE`, and named
config files. Command-line `-c` values override config files. `--user-words FILE`
and `--user-patterns FILE` load custom dictionaries; the SDK accepts their contents
as `userWords` and `userPatterns`. Configs and dictionaries share a 64 KiB limit.
Dictionaries use anonymous memory files during initialization; user paths never
reach native code. Legacy modes require compatible model components; bundled
English supports LSTM. Safe dictionary loading flags (`load_system_dawg`,
`load_freq_dawg`, `load_punc_dawg`, `load_number_dawg`, `load_unambig_dawg`,
`load_bigram_dawg`) and `classify_bln_numeric_mode` accept 0 or 1.

Page segmentation modes 0–13 are supported. Mode 0 writes orientation and script
information (`.osd`); mode 2 writes layout diagnostics to stderr without OCR or
output files. Modes 1 and 12 recognize text with orientation detection. Bundled
OSD data is used unless the selected model directory or injected `osd` supplies it.

The primary, secondary and orientation models share `maxModelBytes`. Missing or invalid
sublanguages fail the call; native OCR never falls back to host model files.
Application code controls model acquisition and trust.

## Rust

For a single PNG, enable `image-pdf` and call `image_pdf::recognize_png(bytes, &Options { dpi: Some(300), psm: 7, ..Default::default() })`. It retains the scan pixels, sets the page size from DPI, and returns a bounded ordinary PDF with searchable text. This feature needs no shell or PDF rasterizer.

The `poe-tesseract` crate in this repository exposes `recognize`, `Options`,
`Model`, and `Limits`. Enable its `pdf` Cargo feature for `pdf::recognize_pdf`.

```rust
let result = poe_tesseract::recognize(image_bytes, &poe_tesseract::Options::default())?;
println!("{}", result.text);
```

## SafeJS and Safe Bash

Supply OCR explicitly as a host capability in SafeJS:

```js
import { run } from "@poe-platform/safe-js";
import { recognize } from "@poe-platform/tesseract";

const result = await run(
  `
  import { scan } from 'ocr';
  return (await scan()).text;
`,
  { modules: { ocr: { scan: () => recognize(imageBytes) } } }
);
```

For virtual files, register `tesseractCommands()` from
`@poe-platform/safe-bash/commands/tesseract` and `ocrmypdfCommands()` from
`@poe-platform/safe-bash/commands/ocrmypdf`. Both accept `models` and `limits`.
The commands only read and write the configured virtual filesystem. The published Safe Bash package includes the engine; no separate install or
local workspace link is required.

OCR is an opt-in Safe Bash command, absent from default commands.
The English model and native engine ship with Safe Bash and load on first use.
Unused OCR imports can be tree-shaken; native loading happens on the first OCR
or parser call, using the local binary with English embedded. The published binary targets Node.js 22+ on glibc Linux x64; local workspace builds target the current supported host platform. Browser,
Workers, Windows and musl are not supported by these native bindings.

Document metadata accepts `--title`, `--author`, `--subject`, and `--keywords`
(including Unicode and empty strings). The JavaScript `recognizePdf` API exposes
matching `title`, `author`, `subject`, and `keywords` options. Unspecified PDF
information fields are retained; when editing metadata, the old XMP packet is
removed so readers do not display conflicting values.

`--optimize 1` (the default) losslessly compresses streams and recompresses
unfiltered and Flate grayscale, RGB, and indexed images. Levels 2 and 3 also
recompress grayscale/RGB JPEGs and quantize eligible 8-bit images to palettes.
Images are replaced only when the encoded image and palette are smaller.
Masks retain their samples and references; custom decode tables and
premultiplied alpha are preserved.

`--jpeg-quality` (also `--jpg-quality`) and `--png-quality` accept 0–100.
Zero selects the level default: JPEG 75/40 and PNG 70/30 for levels 2/3.
PNG quality controls the palette budget and bounds mean pixel error; 100
requires exact colors. Palette selection uses an in-process quantizer, so
output bytes and palettes can differ from upstream pngquant. The SDK exposes
`optimize`, `jpegQuality`, and `pngQuality`. Level 0 disables optimization;
level 1 remains lossless regardless of quality settings.

The optional upstream JBIG2 encoder is not shipped. Existing JBIG2 images are
retained, and ordinary optimization does not require it. `--jbig2-lossy` fails
explicitly when optimization is enabled; it is ignored at level 0, as upstream.
`--jbig2-threshold` (0.4–0.9) and `--jbig2-page-group-size` (1–10000) are
validated but do not enable encoding. The SDK exposes `jbig2Lossy`,
`jbig2Threshold`, and `jbig2PageGroupSize` (0 selects the default grouping).
No host encoder or image optimizer is invoked.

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

Supported long options accept unambiguous abbreviations, such as `--lang eng`,
`--output-ty pdf`, and `--tit Audit`. Ambiguous prefixes such as `--o` are
syntax errors. Use `--` to end option parsing for filenames beginning with `-`.

The `ocrmypdf` CLI targets OCRmyPDF 16.10.4 error conventions; `--version`
reports `16.10.4+poe` to identify this compatibility implementation. Syntax
errors return 2, incompatible options 1, missing language models 3, filesystem
access failures 5, invalid Tesseract configuration 9, and unexpected errors or
sandbox limits 15. Missing/invalid input returns 2; existing OCR, recognition,
encryption and PDF/A failures retain statuses 6, 7, 8 and 10. Interruption returns
130. `parseOcrmypdf` and native `recognizePdf` failures expose `error.exitCode`;
the SDK preserves caller cancellation reasons.
