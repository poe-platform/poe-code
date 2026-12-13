# Optional extended read: experimental leaf contract

## Delivery boundary

This is an excluded, explicitly opt-in source leaf. Its
factory is `readExtension(options?: ReadExtensionOptions): ShellExtension`, exported with
`ReadExtensionOptions` from the local `src/optional.ts` entry. The explicit
`build:optional` route emits that entry; the default package still excludes the
entry and this implementation. This is not a published optional package export.
The factory
uses the canonical `commandRuntimeIdentity` and declares one ordinary builtin,
`read`, with `replace: true`. It does not register commands, change defaults, access host files, launch
host processes, or use ambient environment variables.

The frozen bridge now admits explicit replacement. Actual source Shell tests
install the unmodified factory and exercise `read`, `builtin read`, and
`command read`; removing the replacement flag still rejects the collision.
Earlier untimed integration tests retain their test-only `read_probe` alias and
remain distinct from these installation tests. Compiled public-host tests use
the actual `read` name through inline source and VFS `bash`/`sh` scripts. They
also cover default isolation, factory identity, explicit array composition,
retained descriptor aliases, device readiness and raw bytes. Local compiled
consumer evidence is not a packed or released artifact qualification.

Timed behavior now executes through the canonical borrowed cursor. Unknown
readiness produces an explicit diagnostic without consumption or assignment;
unknown provenance still refuses a positive timed read in the core primitive.
The leaf never simulates timing, turns unknown readiness into EOF, races an opaque
read against a local timer, inspects a source, or creates a separate cursor.
Owning-source construction and descriptor observation remain generic core
contracts, not private leaf adapters. Unenrolled external streams remain unknown;
the leaf never infers regular/pollable provenance itself.

## Implemented leaf behavior

- Ordinary REPLY/scalar assignment and `-a`, `-u`, `-r`, `-d`, `-n`, `-N`, `-t`.
  Attached arguments, grouped flags, `--`, repeated option processing, and the
  sticky exact-count behavior following `-N` are covered. The requested count
  and descriptor are admitted as nonnegative signed-32-bit decimal integers;
  leading/trailing C whitespace (SP/TAB/LF/CR/VT/FF) and a sign are accepted.
  This follows the primary GNU Bash 5.3 profile, not the historical 5.2
  trailing-whitespace rejection. Non-ASCII
  whitespace is not silently accepted through JavaScript's broader trim rules.
- Canonical owned `ShellValue` records and IFS values are used directly. Invalid
  UTF-8 fields remain distinct. Delimiters select the original first argument
  byte, including attached invalid UTF-8 arguments. No byte payload is rebuilt
  from replacement-character display strings.
- Except for exact-count and zero-timeout modes, the separator value is captured
  before borrowing input or awaiting input readiness. Replacing scalar IFS while
  input is pending does not change that invocation's field splitting. The generic
  binding getter retains raw values in the invocation allocation scope; this
  leaf adds neither a separate byte copy nor an unaccounted snapshot owner.
- Diagnostic operands retain their original `ShellValue`, including scalar/array
  names, invalid option bytes, and separated/attached numeric arguments. Attached
  byte arguments are sliced by byte offset; decoding is used only for validation
  and valid binding lookup. `concatShellValues` supplies the generic
  `diagnostic(ShellValue)` path, preserving its prefix, allocation/output budgets,
  awaited sink write, cancellation, and invocation cleanup. There is no private
  stderr bypass for operand diagnostics.
- Default REPLY retains leading/trailing whitespace. Named fields use the shared
  read record's escaped-byte-aware IFS splitting, including empty nonwhitespace
  fields and last-name remainder handling. Exact count disables IFS splitting.
  Ordinary NUL removal and backslash continuation remain the canonical input
  primitive's read semantics, not mapfile's raw-record truncation semantics.
- `-a` consumes the record, then validates/adopts/clears the target, including
  empty EOF. It uses the generic `bindings.openIndexed(name,
  { clear: true })`, then publishes each field with `set`. Exported scalar
  promotion now passes the source integration test. The earlier one-shot
  transaction implementation refused exported targets; that refusal is superseded,
  not a preserved supported profile. The shared API supplies indexed ownership
  and publication rather than private leaf array state.
