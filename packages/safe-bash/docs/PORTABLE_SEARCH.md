# Portable bounded search

`@poe-platform/safe-bash` exports `portableSearchCommands`, an explicit
plugin containing the existing `grep`, `rg`, and `sed` command implementations.
It supports Workerd through the package's conditional exports. Enable other
commands and host capabilities explicitly.

```ts
import {
  Shell, portableSearchCommands, createBoundedRegexProvider,
} from "@poe-platform/safe-bash";
import { printfCommands } from "@poe-platform/safe-bash/commands/printf";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";

const provider = createBoundedRegexProvider();
const fs = createMemoryFuseFileSystem();
const shell = new Shell({ fs })
  .use(printfCommands())
  .use(portableSearchCommands({ provider }));
try {
  await shell.exec("printf 'first\\nsecond\\n' | grep second");
  await shell.exec("printf 'first\\nsecond\\n' | rg -F second");
  await shell.exec("printf 'first\\nsecond\\n' | sed -n '/second/p'");
} finally {
  try { await shell.dispose(); } finally { await fs.destroy(); }
}
```

The package-owned provider removes the need to write a host regex adapter for
the supported profile below. Custom trusted providers remain supported. Creating
a provider is explicit: `portableSearchCommands` requires the supplied provider.

## Package-owned production profile

`createBoundedRegexProvider(options?: BoundedRegexProviderOptions)` is exported
from the Node and Workerd entries. It uses the package's cooperative ERE
interpreter and byte-literal matcher, not native guest `RegExp`, a subprocess, or a Node/browser Worker.
It can run inside a workerd request context without Node compatibility flags.

Literal modes accept **valid non-NUL UTF-8 patterns and subjects**. Grep regex
modes accept ASCII patterns and valid non-NUL UTF-8 subjects. Invalid UTF-8 and embedded NUL in a subject or pattern are
explicitly rejected, including malformed subjects when the pattern list is empty.
Literal matching compares original bytes without normalization or replacement
characters; grep `-i` additionally equates ASCII letter case. Supported results retain original byte
offsets and command output bytes, including BOM bytes.

These are provider admission rules. Normal `rg` binary detection still handles
NUL before provider admission and may report a binary-file match. Use `rg -aF`
to pass text records through unchanged; an embedded NUL then causes an explicit
provider rejection. No command-level binary policy is overridden by this profile.

| Mode | Supported behavior |
| --- | --- |
| `grep -E` | Restricted ASCII ERE patterns over UTF-8 scalars, leftmost-longest matching; optional ASCII `-i` |
| `grep -F` | Valid UTF-8 literal matching; optional ASCII `-i` |
| plain `grep` | BRE literals, `.`, bracket classes, repetition `*`, leading `^`, trailing `$`, escaped groups, intervals, `\\+`, `\\?`, `\\|`, and escaped basic metacharacters; unescaped `+?(){}|` are literal |
| `rg -F` | Case-sensitive valid UTF-8 fixed-string matching |
| plain regex `rg` | Rejected; POSIX ERE spans are not advertised as rg regex semantics |
| `grep -o` | Bounded non-overlapping extraction for the supported fixed/BRE/ERE profiles |
| `grep -i` | ASCII A–Z/a–z equivalence for fixed, BRE and ERE selection and extraction; original output case preserved |
| `rg -o` | Rejected; rg all-match enumeration is not supported |
| Non-ASCII regex patterns, Unicode character classes, Unicode folding, rg case modes, smart case, word matching | Unsupported |
| rg path globs | Rejected, including validation with no candidate rows |

Pattern lists, empty patterns, zero-pattern lists, whole-record selection, and
ordinary selection are supported. The command's filename/output/invert flags
remain command behavior; they do not widen the provider profile. The interpreter
also rejects unsupported ERE syntax explicitly, including backreferences. Its
grammar has a 4,096-node and 64-level ceiling. Descriptor and pattern validation
run even when a batch has no subject rows. Sed continues to use its existing
separate instruction interpreter and limits; this provider does not redefine
sed's dialect.

