# Pattern matching with work limits

Put explicit work limits around pattern matching used by search and text-processing commands. This engine lets callers configure compilation and matching budgets and cancellation, so a pattern does not get an unlimited allowance merely because the surrounding command has bounded file input.

Safe Bash's grep, rg, sed, awk, and structured queries share its matching and capture machinery. Use it when implementing a command that needs both pattern results and control over the matching work.

```mermaid
flowchart LR
    A["Pattern and subject"]
    B["Budgeted compilation and matching"]
    C["Matches, captures, or replacements"]
    A --> B --> C
```

- GNU grep BRE groups, backreferences, word/space escapes, and position-sensitive anchors and literal stars.
- Unicode literals and UTF-8 byte offsets for supported command profiles, including C.UTF-8 grep case folding, word boundaries, and character classes.
- Query regex flags, Unicode properties with loose category/script aliases and cumulative Unicode 16.0 age ranges (`\p{age=3.0}`), and capture substitutions.
- Streaming existence checks for supported sed/awk patterns.
- Stored-input matching for selected backreference patterns; reverse Emacs searches also accept indexed symbols and byte boundaries through `BreSearchInput`, yielding caller-owned I/O before resuming.
- Python 3.9 filename-pattern compilation through `/python-glob`.

## Use it

Use the relevant Safe Bash commands:

```sh
grep -E "warning|error" application.log
sed "s/draft/final/g" report.txt
```

Internal callers can use `Pattern`, `PatternLimits`, and the streaming or stored matching methods. Check `supportsStreamTest` or `supportsStoredTest` before choosing those paths.

## Behavior and limits

Omitted quotas and `Infinity` disable the corresponding limit. Bound pattern source, nesting depth, compiled instructions, and matching work for untrusted input. The bounded `rg` provider uses the `rust-regex` profile for nonliteral searches, including Unicode classes and nullable repetitions, while retaining UTF-8 byte offsets and caller limits. The `rust-regex` profile supports Rust regex syntax without lookarounds or backreferences; `rust` retains fancy-regex extensions. The `jq-utf16` profile keeps the bounded query syntax but reads pattern literals, classes, and subjects as UTF-16 code units, for callers such as SVGO filename exclusions; `jq` continues to consume Unicode code points. Profiles differ: shell ERE repeated captures follow the recorded Darwin Bash 3.2 behavior, which can differ from GNU Bash. Unicode `BytePattern` subjects require their decoding APIs and are not admitted by the new streaming/stored paths. BRE searches accept an optional `collate` locale (for example, `en_US.UTF-8`) for ranges and single-character equivalence classes. Language collation uses the runtime’s `Intl.Collator`, with lowercase-before-uppercase range ordering to match GNU regex rather than string collation; C/POSIX and C.UTF-8 retain code-point ordering. The matcher does not choose a filesystem.

See [grep](../safe-bash-command-grep/README.md), [rg](../safe-bash-command-rg/README.md), and [sed](../safe-bash-command-sed/README.md).