- Associative targets consume the input record, then fail with status 1 and
  `read: NAME: not an indexed array`, preserving their type and cells.
- Readonly arrays preserve existing cells but consume the input record before
  reporting failure. Invalid array names are diagnosed after consumption; an
  invalid first scalar operand is diagnosed before consumption even with `-a`.
  Later scalar-name failures preserve preceding assignments. Readonly default
  REPLY and non-final scalar assignment return status 2; a readonly sole/final
  scalar or indexed target returns status 1. These distinctions follow the
  primary reference rather than globally mapping readonly failures to one code.
- `-u` validates each supplied descriptor in option order through the generic
  borrow API. Invalid earlier descriptors are not masked by a later `-u0`.
  Reads share cursor position with aliases and later reads. Releasing a borrow
  does not close the underlying descriptor. Unenrolled providers remain refused
  by core rather than gaining a private fallback cursor.
- Complete delimiter/count reads return zero. EOF still assigns partial input
  and returns one. Timeout assigns partial/empty scalar, REPLY, or indexed values
  and returns the qualified profile status 142; later assignment failure may
  replace it with status 1. Invalid options/missing option arguments return two with the
  measured Bash usage line; measured numeric/name/descriptor failures return one.

The recognized terminal-related `-E/-e/-s/-p/-i` options are refused by default,
except when explicit zero-timeout readiness bypasses terminal and assignment work.
The extension context offers no terminal/readline/echo-control capability.
An explicit trusted-host `readExtension({ nonTerminalInput: true })` declaration
asserts that every input descriptor used through that factory is nonterminal.
Only in that declared profile are these options ignored, matching native
nonterminal behavior. The declaration is captured at factory creation and does
not inspect a source, infer endpoint state from readiness, or grant input
deadline/provenance capabilities. Do not supply it for mixed or terminal inputs.
False/omitted declarations retain refusal; TTY editing, echo changes and prompts
remain unsupported. There is no host-terminal fallback or default mount/change.

TMOUT
supplies a positive default deadline only when no `-t` was supplied and count is
not zero. Invalid, converted negative, zero, or empty TMOUT disables that default, without turning
an ordinary read into a readiness query. Explicit `-t` overrides TMOUT, including
explicit zero; the last valid repeated `-t` wins, but an earlier invalid option
is not repaired by a later option. Fractional conversion retains six digits and
seventh-digit rounding: an explicit negative converted fraction is rejected,
while a negative fraction rounded to zero remains zero. Full help output,
arithmetic/subscript assignment destinations, terminal prompts/editing/signals,
arbitrary locale coverage, special variable attributes, and complete native
diagnostic precedence remain open. Do not present this list as full Bash read
coverage or reduce the original requested scope to these implemented cases.

Independent review also confirms that `read -a IFS` consumes the record but
fails at the shared control-binding restriction instead of publishing Bash's
indexed IFS value. Removing only that restriction would leave scalar-only IFS
consumers incorrect. Effective indexed IFS lookup, splitting/joining and scope
restoration require shared-runtime work; this remains a required behavior gap,
not an accepted parity exception.

Further pinned Bash5.3 controls expose corrupted joining bytes when IFS is
indexed. Native source inspection identifies a cached pointer to freed scalar
storage after read-array conversion, and raw array storage used by other IFS
cache refresh paths. These are source-backed apparent native defects, not a
sanitizer result or a portable deterministic contract. Neither element-zero nor
retained-scalar effective separators match all captured output. The twenty
bounded observations at `/tmp/read-ifs-native-IIjORg` remain separate from product
acceptance; selecting an effective indexed-IFS policy is unresolved. The scalar
separator timing repair does not select such a policy or admit indexed IFS.

## Resource and error ownership

