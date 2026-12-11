# Safe Bash sort

Sort byte records in an injected virtual filesystem, with stable sorting, keys,
numeric, random and locale modes, duplicate elimination, order checking and merging.

```ts
import { sortCommands } from "safe-bash-command-sort";
shell.use(sortCommands());
```

`createSortCommand`, `createSortCommands` and `sortCommands` expose the same
command options used by `sort` in Safe Bash.

Use `sort -c` / `-C` to check order with one preceding record, `sort -m`
to merge ordered sources, and `sort -u` to suppress equal keys.
Use `sort -R`, `--random-sort` or `--sort=random` to randomize key order while
keeping equal keys together. General sorting
spills sorted runs through the caller's injected safe-fs when its batch fills.
Output preserves input bytes and supports retained output aliases with `-o`.

```ts
shell.use(sortCommands({ limits: {
  memoryBytes: 8 * 1024 * 1024,
  mergeFanIn: 16,
  maxInputBytes: Infinity,
  maxRecords: Infinity,
} }));
```

CLI equivalents are `-S` / `--buffer-size` (bytes, or K/M/G suffix),
`--batch-size`, `--max-input-bytes`, and `--max-records`. CLI settings override
plugin defaults. Without a memory setting, all live record, key and run stores
share SafeFS's default storage cache; the working budget is twice that cache
capacity. Explicit memory budgets have a minimum of 1 MiB and reserve one quarter
for the shared cache, rounded down to whole 16 KiB pages. Fan-in defaults to 16
(range 2–32); total input bytes and records are unlimited by default.
Batching uses one quarter of the working budget, charging resident record bytes
or a 16 KiB staging allowance per paged record, plus record bookkeeping. A batch
can exceed this threshold by one record before spilling. Small-record buffers
scale with the budget and fan-in; reads and transfers remain at most 16 KiB.
The working-memory setting is independent of input admission and is not a
whole-process heap limit. JavaScript objects, caller-owned input/output and the
backing filesystem's retained data are additional memory.

Records larger than the budget use paged storage, including byte, key, numeric,
human numeric and version comparisons. Spill storage requires caller-authorized
scratch storage and retained positioned I/O. Use an external backend for large
Worker inputs: a memory filesystem still keeps its stored contents in RAM.
`-T` / `--temporary-directory` and `--compress-program` accept their required
arguments for script compatibility; they do not change scratch storage or run
external compression programs.

Locale ordering preserves the host `Intl.Collator` behavior. Oversized locale
comparisons still materialize whole strings and therefore do **not** have bounded
working memory. Worker memory/CPU qualification remains pending; see the
[manual qualification plan](../../docs/plans/bounded-sort-worker-qa.md).
