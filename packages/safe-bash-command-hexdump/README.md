# hexdump

Inspect the exact bytes in a virtual file or stream. Use canonical hexadecimal and ASCII output, numeric formats, or a custom byte layout.

```mermaid
flowchart LR
    Input["Binary bytes"] --> Command["hexdump"]
    Command --> Output["Readable byte dump"]
```

| Task                    | Use                           |
| ----------------------- | ----------------------------- |
| Show hex and ASCII      | `hexdump -C /input.bin`       |
| Read only a prefix      | `hexdump -C -n 64 /input.bin` |
| Use the canonical alias | `hd /input.bin`               |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { hexdumpCommands } from "@poe-platform/safe-bash/commands/hexdump";

shell.use(hexdumpCommands());
const result = await shell.exec("hexdump -C", {
  stdin: "hello\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

`hd` defaults to canonical hex/ASCII display. Multiple files form one byte stream; `-s` skips bytes, `-n` limits input, and `-v` disables repeated-row squeezing. `-e` accepts custom layouts; format files (`-f`) are unsupported.

The `dialect` option selects BSD or util-linux behavior. Configure limits for input/output, retained buffers, format counts, and work when accepting custom formats.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