In plain grep BRE, a backslash can quote `\\`, `.`, `^`, `$`, `[`, `]`, or `*`
outside bracket expressions. For example, `upload\.wikimedia\.org` matches
literal dots, and unescaped `a+b` matches a literal plus. Bracket expressions
interpret their own members, so `[+]` and `[()]` select those literal symbols;
backslash inside a bracket expression remains a literal member. Escaped groups
`\(...\)`, intervals `\{...\}`, escaped extended operators `\+`, `\?`, `\|`,
backreferences and word extensions remain explicitly unsupported. Interior
anchors and leading `*` also remain unsupported. Selecting `grep -E` still gives
extended operators their ERE meaning; this does not change BRE into ERE.

Grep BRE/ERE matching treats each Unicode scalar as one subject character:
`.` matches one scalar, including an emoji; ASCII bracket ranges and named
classes match only their ASCII members, while negated classes can match
non-ASCII scalars. Combining marks remain separate characters. There is no
normalization, Unicode property matching, or locale-dependent classification.
`LC_ALL=C` does not change this profile into byte-wise regex matching. For example,
ordinary `grep -n 'section-title'` can select an HTML line containing `⚽` and
preserves its original UTF-8 bytes; `grep -Eo '.'` on `é😀` emits each scalar
separately. Use `grep -F` for non-ASCII literal patterns.

With grep `-i`, ASCII letter comparisons ignore case. Bracket sets include both
cases before negation, so `[^a]` excludes both `a` and `A`; `[:upper:]` and
`[:lower:]` both include ASCII letters in either case. Non-ASCII scalars remain
distinct: fixed `é` does not match `É`, and `k` does not match the Kelvin sign
`K`. Regex patterns remain ASCII-only. No locale changes this policy, and input
or output is never lowercased. `-i` works independently of `-o`; both use the same
work, allocation, match-count and output limits. Unicode folding is not performed.

The worker protocol is unchanged: grep pattern strings contain raw bytes in
Latin-1 code units and are validated as UTF-8 bytes; rg pattern strings contain
Unicode text and are encoded only after rejecting unpaired UTF-16 surrogates.
Direct provider consumers must not pass Unicode text as grep's byte strings.
For literal selection, grep returns the first matching pattern's first span;
rg returns the earliest span, breaking ties by pattern order. Whole-record
matching compares the complete byte sequence. Ordinary rg mode still rejects
multiline patterns; NUL-delimited records do not permit embedded NUL payloads.

For grep extraction, matches are selected by earliest start, then greatest
length across patterns. Searches continue after the preceding nonempty match,
using offsets into the original record so anchors retain their meaning. Empty
matches select a record but produce no `-o` output; iteration advances by one
valid character after an empty match. Fixed matching preserves UTF-8 byte spans;
BRE/ERE extraction uses the same UTF-8 scalar profile as ordinary selection,
with spans expressed as original byte offsets.
Count, quiet, filename-only, and inverted-selection modes request selection
instead of enumerating ranges when `-o` does not produce extracted output.

### Provider budgets

All provider options are optional. Their defaults are:

| Option | Default | Scope |
| --- | ---: | --- |
| `maxWorkers` | 2 | Live and retiring endpoints across this provider instance |
| `maxPatterns` | 32 | Patterns per request |
| `maxPatternBytes` | 8,192 | Aggregate encoded pattern bytes per request |
| `maxRows` | 128 | Subject rows per request |
| `maxInputBytes` | 65,536 | Aggregate subject bytes per request |
| `maxResultBytes` | 2,048 | Aggregate result-span storage, 16 bytes per retained match |
| `maxMatchesPerLine` | 128 | Retained matches per subject row |
| `maxTotalMatches` | 128 | Retained matches across the request's rows |
| `maxWork` | 2,000,000 | Cumulative validation, encoding and matching work per request |
| `maxAllocationUnits` | 1,000,000 | Cumulative algorithmic allocation accounting per request |
| `maxStates` | 65,536 | Cumulative interpreter states or literal failure-table entries per request |

