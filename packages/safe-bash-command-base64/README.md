# base64

Move binary data through JSON, configuration, and other text channels with Base64 encoding. Decode received payloads directly into virtual files.

```mermaid
flowchart LR
    Input["Bytes or Base64 text"] --> Command["base64"]
    Command --> Output["Base64 text or bytes"]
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

Use `-d` to decode, `-i` to ignore non-alphabet characters, and `-w0` to disable line wrapping. Set `limits.maxInputBytes` to bound input consumption. Base64 is a reversible representation, not encryption.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
