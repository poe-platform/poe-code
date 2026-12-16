# tesseract

Recover words from a scan when there is no embedded text to extract. `tesseract` adds OCR to a virtual-file workflow, giving an agent text it can search or summarize instead of only an image.

The bundled English recognition model also returns supported word-position output, which can help connect a recognized phrase to its place on the source image.

```mermaid
flowchart LR
    Need["Scan containing only image pixels"] --> Action["tesseract: recognize English text"]
    Action --> Result["Words and positions for search or review"]
```

| Task                       | Command                            |
| -------------------------- | ---------------------------------- |
| Recognize text             | `tesseract scan.png stdout`        |
| Write layout data          | `tesseract scan.png layout tsv`    |
| Select a supplied language | `tesseract scan.png stdout -l kor` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { tesseractCommands } from "@poe-platform/safe-bash/commands/tesseract";

shell.use(tesseractCommands());
const result = await shell.exec("tesseract scan.png stdout");
console.log(result.stdout);
```

## Behavior and limits

The bundled native OCR engine targets glibc Linux x64 and runs on Node.js. English is included; additional languages require model bytes or `.traineddata` files. Configure input, model, output, pixel and time limits. See the [OCR package](../tesseract-rust/README.md) for platform support.

Models that request another script load only that referenced model from `models`
or the same virtual `--tessdata-dir` directory. For Azerbaijani or Uzbek, provide
both Latin and Cyrillic models. Their combined bytes share `maxModelBytes`;
a missing or invalid secondary model fails the command.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
