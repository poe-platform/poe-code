# tesseract

Recover words from a scan when there is no embedded text to extract. `tesseract` adds OCR to a virtual-file workflow, giving an agent text it can search or summarize instead of only an image.

Choose text, TSV, hOCR, searchable PDF, ALTO or PAGE XML, character/line/word training boxes, UNLV text, or a processed TIFF. Combine renderer configs to create several artifacts from one OCR pass.

```mermaid
flowchart LR
    Need["Scan containing only image pixels"] --> Action["tesseract: recognize English text"]
    Action --> Result["Words and positions for search or review"]
```

| Task                       | Command                            |
| -------------------------- | ---------------------------------- |
| Recognize an image list    | `tesseract pages.txt stdout`       |
| Recognize text             | `tesseract scan.png stdout`        |
| Write layout data          | `tesseract scan.png layout tsv`    |
| Write searchable PDF and text | `tesseract scan.png result pdf txt` |
| Export ALTO / PAGE XML | `tesseract scan.png result alto page` |
| Inspect thresholded pixels | `tesseract scan.png result get.images` |
| Inspect options and modes | `tesseract --help-extra` |
| List recognition parameters | `tesseract --print-parameters` |
| Select a supplied language | `tesseract scan.png stdout -l eng+deu` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { tesseractCommands } from "@poe-platform/safe-bash/commands/tesseract";

shell.use(tesseractCommands());
const result = await shell.exec("tesseract scan.png stdout");
console.log(result.stdout);
```

## Behavior and limits

The bundled native OCR engine targets glibc Linux x64 and runs on Node.js. English and orientation data are included; additional languages and script models such as `script/Latin` require model bytes or `.traineddata` files. `--list-langs` discovers injected models, or files under `--tessdata-dir`. The shell’s `TESSDATA_PREFIX` supplies the default model directory; an explicit `--tessdata-dir` overrides it. `--help-extra`, `--help-psm`, `--help-oem`, and `--print-parameters` need no input image and share the output byte limit. Page segmentation modes 0–13 are supported; mode 0 writes `.osd` output and mode 2 writes layout diagnostics to stderr without creating files. Configure input, model, output, pixel and time limits. Command-owned input, model and output buffers share the shell’s working-memory budget, including overlapping buffers during reads and publication. Native OCR allocations remain governed by the engine’s limits rather than a process-memory cap. See the [OCR package](../tesseract-rust/README.md) for platform support.

Customize recognition with `--oem 0–3`, `-c tessedit_char_whitelist=0123456789`,
`--user-words words.txt`, `--user-patterns patterns.txt`, or a named config file.
Config and dictionary paths resolve inside the shell filesystem and share a
64 KiB content limit. Repeated `-c` settings override config files. Host-file and
debug parameters are rejected; legacy modes require a compatible supplied model.

Image lists contain one virtual image path per line, relative to the shell's
current directory. Their images share input, pixel, output and time limits;
text pages are separated by form feeds, and TSV/hOCR retain page numbering.
Each list entry reports `Page 0 : scan.png` (with zero-based numbering and its
original virtual path) on command stderr. Progress shares the output byte limit;
single-image inputs emit no list progress.
Missing or invalid images fail without writing a partial result. Supported
codecs are PNG, JPEG, TIFF, PNM, BMP and WebP; GIF/JPEG2000 are not enabled.

Models that request another script load that referenced model from `models`
or the same virtual `--tessdata-dir` directory. Without an explicit directory,
missing `eng` and `osd` models use the bundled data. An explicit directory must
contain every referenced model. For Azerbaijani or Uzbek, provide both Latin and
Cyrillic models. All model bytes, including bundled models, share `maxModelBytes`;
other missing models or invalid supplied models fail the command.

Config names include `txt`, `tsv`, `hocr`, `pdf`, `alto`, `page`, `makebox`,
`lstmbox`, `wordstrbox`, `unlv`, and `get.images`. Custom config files are read
from the virtual filesystem; `-c NAME=VALUE` overrides their values. Supported
settings are renderer flags, `textonly_pdf`, character whitelist/blacklist, and
interword spacing. Configuration contents share a 64 KiB limit. Native training
execution (`lstm.train`, `box.train`) and settings that open host files remain
unavailable; training box output is supported.

Artifacts use the output base plus `.txt`, `.tsv`, `.hocr`, `.pdf`, `.xml`
(ALTO), `.page.xml`, `.box`, `.unlv`, or `.processed.tif`. Select one box renderer
per invocation because they share `.box`. `stdout` and `-` stream renderer bytes;
processed images always go to `OUTPUTBASE.processed.tif`. All selected artifacts
share the OCR output byte limit. hOCR page titles preserve the input operand
with HTML escaping, including every page of a multipage TIFF.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
