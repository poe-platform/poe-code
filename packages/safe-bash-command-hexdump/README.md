# hexdump

See the bytes behind a file that looks wrong in a text viewer. `hexdump` places offsets, hexadecimal values, and readable characters together, helping locate a byte-order mark, unexpected delimiter, or binary header.

Limit the inspected range to produce a small diagnostic excerpt instead of printing the whole artifact.

```mermaid
flowchart LR
    Input["A file with an unexplained byte-level issue"] --> Action["Display offsets, hex values, and characters"]
    Action --> Result["A diagnostic excerpt showing the actual bytes"]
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

`hd` defaults to canonical hex/ASCII display. Multiple files form one byte stream; `-s` skips bytes, `-n` limits input, and `-v` disables repeated-row squeezing. `-e` accepts custom layouts; `-f` / `--format-file` reads one layout per line from a virtual file, ignoring blank lines and lines whose first nonblank character is `#`. Repeat or combine `-e` and `-f` to display layouts in option order. For `_c` and `_u`, precision truncates escape/control labels but leaves printable characters intact. In the C locale, high-byte `_u` conversions honor hexadecimal flags and precision: `%#.4_u` displays byte `80` as `0x0080`.

Long options accept unambiguous prefixes: `--len=3` and `--len 3` both limit input to three bytes. Ambiguous prefixes such as `--for` are rejected; the exact `--format` option keeps its meaning.

Offsets are limited to JavaScript’s safe integer range (up to 9,007,199,254,740,991). A block or custom address that would cross that boundary fails with an explicit diagnostic instead of printing rounded offsets.

For named files whose provider supports positioned or range reads, `-s` skips the prefix without reading it and `-n` bounds the bytes fetched. A positive `-s` requires a positioned or range-capable regular-file handle. Stdin and unseekable inputs, including FIFOs exposed by the filesystem provider, fail with status 1 and `Illegal seek` before consuming or displaying bytes. This applies to both BSD (the default) and util-linux profiles. Without `-s`, or with `-s0`, these inputs are consumed sequentially; `-n0` does not open input. Data and format-file operands preserve filename bytes, including non-UTF-8 names when the provider supports them. Provider access restrictions still apply; block devices are outside SafeFS’s supported file types.

Numeric words, integers, and floats use the JavaScript runtime's native byte order. `LC_ALL` overrides `LC_CTYPE` (printable bytes) and `LC_NUMERIC` (decimal point), with `LANG` as the fallback. C/POSIX and UTF-8 classify printable bytes as ASCII; legacy encodings supported by `TextDecoder`, such as ISO-8859-1, also display printable high bytes unchanged. Decimal separators use the runtime's `Intl` locale data. Unknown encodings or numeric locales fall back to C behavior; the command does not load host locale files.

The `dialect` option selects BSD or util-linux behavior. With `dialect: "util-linux"`, `hd` accepts `-C` and uses canonical output only when no explicit format is selected. BSD and the default dialect retain the canonical prefix when adding other formats and reject `hd -C`. Configure limits for input/output, retained buffers, format counts, and work when accepting custom formats. Format-file reads share these limits with the data being displayed.

`--color=always` highlights custom conversions such as `1/1 "%02x_L[green:0x41,red]\n"`. Color rules support the eight basic shell colors, numeric or string matches, absolute offset ranges, and `!` to invert a match. `-L` / `--color=auto` uses the shell’s stdout terminal capability; captured output stays plain. Colors default to `never`. `-h` / `--help` and `-V` / `--version` print information without consuming input.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
