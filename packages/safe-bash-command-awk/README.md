# awk

Use `awk --help` (or `awk -h`) for command usage.

Set startup variables with `-v NAME=value` or `--assign NAME=value`. Assignments
and `-F` field separators take effect in command-line order, before `BEGIN` runs.
`NR` and `FNR` use signed 64-bit record counts and shared Rust assignment conversion.
Fractional assignments truncate toward zero; record counts keep advancing above `2^53`.

Run `awk` against an injected virtual filesystem with portable byte streams. Regular expressions count UTF-8 characters by default and in UTF-8 locales; C/POSIX locales retain byte matching. Use `-b` or `--characters-as-bytes` to force byte matching. String indexes and other string operations remain byte-oriented.

Set `RS` to a multi-character extended regular expression to split records, for example `RS="::"` or `RS="[,:]"`. Regex separators ignore empty matches and buffer the remaining input to EOF, subject to buffer and retention limits. Single-byte separators and paragraph mode (`RS=""`) read incrementally.

Set `FPAT` to an extended regular expression to match field contents, for example
`FPAT="[^,]+"`. Matches become fields; assigning `FS` switches back to separator
splitting. Assigning either variable affects subsequent records and `$0`
reassignment, while `split()` continues to use `FS` by default.

Set `FIELDWIDTHS="2 3 1"` to read fixed-width byte columns, preserving spaces within
fields. Widths may include `skip:width` entries and a final `*` for the remainder.
Width parsing and field boundaries use shared Rust code in native and WebAssembly runtimes.
Assigning `FS` or `FPAT` switches splitting modes; `split()` still uses `FS`.

Transform text with `gensub`, sort arrays with `asort` and `asorti`, format epoch
timestamps with `strftime` and `mktime`, and use GNU-style bitwise functions.
String escapes, numeric conversion, arithmetic, bitwise functions, and numeric
format parsing and rendering use shared Rust code in native and WebAssembly runtimes. Floating-point `printf`
and `sprintf` formats support ties-to-even rounding and precision above 100 digits.
Integer formats preserve full signed values and use 64-bit unsigned conversion;
numeric formats accept the `h`, `l`, and `L` length modifiers.
Default integer output preserves every digit, including values above `1e21`, independently of `OFMT` and `CONVFMT`.
Command pipes (`command | getline` and `print ... | command`) run through the
virtual shell, with bounded streams and `close(command)` support.
`system(command)` runs a virtual shell command, inherits stdin/stdout/stderr, and
returns its exit status after flushing pending awk output.
Use `fflush()`, `fflush("")`, or `fflush("/dev/stdout")` to publish pending stdout.
Output also flushes before awaiting another input chunk. `fflush(filename)` returns
`0` for an open output and `-1` for an unknown output without closing it.
`getline` preserves the target value at end of input. Array indexes and field
targets are evaluated once before reading, including when the read reaches EOF.

```ts
import { createAwkCommand, awkCommands } from "@poe-platform/safe-bash/commands/awk";

const command = createAwkCommand();
const plugin = awkCommands();
```

Use the command with a `CommandContext`, or install the plugin in a Safe Bash shell. `createAwkCommands()` returns the command definitions without registering them. Limits are optional; omitted quotas are unbounded. Set finite limits for untrusted input.
