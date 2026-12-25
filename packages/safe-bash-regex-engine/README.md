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
- GNU shell ERE byte captures, including quoted pattern fragments, C/UTF-8 character rules, and retained raw bytes.

## Use it

Use the relevant Safe Bash commands:

```sh
grep -E "warning|error" application.log
sed "s/draft/final/g" report.txt
```

Internal callers can use `Pattern`, `PatternLimits`, and the streaming or stored matching methods. Check `supportsStreamTest` or `supportsStoredTest` before choosing those paths.

For shell captures that must retain the original bytes, compile and match with the
byte ERE API. The compiler owns the supplied fragments before yielding; each
returned capture owns its bytes and its offsets refer to the original subject.

```ts
import { compileEreBytes } from '@poe-platform/safe-bash-regex-engine/ere/syntax';
import { matchEreBytes } from '@poe-platform/safe-bash-regex-engine/ere/matcher';
import { EreLedger } from '@poe-platform/safe-bash-regex-engine/ere/limits';

const ledger = new EreLedger(
  { maxExpansionBytes: 65536, maxExpansionFields: 128 },
  { patternBytes: 4096, subjectBytes: 65536, work: 1000000,
    states: 100000, allocationUnits: 4000000 },
);
const encode = (text: string) => new TextEncoder().encode(text);
const pattern = await compileEreBytes([
  { bytes: encode('('), literal: false },
  { bytes: encode('.'), literal: true },
  { bytes: encode(')'), literal: false },
], ledger, undefined, false, { ranges: true, classes: true, unicode: true });
const result = await matchEreBytes(pattern, encode('é.x'), ledger);
// result.values: [Uint8Array.of(46), Uint8Array.of(46)]
// result.captures: [{ start: 2, end: 3 }, { start: 2, end: 3 }]
```

The byte API follows recorded GNU Bash/glibc capture behavior, including captures
from earlier repetitions and empty optional groups. `unicode: false` selects
single-byte C/POSIX matching. Case-insensitive byte matching follows GNU's simple
uppercase mappings for literals, brackets and backreferences; captures retain
the original bytes. In that mode, POSIX `upper` and `lower` classes match alphabetic
characters, including uncased letters. `unicode: true` selects UTF-8 character handling;
malformed bytes can match literal bytes but do not match character classes or
`.`. NUL input is rejected, as shell strings cannot contain it. Compilation
errors carry byte offsets. Incomplete capture ranges are rejected, including
nested nullable backreferences that cause a buffer overflow in GNU Bash 5.2
with glibc 2.39. Supply the same ledger to compilation and matching;
work and capture quotas accumulate across calls. Both calls accept an optional
`AbortSignal`.

## Behavior and limits

Omitted quotas and `Infinity` disable the corresponding limit. Bound pattern source, nesting depth, compiled instructions, and matching work for untrusted input. The bounded `rg` provider uses the `rust-regex` profile for nonliteral searches, including Unicode classes and nullable repetitions, while retaining UTF-8 byte offsets and caller limits. The `rust-regex` profile supports Rust regex syntax without lookarounds or backreferences; `rust` retains fancy-regex extensions. The `jq-utf16` profile keeps the bounded query syntax but reads pattern literals, classes, and subjects as UTF-16 code units, for callers such as SVGO filename exclusions; `jq` continues to consume Unicode code points. Profiles differ: the string ERE API retains the recorded Darwin Bash 3.2 repeated-capture behavior; the byte ERE API follows GNU Bash. Unicode `BytePattern` subjects require their decoding APIs and are not admitted by the new streaming/stored paths. BRE searches accept an optional `collate` locale (for example, `en_US.UTF-8`) for ranges and single-character equivalence classes. Language collation uses the runtime’s `Intl.Collator`, with lowercase-before-uppercase range ordering to match GNU regex rather than string collation; C/POSIX and C.UTF-8 retain code-point ordering. The matcher does not choose a filesystem.

See [grep](../safe-bash-command-grep/README.md), [rg](../safe-bash-command-rg/README.md), and [sed](../safe-bash-command-sed/README.md).
