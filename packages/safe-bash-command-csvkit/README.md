# CSV tools

Turn a collection of spreadsheet exports into data you can inspect and use. These CSV tools select fields, clean rows, join related tables, calculate statistics, and prepare JSON or SQL output without requiring a custom import script for every step.

Build the workflow as shell commands, or call the same engine through the typed SDK when your application already owns the input and output streams.

```mermaid
flowchart LR
    Input["CSV exports needing cleanup or combination"] --> Action["Clean, join, query, and summarize tables"]
    Action --> Result["Data ready for analysis or another system"]
```

| Task               | Use                         |
| ------------------ | --------------------------- |
| Select columns     | `csvcut -c name /data.csv`  |
| Inspect statistics | `csvstat /data.csv`         |
| Convert JSON       | `in2csv -f json /data.json` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { csvkitCommands } from "@poe-platform/safe-bash/commands/csvkit";

shell.use(csvkitCommands());
const result = await shell.exec("csvcut -c name /data.csv");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

The family covers selection, filtering, sorting, joining, cleaning, statistics, JSON/GeoJSON output, and SQL conversion. Text inputs ending in `.gz`, `.bz2`, or `.xz` decompress automatically with the same input, inflated-byte, and member limits. Numeric inference uses frozen Babel grouping and decimal symbols for `--locale`, including French, German, and Indian formats. Input quoting modes 2, 4, and 5 preserve numeric and null cells; filtering applies string matching only to string cells. Sorting and joining spill through the caller filesystem; large inputs need retained reads and staging writes. In-memory filesystems retain spill data in RAM. Replay storage admits each 16 KiB cache page and owned read copy against `maxRetainedBytes` before allocation; the cache spills after 64 KiB.

Each streaming text input admits one reusable 8 KiB decoding window against `maxRetainedBytes` before allocating it. Text input supports Python codec names and aliases, including Japanese, Chinese, Korean, legacy single-byte and UTF-32 encodings. `-e` selects input encoding; exported `PYTHONIOENCODING` also selects stdout encoding and its error handler. Stderr uses backslash replacement. Additional codecs load the packaged CPython/WASI runtime in a dedicated worker and require Node 22+ or browser workers with shared memory; UTF-8, UTF-16 and the existing single-byte decoders stay lightweight. Codec workers have a 256 MiB memory ceiling and bounded execution between stream transfers.

`csvstat --decimal-format %g` prints six significant digits; `%.3g` selects three. The portable C locale chooses fixed or scientific notation after rounding, and csvstat retains its trailing-zero stripping behavior.

Verbose errors retain their application exit status and detailed exception text; supplied Python frames are included when available. The portable runtime does not synthesize Python frames. Sniffing and column warnings are emitted by default with Agate module paths; hosts can supply deployment paths or explicitly suppress warnings.

SQLite uses a lazily loaded WASM runtime; `databases: []` disables it. `csvpy` uses packaged CPython 3.12.0/WASI with Agate 1.14.2 in a dedicated worker and requires Node 22+ or browser workers with shared memory. Its reader, dictionary, and Agate table consoles use the standard Python interactive console; IPython is not included. This runtime does not promise Python 3.14.2 language or standard-library compatibility with the reference environment used to record CSV behavior. It has a read-only guest filesystem and a 256 MiB guest-memory ceiling. Other database and interpreter integrations require explicit host providers.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