Options must be positive safe integers. Hard ceilings are 32 workers, 128
patterns, 65,532 pattern bytes, 4,096 rows, 1,048,576 input bytes, 65,536 result
bytes, 100,000 matches per row and per request, 33,554,432 work units,
4,000,000 allocation units, and 65,536 states.
Unknown options and explicit `undefined` values are rejected. To increase a
batch size, increase both its input/row limits and the independent result and
work/storage limits as needed; changing one limit does not widen the others.
Count and result-byte limits apply before retaining each match, including empty
matches used for record selection. These limits are per provider request; command
output and execution limits separately bound work across successive requests.
Request admission also retains its conservative one-span-per-row result reserve,
even for rows that eventually have no match.

The provider rejects overload rather than storing an endpoint-local request
queue. Each endpoint owns at most one request at a time. Its work, state,
allocation, and result limits are independent of the pool's waiting-queue and
deadline limits below. The interpreter shares one ledger across the request's
patterns and rows; budgets do not reset per match. Inputs and intermediate/result
storage are admitted before allocation. Exhausted work/storage budgets fail the
request rather than returning truncated matches.
The literal matcher uses one KMP failure-table entry per encoded pattern byte;
its preprocessing and search are linear per pattern/row. UTF-8 validation,
encoding, table construction and matching charge the same request work budget
and yield cooperatively. Encoded pattern buffers and four-byte failure-table
entries are charged before allocation. No decoded subject or character-to-byte
offset map is allocated.
`maxResultBytes` bounds match-result buffers; error diagnostics have a separate
fixed 512-character ceiling.

These are algorithmic resource bounds, not a JavaScript heap/RSS guarantee or a
hard real-time deadline. Node-oriented `workerOldGenerationMb` and
`workerStackMb` do not turn into portable heap limits. Caller-owned input and
pool copies remain governed by their separate admission limits. Multiple
provider instances have separate budgets.

Termination closes admission, aborts cooperative work, suppresses late replies,
and awaits owned work before releasing endpoint capacity. Repeated termination
returns the same retirement barrier. The pool awaits that barrier on cancellation,
timeout, successful final-session cleanup, and disposal. Consumers need not
implement their own retirement or regex matching adapter.

## Provider authority and containment

The provider is **trusted host code**, not a sandboxed extension. Its name and
TypeScript interface cannot establish that its execution is actually bounded.
No default provider, implicit network connection, Node worker polyfill, or host
process fallback is installed by this plugin.

`BoundedRegexProvider.createWorker(options)` synchronously returns a new owned
`RegexWorker` endpoint. The interface uses event names but requires no Node
EventEmitter: a Map of listener Sets suffices. A browser Worker adapter can wrap
`addEventListener`/`removeEventListener`, unwrap message `event.data`, and map
termination into an awaited ownership barrier. A workerd host can implement it
with a genuinely budgeted cooperative interpreter or an explicitly authorized
independently interruptible execution service. A service adapter must establish
actual remote retirement; aborting fetch alone does not prove that remote work
stopped. Browser Worker availability must not be assumed in workerd.

The provider MUST:

- Keep creation, event subscription, and message submission bounded and
  nonblocking. Emit `{ ready: true }` asynchronously after subscription is possible.
- Never run caller-controlled native `RegExp` on the command event loop. A timer,
  `Promise.race`, heuristic pattern check, or a microtask does not preempt native
  regex execution. Use independently terminable isolation with hard resource
  limits, or an interpreter with enforced work/storage budgets and frequent
  cancellation checkpoints. A cooperative engine must bound work between yields,
  including parsing, encoding, matching, result production, and cleanup.
- Enforce supported regex syntax and semantics explicitly; reject unsupported
  descriptors instead of silently changing their meaning. Compile and validate
  patterns even for requests with no rows. Account for pattern/input bytes,
  intermediate allocations/states/captures, and result storage before allocation.
- Treat the pool's `workerOldGenerationMb` and `workerStackMb` as Node-oriented
  resource policy, not evidence of a portable memory limit. A non-Node provider
  must enforce and document its own equivalent or tighter concrete bounds.
- Deliver exactly one reply for each request, never unsolicited/late messages.
  Do not mutate submitted rows/descriptors. The pool copies retained input before
  submission but this does not authorize mutation of retained provider data.
- Implement idempotent `terminate(): Promise<unknown>`. Close admission, abort
  active computation, observe late rejection, await every admitted cooperative
  job/resource, and settle only after owned computation is quiescent. Even normal
  successful invocations retire their last owned endpoint. Cleanup failure must
  reject rather than falsely claim retirement.
