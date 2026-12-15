# bzip2

Work with `.bz2` exports without unpacking them outside the agent's workspace. Use `bzcat` to send a compressed report straight into text processing, or compress a generated file for storage and transfer.

The same plugin includes an integrity check, so a pipeline can distinguish damaged compressed data from a later parsing failure.

```mermaid
flowchart LR
    Input["A report to compress or a bz2 export"] --> Action["Compress, decode, or check the stream"]
    Action --> Result["Stored data or text ready for analysis"]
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

`-c` writes to stdout, `-k` keeps source files, `-d` decompresses, and `-t` verifies integrity. The virtual `BZIP2` and `BZIP` environment variables supply defaults before explicit arguments. `-v` reports compression totals; repeat it up to four times for block, coding, and sorting details on stderr. `--version`/`-V` and `--license`/`-L` print codec and license information without reading input. Legacy `--repetitive-fast` and `--repetitive-best` warn and otherwise leave processing unchanged. `-s` reduces decoder memory and caps compression block size. Set byte and work limits when accepting compressed input; decompression can expand well beyond the compressed size.

File output preserves source timestamps and permission bits, including special bits. Ownership is preserved when the virtual filesystem permits it; an unsupported or denied ownership change keeps the filesystem-assigned owner.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
