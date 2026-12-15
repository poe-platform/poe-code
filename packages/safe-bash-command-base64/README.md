# base64

Turn a binary attachment into text that can be placed in a JSON field or configuration value. Decode a received Base64 payload back into a virtual file for image inspection, document conversion, or another shell command.

Use one-line output when the receiving format expects a single value; the pipeline handles the bytes without manual copying and encoding in application code.

```mermaid
flowchart LR
    Input["A binary attachment or encoded API payload"] --> Action["base64: encode or decode the byte stream"]
    Action --> Result["Text for a request or a file for processing"]
```

| Task             | Use                      |
| ---------------- | ------------------------ |
| Encode a file    | `base64 /input.bin`      |
| Decode a payload | `base64 -d /encoded.txt` |
| Produce one line | `base64 -w0 /input.bin`  |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { base64Commands } from "@poe-platform/safe-bash/commands/base64";

shell.use(base64Commands());
const result = await shell.exec("base64", {
  stdin: "hello"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Use `-d` to decode, `-i` to ignore non-alphabet characters, and `-w0` to disable line wrapping. Invalid options, wrap sizes, and extra operands return exit status `1`, matching GNU coreutils. Set `limits.maxInputBytes` to bound input consumption. Base64 is a reversible representation, not encryption.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
