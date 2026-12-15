# base32

Carry binary contents through a system that accepts Base32 text, then recover the original bytes for the next command. This is useful when an interface expects a Base32 value and the payload starts as a binary file.

Encoding and decoding operate on virtual files or stdin, so the text representation can fit into an existing pipeline.

```mermaid
flowchart LR
    Input["Binary payload for a Base32 interface"] --> Action["Encode bytes or decode received text"]
    Action --> Result["A transferable payload or recovered file"]
```

| Task             | Use                      |
| ---------------- | ------------------------ |
| Encode a file    | `base32 /input.bin`      |
| Decode a file    | `base32 -d /encoded.txt` |
| Disable wrapping | `base32 -w0 /input.bin`  |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { base32Commands } from "@poe-platform/safe-bash/commands/base32";

shell.use(base32Commands());
const result = await shell.exec("base32", {
  stdin: "hello"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Use `-d` to decode, `-i` to ignore non-alphabet characters, and `-w0` to disable line wrapping. Decoding requires complete eight-symbol groups, including `=` padding when needed; a truncated final group returns exit status 1 without emitting that group. File operands and stdin are byte streams. `limits.maxInputBytes` bounds input consumption; encoding does not encrypt the data.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
