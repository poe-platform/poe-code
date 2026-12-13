# Tesseract OCR

Read images and make scanned PDFs searchable using the original Tesseract engine,
implemented in Rust with asynchronous Node.js bindings. English is included;
additional languages are supplied as model bytes. No Python, subprocesses, model
downloads, or system Tesseract installation are needed at runtime. Safe Bash bundles the Linux x64 build of this private workspace in its published package. For standalone
workspace development, build the local binding before using the JavaScript API or CLIs:

```sh
npm run build:workspaces -- --workspace=@poe-platform/tesseract
node packages/tesseract-rust/dist/tesseract-cli.js scan.png stdout
node packages/tesseract-rust/dist/tesseract-cli.js scan.png layout tsv
node packages/tesseract-rust/dist/tesseract-cli.js scan.png layout hocr
node packages/tesseract-rust/dist/ocrmypdf-cli.js scan.pdf searchable.pdf --sidecar text.txt
```

| Command | Output |
| --- | --- |
| `tesseract INPUT OUTPUTBASE [txt\|tsv\|hocr]` | Text, or block/line/word coordinates |
| `ocrmypdf INPUT.pdf OUTPUT.pdf` | Original pages with an invisible, searchable text layer |
| `ocrmypdf --skip-text INPUT.pdf OUTPUT.pdf` | Preserve pages that already contain text |

`tesseract` accepts `stdin`/`-` as input and `stdout`/`-` as output.
Multipage TIFFs are recognized in source order: TXT separates pages with form feeds,
TSV has one header and numbered pages, and hOCR retains each page and its coordinates.
`ocrmypdf` uses `-` for either stream. Run each command with `--help` for options.
The PDF pipeline supports sidecar text, minimum-resolution `--oversample DPI`,
`--deskew`, `--force-ocr`, and optimization levels 0–3.
Scans with embedded RGB ICC profiles are color-managed for OCR while retaining
their original image and profile in the searchable PDF.
Encrypted PDFs and nonstandard UserUnit values are rejected. Existing text causes an error unless `--skip-text` or `--force-ocr` is set.
Sidecars contain recognized text and page-range markers for skipped pages.
`--force-ocr` replaces page graphics with their rendered image; `--deskew`
straightens that image before recognition.

## JavaScript

```js
import { readFile, writeFile } from 'node:fs/promises';
import { recognize, recognizePdf } from '@poe-platform/tesseract';

const result = await recognize(await readFile('scan.png'));
console.log(result.text, result.tsv, result.hocr);

const searchable = await recognizePdf(await readFile('scan.pdf'), {
  skipText: true,
  maxPages: 100,
  signal: AbortSignal.timeout(30_000),
});
await writeFile('searchable.pdf', searchable.pdf);
```

Defaults bound input/model bytes to 64 MiB each, decoded pixels to 40 million,
output to 16 MiB, and processing to 30 seconds. Override these with `limits`:
`maxInputBytes`, `maxModelBytes`, `maxPixels`, `maxOutputBytes`, `timeoutMs`.
For TIFFs, pixels, output bytes, and processing time are cumulative across the
whole document. A failed or cancelled page rejects the entire result. The JavaScript
result's `width`, `height`, and `confidence` describe the first page.
Cancellation is cooperative; native decoding and PDF parsing cannot be forcibly
interrupted. These limits are not an OS memory or process isolation boundary.

## Additional languages

Only the 4.1 MB `tessdata_fast` English model is embedded. Pass one compatible
LSTM `.traineddata` model per call, for example `chi_sim`, `chi_tra`, or `kor`:

```js
const result = await recognize(imageBytes, {
  language: 'kor',
  model: await readFile('models/kor.traineddata'),
});
```

```sh
tesseract scan.png stdout -l chi_sim --tessdata-dir ./models
ocrmypdf -l kor --tessdata-dir ./models scan.pdf searchable.pdf
```

Models come from [tessdata_fast](https://github.com/tesseract-ocr/tessdata_fast).
The bundled English revision is recorded in NOTICE. Models are validated before
initialization; embedded config only permits `preserve_interword_spaces` (0 or 1).
Models requiring other embedded settings or multiple simultaneous languages are
not supported. Application code controls model acquisition and trust.

## Rust

The `poe-tesseract` crate in this repository exposes `recognize`, `Options`,
`Model`, and `Limits`. Enable its `pdf` Cargo feature for `pdf::recognize_pdf`.

```rust
let result = poe_tesseract::recognize(image_bytes, &poe_tesseract::Options::default())?;
println!("{}", result.text);
```

## SafeJS and Safe Bash

Supply OCR explicitly as a host capability in SafeJS:

```js
import { run } from '@poe-platform/safe-js';
import { recognize } from '@poe-platform/tesseract';

const result = await run(`
  import { scan } from 'ocr';
  return (await scan()).text;
`, { modules: { ocr: { scan: () => recognize(imageBytes) } } });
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