- Implement `on`/`off` for `message`, `error`, `messageerror`, and `exit` without
  throwing. Optional `ref`/`unref` are only liveness hints; they are not required
  in browser/Worker runtimes. Report fatal transport failures using the error or
  exit event, so the pool can retire the failed endpoint.

The pool enforces active-request and startup deadlines, bounded FIFO waiting
queues, input ownership, reply validation, and cancellation. A request deadline
does not include queue waiting. Abort removes queued work without dispatch;
active abort, timeout, malformed replies, and transport failure retire the
endpoint before returning the result. Invocation cleanup is registered before
opening a session. `Shell.dispose()` awaits owned cleanup. These guarantees
depend on truthful, bounded provider methods; the pool cannot forcibly stop
arbitrary host JavaScript or an uncooperative remote service.

## Wire protocol

Public types include `RegexWorkerRequest`, `RegexRequest`, `RegexReply`,
`RegexDescriptor`, `RegexRow`, `RegexMatch`, and the individual grep/search/glob
descriptor types. `RegexWorkerRequest` also describes the shared Node pool's
`expr-match` operation; the portable search plugin never sends that operation.
Providers implementing only this plugin need not implement expression matching.

`postMessage({ id, descriptor, rows })` receives owned arrays. The endpoint replies
with `{ id, results: Float64Array[] }`, one array per row, containing alternating
start/end byte offsets. `{ id, error: string }` reports a pattern/matching error.
`RegexExecutionError` and `RegexExecutionOptions` are public exports.

- `grep` patterns use byte strings: each code unit represents one input byte.
  BRE/ERE, fixed strings, case, whole-line, and word flags are explicit.
- `rg` patterns are Unicode strings. Matching results must map back to original
  byte offsets, including invalid UTF-8. Case mode, fixed, word, whole-line, and
  NUL-record policy are explicit.
- `glob` patterns are Unicode strings. Candidate rows are UTF-16LE path bytes,
  with directory and ancestor flags. Glob results are selection indicators
  encoded as a valid match span, not text regex matches. Empty rows validate
  glob patterns; nonempty batches pair each pattern with its candidate row.
- Rows exclude record delimiters; `terminated` records delimiter provenance.
  `all: false` permits at most one match. `all: true` requests enumeration, with
  command-specific zero-width progression and overlap semantics. Reply validation
  rejects malformed identities, row counts, offsets, and amplification beyond
  one possible match position per byte plus the terminal position.

Provider authors must implement the command's requested dialect, not assume that
one generic JavaScript regex engine has identical grep, rg, and glob semantics.

## Options and budgets

`PortableSearchOptions` has required `provider` and optional:

- `replace` (default false): preflight all three command collisions before any
  registration. Set true only for intentional replacement.
- `regex`: `requestTimeoutMs` 1000, `startupTimeoutMs` 3000, `maxWorkers` 2,
  `maxQueuedRequests` 64, `maxQueuedBytes` 134217728, `idleTimeoutMs` 100,
  `workerOldGenerationMb` 128, `workerStackMb` 4. Grep and rg share this pool.
  Queue limits bound waiting input, not active interpreter memory; the provider
  must enforce active-request bounds as described above.
- `search`: rg's `defaultInput` (auto), `maxOutputBytes` (16777216),
  `maxLineBytes` (1048576), `maxFileBytes` (67108864), and `maxFiles` (100000).
  Replacement and regex-pool options belong at the plugin level, not here.
- `sed`: `maxSteps` (5000000) and `maxBufferBytes` (33554432). Sed uses the existing
  bounded instruction interpreter, not the injected grep/rg transport. Pattern
  parsing/instruction bounds and cooperative command checkpoints remain in force.

