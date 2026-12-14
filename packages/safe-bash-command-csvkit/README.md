# CSV tools

Clean, reshape, inspect, and query tabular data with a family of CSV commands. Use the same engine through Safe Bash or a typed SDK with caller-owned I/O.

```mermaid
flowchart LR
    Input["CSV, JSON or spreadsheets"] --> Command["CSV tools"]
    Command --> Output["Cleaned tables, reports or SQL"]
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

The family covers selection, filtering, sorting, joining, cleaning, statistics, JSON/GeoJSON output, and SQL conversion. Sorting and joining spill through the caller filesystem; large inputs need retained reads and staging writes. In-memory filesystems retain spill data in RAM.

SQLite uses a lazily loaded WASM runtime; `databases: []` disables it. `csvpy` uses packaged CPython/WASI in a dedicated worker and requires Node 22+ or browser workers with shared memory. It has a read-only guest filesystem and a 256 MiB guest-memory ceiling. Other database and interpreter integrations require explicit host providers.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
