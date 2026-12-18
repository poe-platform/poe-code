# date

Give reports and filenames the timestamp format they need, or translate a known date into the timezone used by a workflow. `date` handles parsing, relative adjustments, and formatting in one shell operation instead of scattering date calculations across scripts.

Use an explicit timezone when results will be compared across runs or shared with readers in different locations.

```mermaid
flowchart LR
    Input["A timestamp or human date expression"] --> Action["Interpret the timezone and requested format"]
    Action --> Result["A date ready for a report or comparison"]
```

| Task                     | Use                                |
| ------------------------ | ---------------------------------- |
| Format an epoch          | `date -u -d @1700000000 +%F`       |
| Select next Monday      | `date -d 2024-06-19 -v+mon +%F`    |
| Parse a custom date     | `date -uj -f "%d/%m/%Y" 29/02/2024 +%F` |
| Show an ISO date         | `date -u +%F`                      |
| Inspect a file timestamp | `date --reference=/report.txt +%F` |
| Explain date interpretation | `date --debug -d "2024-01-05" +%F` |
| Inspect virtual clock precision | `date --resolution` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { dateCommands } from "@poe-platform/safe-bash/commands/date";

shell.use(dateCommands());
const result = await shell.exec("date -u -d @1700000000 +%F");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Long options accept unambiguous abbreviations, such as `--res` and `--da=@0`. Equivalent UTC aliases also allow `--u`; ambiguous prefixes such as `--d` and `--r` are rejected. ISO precision accepts `date`, `hours`, `minutes`, `seconds`, `ns`, and their prefixes; `-I` defaults to `date`. Like GNU coreutils 9.4, `auto` is rejected.

`--debug` writes the input, effective output timezone, resolved epoch and local timestamp, and output format to stderr, leaving normal stdout unchanged. Its diagnostics describe the virtual parser rather than reproducing GNU parser-internal traces. Each file-input record is annotated, including failed records; input and format strings are escaped. Debug diagnostics and normal output share the configured output byte limit.

When `POSIXLY_CORRECT` is set, including an empty value, options must precede the first operand: use `date -d @0 +%s`. Otherwise, options may also follow `+FORMAT`. `--` before operands explicitly ends option parsing.

The virtual `TZ` controls local dates; `-u`, `--utc`, `--uct`, and `--universal` select UTC. GNU `-d` accepts supported epochs, calendar dates, and relative expressions. BSD `-v` adjustments are applied in order and clamp month/year changes to the last valid day. English weekday/month names accept full names or three-letter abbreviations, ignoring case: `-v+mon` selects Monday on or after the input date, `-v-January` selects January on or before it, and unsigned names select within the current week/year. Existing file operands take priority over the numeric `-r` epoch fallback; `--reference` is always file-only. This command formats and interprets dates without changing a host clock.

`LC_ALL`, then `LC_TIME`, then `LANG` select bundled GNU locale names, composite formats, eras (`%E`), and alternative numerals (`%O`). Empty settings are skipped; C, POSIX, and unknown locales use C output. For example, `LC_TIME=fr_FR.UTF-8 date -u -d 2024-01-05 +%A` prints `vendredi`. RFC email output stays in English. Input parsing remains locale-independent.

`%%` emits a percent sign; modified percent directives retain their literal text with GNU padding (`%5%` produces three spaces followed by `%5%`). Exact `%-N` follows the virtual clock resolution, defaulting to three digits for `Date.now()`. For a custom clock, set `clockResolutionNanoseconds` on `dateCommands` or `createDateCommand` to an integer from 1 to 1,000,000,000; the clock callback still returns epoch milliseconds. `--resolution` prints this configured resolution in seconds (by default `0.001000000`) without reading a host clock. It accepts output formats, but cannot be combined with `--date`, `--reference`, file input, or BSD formatted input. `%N` always retains nine digits, and explicit widths keep their requested precision.

With `-j`, short `-f` parses one input operand using an explicit format; without `-j`, `-f` reads dates from a virtual file. Long `--file` always selects file input. File input uses LF-delimited records and parses each record only up to its first NUL byte; the full record still counts toward the input line byte limit. Input formats support `%Y`, `%y`, `%m`, `%b`/`%B`/`%h`, `%d`/`%e`, `%a`/`%A`, `%H`, `%I`, `%M`, `%S`, `%p`, `%z`, `%F`, `%D`/`%x`, `%R`, `%T`/`%X`, `%r`, `%c`, `%n`, `%t`, and `%%`. Names and composite input formats use English/C conventions. Unspecified fields retain the current virtual clock values; invalid dates, unsupported directives, and unconsumed input are rejected.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
