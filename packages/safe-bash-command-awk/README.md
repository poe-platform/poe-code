# awk

Turn a text export into the few values or totals your workflow needs. `awk` lets a script extract fields, filter records, and accumulate a report in one small program, so routine log summaries do not need a separate application.

Use it for whitespace-separated measurements, fixed-width records, or simple delimiter-separated data when line filtering alone cannot calculate the answer.

```mermaid
flowchart LR
    Input["Records containing fields and measurements"] --> Action["Select fields and calculate across records"]
    Action --> Result["A focused report or computed total"]
```

| Task              | Use                                              |
| ----------------- | ------------------------------------------------ |
| Select a field    | `awk '{print $1}' /input.txt`                    |
| Set a separator   | `awk -F, '{print $2}' /input.csv`                |
| Calculate a total | `awk '{sum += $1} END {print sum}' /numbers.txt` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { awkCommands } from "@poe-platform/safe-bash/commands/awk";

shell.use(awkCommands());
const result = await shell.exec("awk '{sum += $1} END {print sum}'", {
  stdin: "10 apples\n20 pears\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

`awk` supports nested arrays (`a[1][2]`), comma-separated array keys, `switch`/`case`, indirect user-function calls (`@name(...)`), and `isarray`, `typeof`, and `patsplit`. `@include` reads only virtual files; `@namespace` qualifies names; `@load` accepts only the built-in `ordchr` extension. Native libraries are never loaded. Read-only `FUNCTAB` maps enabled built-in and user function names to themselves; use `name in FUNCTAB` to check membership or iterate its keys. Its entries and enumeration share the configured entry, retained-text, and work limits. Nested entries share the configured array-entry and retained-text limits. `SYMTAB["name"]` reads and updates live global values, including arrays; function parameters remain local. Undefined symbols and deletion from `SYMTAB` are rejected. Symbol traversal shares the array-entry, work, and retained-text limits. `asort(source, destination, order)` and `asorti(source, destination, order)` accept GNU index, value, numeric, string, and type orders or a user comparison function `(index1, value1, index2, value2)`. Set `PROCINFO["sorted_in"]` to the same order for deterministic `for (key in array)` iteration; each loop captures its order when it starts. Comparison functions run within the normal work, recursion, and retained-text limits.

`--version` (`-V`) identifies the portable interpreter and its arithmetic capabilities. `--posix` (`-P`) and `--traditional` (`-c`) disable GNU syntax and functions, use decimal constants and single-character record separators, and leave GNU field/symbol-table variables ordinary. `--lint` (`-L`) warns about GNU extensions and uninitialized variable reads; `--lint=fatal` stops at the first diagnostic, while `--lint=no-ext` and `--lint=invalid` omit extension warnings. Arithmetic is binary64: like GNU builds without MPFR, `--bignum` (`-M`) warns that the option is ignored. It does not enable arbitrary precision.

`-f`, `-i`, and `@include` search the virtual directories in `AWKPATH`, in order, and retry with `.awk` when needed. Empty path components select the working directory; names containing `/` bypass the search. `-f -` reads source from stdin. Program sources share the buffer, instruction, work, and cancellation limits.

`--profile[=FILE]` (`-p`) writes the program with execution counts beside each statement, including zero counts for unexecuted statements; the default file is `awkprof.out`. `--pretty-print[=FILE]` (`-o`) writes replayable program text without executing it. `--dump-variables[=FILE]` (`-d`) writes final values and array sizes, and `--trace` (`-I`) reports executed statement kinds on stderr.

`--debug=FILE` (`-Dfile`) reads a batch debugger script from the virtual filesystem and requires a program supplied with `-f`. Use `list`, `break LINE`, `run`, `print NAME`, `step`, `next`, `continue`, `clear`, `info variables`, `info locals`, `info breakpoints`, and `quit`; GNU single-letter aliases are accepted. `print` inspects a named variable, `list` displays the combined input program, and `clear` removes all breakpoints. A session runs once; reaching the command file's end at a breakpoint stops execution. Interactive terminals, host libraries, debugger expression evaluation, and restarting a finished program are unavailable. Inspection shares execution work, output, buffer, and cancellation limits.

Numeric source constants support hexadecimal (`0x10`) and octal (`010`) notation. `printf` and `sprintf` support hexadecimal floating-point (`%a`/`%A`) and positional fields (`%2$s`, `%3$*1$.*2$f`). Numeric formatting uses the C locale; the grouping flag (`'`) is accepted without inserting separators. Width and precision remain subject to the configured work and text-buffer limits.

Set startup variables with `-v NAME=value`; `-F` selects a field separator. Multi-character `RS` and `FPAT` use extended regular expressions; `FIELDWIDTHS` selects fixed-width byte fields. UTF-8 regex matching counts characters, while string indexes remain byte-oriented. `tolower` and `toupper` use Unicode single-character mappings, preserving characters such as `ß` instead of expanding them. `LC_ALL=C`, `LC_CTYPE=C`, `LANG=C` (in that precedence), their `POSIX` equivalents, and `-b`/`--characters-as-bytes` select ASCII-only conversion. Set `IGNORECASE=1` for case-insensitive matching, comparisons, sorting, and regex field or record splitting; set it back to `0` to restore case sensitivity. Array keys and single-character string separators stay case-sensitive.

`BEGINFILE` and `ENDFILE` run for each input file, including empty files; `ARGIND` is the current file’s `ARGV` index. `RT` holds the exact matched record separator, including for `getline`, and is empty for an unterminated final record.

`>` and `>>` retain the same output file until `close(name)` or command completion, including across renames. Writes remain visible to `system()` and `getline`; `fflush(name)`, `fflush("")`, and `fflush()` flush without closing. `maxGetlineFiles` also bounds live named output files, and `maxRetainedBytes` accounts for their names and bounded output buffers. Adjacent small records share writes when the output budget and backend permit batching; explicit `fflush` still publishes immediately. Staged backends retain per-record publication to preserve accepted prefixes on failure.

`system()` and command pipes invoke registered virtual commands, with stream flushing and cancellation. GNU `print value |& command` and `command |& getline value` share one bidirectional child. Use `close(command, "to")` to send EOF while continuing to read its output, then `close(command, "from")` to close the read side and collect its status. `close(command)` closes both sides. Coprocesses share the open-pipe, work, and retained-data limits. They do not launch a host shell.

`maxProgramInstructions` bounds the combined program from inline text, `-e`, `-f`, and includes before execution. Each statement (including blocks and implicit print), expression (including grouping parentheses), record rule, function definition, function parameter, and switch case consumes one instruction before its children are parsed. For example, `BEGIN { print 1 }` needs three instructions. Lexing, parsing, and array-parameter inference also share the execution work and cancellation budget. Omitted quotas are unbounded; configure the exported text-program options for input, retained data, output, regex, and work limits.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
