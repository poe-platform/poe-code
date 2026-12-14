# tesseract

Extract text and word positions from scanned images. Add OCR to document workflows using virtual input files and the bundled English recognition model.

```mermaid
flowchart LR
    Input["Scanned image"] --> Command["tesseract"]
    Command --> Output["Recognized text or TSV layout"]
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

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
