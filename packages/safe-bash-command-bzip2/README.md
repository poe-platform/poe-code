# bzip2

Compress virtual files and byte streams with bzip2, or unpack existing .bz2 data. The plugin supplies bzip2, bunzip2, and bzcat together.

```mermaid
flowchart LR
    Input["Files or compressed streams"] --> Command["bzip2"]
    Command --> Output["Bzip2 data or original bytes"]
```

| Task                    | Use                        |
| ----------------------- | -------------------------- |
| Compress and keep input | `bzip2 -k /report.txt`     |
| Read compressed content | `bzcat /report.txt.bz2`    |
| Check integrity         | `bzip2 -t /report.txt.bz2` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { bzip2Commands } from "@poe-platform/safe-bash/commands/bzip2";

shell.use(bzip2Commands());
const result = await shell.exec("bzip2 -c | bunzip2 -c", {
  stdin: "hello\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

`-c` writes to stdout, `-k` keeps source files, `-d` decompresses, and `-t` verifies integrity. The virtual `BZIP2` and `BZIP` environment variables supply defaults before explicit arguments. `-s` reduces decoder memory and caps compression block size. Set byte and work limits when accepting compressed input; decompression can expand well beyond the compressed size.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
