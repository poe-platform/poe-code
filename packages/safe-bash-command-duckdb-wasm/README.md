# DuckDB WASM for Safe Bash

Query CSV, JSON and Parquet, join local datasets, and keep a DuckDB database in
your supplied SafeFS filesystem. The official DuckDB-Wasm 1.33.1-dev57.0 package
provides the real DuckDB 1.5.4 engine; matching Parquet, JSON and ICU extensions
are included and loaded for offline use. ICU provides current date/time functions,
named timezones (`SET TimeZone='America/New_York'`) and collations (`COLLATE de`).

| Command | Use |
| --- | --- |
| `duckdb -csv -header -c SQL` | Run SQL and emit CSV |
| `duckdb -json DATABASE SQL` | Query a persistent database and emit JSON |
| `duckdb DATABASE` | Read SQL from stdin |

```ts
import { duckdbCommands } from '@poe-platform/safe-bash-command-duckdb-wasm';

shell.use(duckdbCommands());
const result = await shell.exec(
  `duckdb -json -c "select category, sum(amount) as total from read_csv('/sales.csv') group by category"`,
);
console.log(result.stdout);
await shell.exec(
  `duckdb /reports.duckdb "create table sales as select * from read_parquet('/sales.parquet')"`,
);
```

This is a standalone plugin. `duckdbCommands({ replace: true })` replaces an
existing `duckdb` registration. `createDuckdbCommand`, `createDuckdbCommands`,
`DuckdbCommandsOptions` and `DuckdbLimits` expose the same integration directly.

The package implements a CLI subset over upstream DuckDB bindings; it does not
embed the native DuckDB shell. Supported options are repeatable `-c`/`-cmd`,
`-csv`, `-json`, `-list`, `-header`, `-noheader`, `-separator`, `-readonly`,
`--help` and `--version`. Without a database operand, the database is in memory.
Relative file paths use the shell working directory. A query containing multiple
SQL statements emits the last statement's result; repeat `-c` for separate
results. Results stream in Arrow batches. JSON preserves 64-bit integers and
exact decimals as strings; delimited output uses their decimal text, and NULL
is an empty field. CSV quotes delimiters, quotes and line breaks.
BLOB values use DuckDB's escaped byte text in delimited output and JSON strings,
preserving NUL and non-UTF8 bytes as `\xNN` escapes.
DATE values use calendar text, including BC dates and `infinity`/`-infinity`,
in both delimited output and JSON strings.
Timestamps use calendar text with their exact fractional seconds, including
nanoseconds; timezone-aware timestamps include their UTC offset.
The upstream Arrow bridge exports typed TIMESTAMPTZ results in UTC. Cast them
to VARCHAR in SQL to display the session's `TimeZone` instead.
TIME values use time-of-day text with exact fractional seconds; TIMETZ values
also preserve their original UTC offset, including in nested values.
Intervals retain their year/month, day and exact time components as text,
including mixed signs and zero intervals.
MAP keys use DuckDB's nested text syntax for structs, lists and maps, preserving
their entry boundaries in JSON and in the nested JSON fields of CSV output.
UNION keys also retain their tag as a named field to keep equal-looking members distinct.

Interactive dot commands, file globs, JavaScript UDFs, networking and additional
extensions are unavailable. Use explicit filenames or SQL lists of filenames.
The pinned upstream engine traps on `read_text()`; use `read_csv`, `read_json`
or `read_parquet` for data ingestion.
Every data read and write uses SafeFS, including database files, WALs and spill
files. Packaged engine files are mounted read-only. Keep concurrent writers out
of the same database; separate invocations do not coordinate database locks.
Cancellation can leave partial files, so use an application transaction or a
separate output path when partial output is unsuitable.

Each invocation runs in a disposable worker on Node.js, Bun or browsers.
Instrumented native loops in the engine and all extensions check cancellation,
caller execution budgets and deadlines. Options accept these `limits`:

| Limit | Default |
| --- | --- |
| `memoryBytes` | 256 MiB of WASM linear memory; 32–512 MiB in 64 KiB pages |
| `maxInputBytes` | 512 MiB of stdin and initial sizes of files read |
| `maxOutputBytes` | 512 MiB combined stdout/stderr |
| `maxFileBytes` | 512 MiB cumulative file writes and maximum file size |
| `maxOpenFiles` | 64 |
| `maxOperations` | 1,000,000 filesystem/stream/checkpoint requests |
| `timeoutMs` | 300,000 |

Shell stream, filesystem output and memory budgets remain active. The memory
reservation covers the linear-memory ceiling, RPC buffers and a 192 MiB
allowance for pinned engine assets and loading/worker copies. Admission happens
before asset reads; cancellation and the execution deadline cover those reads,
and cancelled or failed reads can be retried. Compiled code, Arrow batches and
the JavaScript heap also need a host memory limit. Large individual cells and SQL arguments remain subject to host memory.

For browser bundlers, copy `dist/runtime` to your asset directory, then call
`preloadDuckdbWasm(new URL('/runtime/', location.href))` before executing commands. Explicit preloading is owned by the host and runs
outside command admission; await it before sealing asset access.
Serve with `Cross-Origin-Opener-Policy: same-origin` and
`Cross-Origin-Embedder-Policy: require-corp` for `SharedArrayBuffer`. Content
security policies must allow blob workers, WASM and Emscripten's generated
JavaScript. Cloudflare workerd is unsupported.

Engine and extension assets are pinned and SHA-256 verified during packaging.
The package includes their source receipts and upstream license notices.
Execution requires no network downloads.
