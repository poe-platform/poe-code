# qrencode

Put a link or identifier where a reader can scan it. `qrencode` turns a payload into a QR image for a document, label, or printed handoff, without sending that payload to an online generator.

Choose raster, vector, or terminal output to fit the destination. The encoding happens within the command’s execution environment.

```mermaid
flowchart LR
    Need["Link or identifier to share"] --> Action["qrencode: encode the payload"]
    Action --> Result["Scannable code for a document or label"]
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

PNG needs an explicit output destination (`-o -` writes to stdout); PNG32, vector and terminal formats default to stdout. QR capacity still limits each symbol. Default quotas are 113,424 input bytes, 16 MiB output and 64 MiB estimated encoding memory.

For embedded SVG, use `--inline` to omit the XML declaration. `--rle` combines horizontal runs of modules, and `--svg-path` draws them in a single path; combine both for compact SVG. Without these options, SVG uses one rectangle per dark module. These controls leave other formats unchanged.

Other outputs include PNG32, EPS, XPM, ASCII and ANSI variants. `-8 -r FILE` reads binary payloads, `--micro` selects Micro QR, and `-S` enables structured append. `--verbose` reports each output filename and actual symbol version to stderr without changing the image. Use `-h` for short-option help or `--help` for full help; unique long-option prefixes are accepted. Encoding and rendering consult the owning execution budget; a refusal stops the current image before it replaces a file or reaches stdout. The memory quota estimates admitted encoding allocations, not whole-process RSS.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
