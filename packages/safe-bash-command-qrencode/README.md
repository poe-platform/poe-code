# qrencode

Turn text or binary payloads into QR codes without network access. Produce images for documents, vector assets for print, or compact terminal output.

```mermaid
flowchart LR
    Input["Text or bytes"] --> Command["qrencode"]
    Command --> Output["QR image or terminal symbol"]
```

| Task                    | Command                                             |
| ----------------------- | --------------------------------------------------- |
| Create a PNG            | `qrencode -o code.png 'Hello'`                      |
| Create an SVG           | `qrencode -t SVG -o code.svg 'https://example.org'` |
| Display in the terminal | `qrencode -t UTF8 'Hello'`                          |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { qrencodeCommands } from "@poe-platform/safe-bash/commands/qrencode";

shell.use(qrencodeCommands());
const result = await shell.exec("qrencode -o code.png 'Hello'");
console.log(result.stdout);
```

## Behavior and limits

PNG and PNG32 need an explicit output destination; vector and terminal formats default to stdout. QR capacity still limits each symbol. Default quotas are 113,424 input bytes, 16 MiB output and 64 MiB estimated encoding memory.

Other outputs include PNG32, EPS, ASCII and ANSI variants. `-8 -r FILE` reads binary payloads, `--micro` selects Micro QR, and `-S` enables structured append. The memory quota estimates admitted encoding allocations, not whole-process RSS.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