Grep also admits at most 1,024 patterns and 33,554,432 cumulative pattern-input
bytes per invocation, across `-e`, `-f` (including stdin), or the positional
pattern. These fixed command ceilings apply to both Node and portable packs,
including `-F`; they are not provider or `search` options. Bytes include LF
separators, UTF-8 encoded argv, and raw pattern-file bytes. An empty file adds
no patterns; an empty argument adds one; a final LF adds no extra pattern.
Admission happens before argument encoding or streamed chunk retention and
before provider dispatch or subject reads. Exceeding a ceiling exits 2 with a
diagnostic, closing the pattern source. This deliberately rejects larger sets
previously accepted by grep; rg's existing 1,024-pattern limit is unchanged.
The byte ceiling reuses the existing 32 MiB buffer limit cumulatively rather
than independently for each pattern file. It is not an RSS bound or a limit on
bytes already allocated by the caller or filesystem provider.

Shell input/output limits and cancellation remain independently applicable;
provider, command, and shell budgets are not one interchangeable global budget.
This feature introduces no environment variables or runtime dependencies.

## Public cooperative ERE primitives

`EreLedger`, `compileEre`, and `matchEre` expose the existing pure asynchronous
ASCII ERE interpreter for provider authors. They never construct a native
RegExp from the submitted pattern. `EreSyntaxError`, `EreUnsupportedError`,
`EreProfileLimitError`, and `EreUsageUnknownError` distinguish failure categories.
Associated `Ere*` types are exported from both entries.

Create a ledger with `{ maxExpansionBytes, maxExpansionFields }`; an optional
second argument can only lower its derived `patternBytes`, `subjectBytes`,
`work`, `states`, `allocationUnits`, `captureBytes`, and `captureSlots` limits.
Compile with `await compileEre(pattern, ledger, signal)`; literal fragments can
be supplied as `{ text, literal }[]`. Match with
`await matchEre(program, subject, ledger, signal)`. A compiled program is bound
to that exact ledger, so swapping ledgers to reset its budget is rejected.
Read `ledger.usage` for cumulative accounting, and use the same signal for every
operation. The interpreter yields after 256 charged work units. Its accounting
is an algorithmic resource bound, not a process RSS or wall-clock hard-real-time
guarantee. Providers still own request admission, reply storage, and retirement.

This is a deliberately restricted ASCII ERE engine with leftmost-longest
matching. It is not a complete grep BRE, Unicode rg, or glob adapter. Do not
advertise those semantics merely because the primitives accept a regex string.

## Production workerd acceptance

Follow `docs/plans/issue-609-production-portable-regex.md` from the repository
root. Its independent fixture in
`tests/integration/production-portable-search-workerd/` imports the actual
package-owned factory from installed browser artifacts. It does not copy the
provider or replace matching. Run it first against the local candidate, then
against exact installed registry versions after publication. Require the
`PRODUCTION_PORTABLE_SEARCH_WORKERD_PASS` marker, all byte/profile/budget and
cleanup assertions, and a successful workerd exit without Node compatibility
flags. Retain module-graph and artifact identity evidence for each run.

Also follow `docs/plans/issue-611-utf8-literal-search.md` for the separate
`tests/integration/utf8-literal-search-workerd/` fixture. Require its
`UTF8_LITERAL_SEARCH_WORKERD_PASS` marker and native workerd test success against
the candidate and exact registry versions. This covers UTF-8 byte spans,
malformed-input admission, command binary policy, budgets, and awaited retirement;
it does not replace the original ASCII/regex acceptance.

## Provider-seam workerd acceptance

Follow `docs/plans/portable-search-workerd-acceptance.md` from the repository root.
Build and package normally, install the three resulting safe packages in a
separate consumer directory, bundle only their public installed imports under
workerd/worker/browser conditions, inspect the module graph, then execute
`workerd test` without Node compatibility flags. Require the explicit assertion
marker, and retain the temporary bundle/config and package identity evidence.

The acceptance adapter in `tests/integration/portable-search-workerd/provider.mjs`
uses the real public ERE interpreter with pattern/input/work/storage limits and
awaited cancellation. It is **test-only**, accepts one case-sensitive ASCII
pattern, supports selection rather than all-match enumeration, and rejects
unsupported flags/BRE extensions/globs. It proves public provider integration,
real matching, adversarial work limits, request deadlines, active cancellation,
dispose barriers, recovery, and command output/step budgets in workerd. It does
not qualify a full Unicode/glob provider or a deployed Cloudflare service. The
Node-backed focused tests separately cover the unchanged production matcher.