Invocation cleanup is registered before input or indexed-writer acquisition.
The operation is stored in an explicit holder and started in a microtask after
registration, so synchronous early cleanup neither touches an uninitialized
binding nor admits input. Close blocks further leaf operations, waits for admitted
work, and closes the writer, releases the owned record, and releases all borrowed
inputs. Its completion is idempotent. A record returned after close started is
released without assigning its value.

The leaf uses shared input/value/array budgets; it does not introduce a separate
unbounded byte collector. Each writer operation is awaited. New assignments stop
after cancellation/close, but cancellation cannot undo already published fields.
Read failure, including false/zero/empty/undefined reasons, outranks subsequent
release failures. Root cancellation retains its exact reason and precedence.
All releases are attempted. Only an invocation-local symbol represents an already
successfully diagnosed bad descriptor; an arbitrary provider object with a
similarly named property cannot be mistaken for a status.

## Canonical timed-borrow dependency

The current frozen core bridge supplies this contract. The leaf consumes read
and readiness; raw record remains available to other consumers and is not used
as a substitute for read's byte/escape semantics:

```ts
interface ShellInputBorrow {
  readonly stdinIsDefault?: boolean;
  read(
    raw: boolean,
    options?: Pick<ReadLineOptions, "count" | "delimiter" | "exact" | "timeoutMs">
  ): Promise<ReadLine>;
  record(options?: RawRecordOptions): Promise<RawRecord>;
  readiness(): InputReadiness;
  release(): Promise<void>;
}
```

This supersedes the earlier optional-capability proposal. The implemented bridge
requires these methods and forwards/validates timeoutMs rather than discarding it.
The leaf requires the matching runtime identity and this bridge revision; merely
adding a TypeScript field to an older runtime is not a supported integration.

The existing internal `ShellInput` already has a cursor-owned clock, readiness,
positive `timeoutMs`, and `ReadLine.reason` values including timeout. The bridge
forwards through the same invocation admission/drain mechanism, with no byte-count
charge for the readiness query. It preserves descriptor aliases, pending pulls, partial owned
records, root cancellation, and deadlines that include queue wait. Regular-file
provenance ignores the timeout; unknown provenance must refuse. Do not infer
regular/stream provenance from a path or from `stdinIsDefault`.

For `-t0`, the leaf does not start a producer pull or call consuming `read`. Ready and EOF are
readable in the pinned native profile; blocked fails and unknown needs an explicit
unsupported diagnostic. Names and arrays must remain unchanged, including invalid
names, because the zero-timeout readiness check precedes assignment validation.
Positive timeouts assign partial values, preserve the subsequent unread input,
and return the selected reference timeout status unless a later assignment error
changes it. The current native Darwin profile measures 142; this is not
permission to synthesize a real OS signal or infer another host's signal table.

Runtime source construction also needs truthful enrollment of regular files,
pipes, and explicitly supplied input hosts. Exposing a method while all actual
sources retain unknown provenance would not complete `-t` integration. The leaf
must not access runtime-private state or attach its own replacement clock/poll.

Explicit `-t0` readiness precedes name/readonly checks and `-n0/-N0` assignment.
Positive deadlines and TMOUT are not forwarded for zero-count operations: those
assign/clear immediately without a producer pull or timer. Explicit `-u` errors
are diagnosed during option parsing even with `-t0`; closed implicit stdin causes
readiness failure without assignment/diagnostic. Closed zero-count input still
assigns empty and returns one, matching the measured native profile.

Replacement is authorized through the frozen bridge, not a core edit in this
leaf. Collision rejection remains the default when replace is omitted/false.

## Recorded Bash 5.3 references

The tests target recorded GNU Bash 5.3.0 behavior on Darwin in the C locale.
`tests/shell/extensions/read/primary-reference.json` stores exact arguments,
input and control bytes, status, stdout and stderr. The helper selects the record
for the requested program and input; tests execute Safe Bash and compare its
result with those bytes. No native executable or recording environment is needed.

Unicode comparisons explicitly use `LC_ALL=C`. Nonterminal cases supply owned
byte input or virtual files with the nonterminal declaration. Timed tests use
controlled input and retain the recorded release protocol; they do not infer
terminal or FIFO behavior from Node's standard streams.
