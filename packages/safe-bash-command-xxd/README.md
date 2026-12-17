# xxd

See the exact bytes behind a puzzling file. `xxd` renders hexadecimal or binary views that help locate an unexpected header, encoding marker, or control byte when a text view is not enough.

It can also turn a hex or binary dump back into bytes, making small binary payloads easier to inspect and prepare in a shell workflow.

```mermaid
flowchart LR
    Need["File with a byte-level question"] --> Action["xxd: show or reconstruct byte values"]
    Action --> Result["Readable evidence or a prepared binary payload"]
```

| Task                    | Command                        |
| ----------------------- | ------------------------------ |
| Inspect bytes           | `xxd data.bin`                 |
| Print plain hexadecimal | `xxd -p data.bin`              |
| Reverse a hex dump      | `xxd -r dump.txt restored.bin` |
| Reverse a binary dump   | `xxd -r -b bits.txt restored.bin` |
| Emit binary C literals  | `xxd -i -b data.bin` |
| Terminate a C array     | `xxd -i -t data.bin` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { xxdCommands } from "@poe-platform/safe-bash/commands/xxd";

shell.use(xxdCommands());
const result = await shell.exec("xxd data.bin");
console.log(result.stdout);
```

## Behavior and limits

`-h`/`-help` writes usage to stderr with status 1; `-v`/`-version` writes version information to stderr with status 0. Options accept one or two dashes, including `--plain` and `-EBCDIC`. Like upstream xxd, switches use their first letter rather than combining short flags: use `-p -u` for uppercase plain hex.

`-s OFFSET -l LENGTH` reads only the selected bytes of named files when the filesystem supports range or positioned reads. Negative offsets count from EOF. Seekable stdin supports absolute `-s N`, current-position-relative `-s +N` (including `+-N`), and EOF-relative `-s -N`; bounded reads leave the remaining input on the shared cursor. Stream inputs skip sequentially; skipped stream bytes count toward the input limit.

`-o OFFSET` shifts displayed addresses without changing which bytes are read. Signed decimal, octal, and hexadecimal offsets are supported; negative addresses wrap as unsigned 64-bit values. Numeric options require complete safe integers. `-c` accepts up to 256 columns for normal, binary, and little-endian dumps, including reverse mode; plain hex and C include output allow wider rows.

`-i -b` emits six binary literals per row by default. `-i -t` appends a zero at EOF without including it in the reported array length; reaching `-l LENGTH` suppresses the terminator.

`xxd` colors hexadecimal and binary dumps on terminals by default. A nonempty `NO_COLOR` disables the default; `-R auto`, `-R always`, or `-R never` explicitly selects the policy. Plain hex, C literals, and automatic output to files stay uncolored.

Reverse writes preserve existing bytes outside decoded ranges. Seekable files support out-of-order addresses; stdout fills forward gaps with zeros. Set `limits.maxInputBytes` to bound admitted data.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
