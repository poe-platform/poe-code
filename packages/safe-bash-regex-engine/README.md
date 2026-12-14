# Pattern matching with work limits

Search text and evaluate shell patterns using the shared matcher behind Safe Bash’s grep, rg, sed, awk, and structured queries. The engine keeps captures, byte offsets, compilation limits, and cancellation under caller control.

```mermaid
flowchart LR
    A["Pattern and subject"]
    B["Budgeted compilation and matching"]
    C["Matches, captures, or replacements"]
    A --> B --> C
```

- Unicode literals and UTF-8 byte offsets for supported command profiles.
- Query regex flags, Unicode properties, and capture substitutions.
- Streaming existence checks for supported sed/awk patterns.
- Stored-input matching for selected backreference patterns.
- Python 3.9 filename-pattern compilation through `/python-glob`.

## Use it

Use the relevant Safe Bash commands:

```sh
grep -E "warning|error" application.log
sed "s/draft/final/g" report.txt
```

Internal callers can use `Pattern`, `PatternLimits`, and the streaming or stored matching methods. Check `supportsStreamTest` or `supportsStoredTest` before choosing those paths.

## Behavior and limits

Omitted quotas and `Infinity` disable the corresponding limit. Bound pattern source, nesting depth, compiled instructions, and matching work for untrusted input. Profiles differ: shell ERE repeated captures follow the recorded Darwin Bash 3.2 behavior, which can differ from GNU Bash. Unicode `BytePattern` subjects require their decoding APIs and are not admitted by the new streaming/stored paths. The matcher does not choose a filesystem.

See [grep](../safe-bash-command-grep/README.md), [rg](../safe-bash-command-rg/README.md), and [sed](../safe-bash-command-sed/README.md).
