# Durable Safe Bash core

Pause a shell script before a command, save its progress, and continue in a fresh
interpreter without repeating commands completed in that checkpoint.

This experimental package uses explicit AST frames. It is independent of the
existing Safe Bash interpreter and is not selected by existing Safe Bash users.

`trap 'handler' ERR` pauses before entering the handler and retains the failing
status across recovery. `set -E` (or `set -o errtrace`) inherits the handler into
functions, substitutions and child shells. Tested conditions and pipeline
status follow Bash's error-handling rules.

`trap 'handler' DEBUG` pauses before simple commands, conditional and arithmetic
commands, loop headers and case selection. `set -T` and function trace attributes
control inheritance. Pipeline stage hooks run in the parent before each launch;
restoring a checkpoint retains completed hooks and pending loop transfers.
`BASH_COMMAND` retains the unexpanded command spelling across pauses, child scopes
and traps. Local bindings can shadow it; exported values retain the last read or
assignment. With `shopt -s extdebug`, a nonzero DEBUG result skips the observed
command before expansion or redirection; result `2` returns from a function or
sourced input. Skipped pipeline stages release their endpoints so blocked
writers can finish. The decision takes effect after the `trap-leave` checkpoint.
`declare -F name` includes the definition line and source when extdebug is on.
`BASH_ARGC` and `BASH_ARGV` retain argument-stack values through function/source
calls, option changes, and recovery, including their lazy initial capture.
Assigning `BASH_ARGV0` changes `$0` in the current shell. Local shadows, child
shells, array conversion and raw bytes preserve Bash's binding behavior across
pauses. A pending `getopts` diagnostic retains the name selected when it scanned
the option, even if a signal handler changes `$0` before it finishes.
Seed `RANDOM` for a repeatable sequence. Pausing and restoring continue from the
next draw, including expansions, arithmetic, local bindings and signal handlers.
Child shells keep independent generators; their draws do not advance the parent.
`SRANDOM` reads an unsigned 32-bit value from the host cryptographic generator.
Assignments do not seed it. A value already sampled by an expansion survives
pausing and recovery; later reads draw fresh values. Cached exported values,
local shadows and integer attributes also survive recovery.
`SECONDS` keeps its wall-clock origin across pauses and process restarts.
Assigning it sets the current shell's elapsed-time value; child-shell assignments
leave the parent timer intact. Expansions retain the value they already sampled.
`EPOCHSECONDS` reads the host wall clock; `EPOCHREALTIME` reads the host
high-resolution epoch clock and formats six fractional digits. Assignments do
not change either clock. Paused expansions and cached exports keep their sampled
values across recovery.

`trap 'handler' RETURN` runs when a function or sourced input returns. `set -T`
(or `set -o functrace`) inherits it into functions and child shells. Handler
steps, explicit return codes and function-local values survive checkpoints;
restoring after the handler keeps its completed effects. `declare -ft name`
enables inheritance for one function; `declare -f +t name` removes that
attribute. Redefining a function preserves its existing attributes.
Variable `declare -t` attributes also survive checkpoints, local scope changes
and global writes; `declare +t` removes them.

```text
failed command → trap-enter → handler steps → trap-leave → completion
                     └──── snapshot / restore ────┘
```

Backslash-newline continuations work in names, compound keywords, operators and
expansions. Checkpoints and event offsets retain the original source text, and
quoted here-document bodies keep their literal contents. A substitution-shaped
here-document delimiter remains literal and never runs a command.

| Available now | Behavior |
| --- | --- |
| `step()` | Stop before commands, invocation launch, queued I/O, completion, or at the end |
| `run()`, `pause()`, `resume()` | Run continuously and acknowledge pauses at safe boundaries |
| `snapshot()`, `DurableExecution.restore()` | Save JSON and restore with the same source and new host capabilities |
| Shell syntax | Simple commands, nested groups, `for`/`select`/`while`/`until` loops, `if`/`elif`/`else`, scalar assignments and `+=`, single/double/ANSI-C quotes, escapes, variables, `$?`, `;`, `&&`, `\|\|`, `!` |
| Failure handling | `ERR` handlers, `set -e`, `set -u`, and `set -E` preserve failure handling and inherited traps through pauses and EXIT cleanup |
| Control flow | `:` succeeds after expanding arguments and applying redirections; `break [n]`, `continue [n]`, and `exit [status]` save unwind progress |
| Case selection | `case` saves its subject, lazy pattern progress and selected branch; supports `;;`, `;&`, and `;;&` |
| Conditional commands | `[[ … ]]` saves lazy boolean branches, quoted string/pattern/regex operands, exact captures, arithmetic assignments and filesystem test results |
| Option parsing | `getopts` retains clustered-option progress, `OPTARG` publication and scoped `OPTIND` resets, with explicit or positional arguments |
| Command lookup | `command` and `builtin` bypass functions; `command -v/-V` and `type [-afptP]` describe available commands with a saved operand cursor |
| Builtin availability | `enable [-anps]` changes or lists builtin availability, pausing before each change or output row; disabled names fall back to registered commands |
| Functions | Compound bodies (groups, subshells, conditions, loops, `case`, arithmetic), definition redirections, recursive calls, `local`, `return`, `shift`, `set --`, `$1`…`${10}`, `$#`, `$@`, and `$*` |
| Brace expansion | Nested alternatives, Cartesian products and signed/padded ranges select one word at a time; `set +B` disables them |
| Word splitting | Unquoted expansions use `IFS`, retaining empty fields, quoted boundaries and positional joins across checkpoints |
| Pattern replacement | First, global, prefix and suffix replacements save both operands, nested effects and quoted `&` literals |
| Parameter transforms | `@Q` shell quoting, `@E` escape decoding, `@U`/`@u` uppercase, `@L` lowercase and `@a` attributes retain selected input before transformation |
| Case conversion | `^`, `^^`, `,` and `,,` select the first or every character with a shell pattern and preserve simple Unicode mappings |
| Pathname expansion | `*`, `?` and bracket patterns retain directory listings and traversal progress; `set -f` disables pathname expansion |
| Shell options | `shopt` changes and queries `nocasematch`, `nullglob`, `failglob`, `dotglob`, `globskipdots`, `globstar`, `nocaseglob` and `extglob`; `-o` addresses the implemented `set` options, with saved per-option progress |
| Environment | Variable and function exports, export removal, and `unset [-v|-f]` preserve values and attributes across checkpoints; `BASH_SUBSHELL` retains mutable child depth, local shadowing and exported values |
| Working directory | `cd [-L|-P] [directory]`, `HOME`, `OLDPWD`, and `CDPATH` control relative commands and redirections; `set -P` makes physical resolution the default |
| Tilde prefixes | `~`, `~+`, `~-` and numbered directory-stack references expand from the shell environment, preserving quoting and assignment positions |
| Parameter expansion | Defaults, alternatives, assignments, errors, lengths, scalar/positional slices, variable names and prefix/suffix removal retain nested progress |
| Timing | `time` and `time -p` retain pipeline start, elapsed duration and report progress; `TIMEFORMAT` controls the report |
| Arithmetic | `$((…))`, `((…))`, `let` and arithmetic `for` loops save expression progress, recursive variable evaluation and pending integer assignments |
| Process substitution | `<(producer)` and `>(consumer)` stream through concurrent tasks, retain descriptor lifetimes and preserve `$!` completion receipts |
| Command substitution | Nested `$(…)` and backticks, saved partial words, isolated shell variables, and bounded byte capture |
| Subshells | `( … )` isolates shell state while sharing output and filesystem effects |
| Pipelines | `a \| b` and `a \|& b` stream through bounded pipes with scheduled AST frames, backpressure, optional current-shell final stages (`lastpipe`), pipefail and per-stage `PIPESTATUS` |
| Coprocesses | `coproc [name] command` uses two bounded streaming pipes; startup, descriptor-array updates, PID publication and cleanup can pause and resume |
| Background jobs | `&`, `$!`, `jobs [-lnprs] [-x command] [jobspec…]`, `bg [jobspec…]`, `fg [jobspec]`, and `wait [-fn] [-p variable] [id…]` keep child state, completion receipts and pending waits through checkpoints |
| Evaluated source | `eval [--] args…` saves dynamic source and its active AST frames |
| Sourced input | `source file [args…]`, `. file [args…]` and `source <(producer)` read to EOF before execution and retain buffered bytes, input units, arguments and return targets across snapshots |
| Exit handlers | `trap action EXIT` runs a checkpointable handler once when its shell exits |
| Host signals | `deliverSignal()` queues named signals with checkpointable handlers or default termination |
| Creation permissions | `umask` retains octal/symbolic masks for redirections, commands and child shell scopes |
| Record arrays | `mapfile` / `readarray` retain record bytes, skip/count/origin progress and callback AST frames |
| Formatted output | Official `printf` commands retain format/argument cursors, byte counts, `-v` captures, `%n` assignments, destination subscripts and configured limits across checkpoints |
| Line input | `read [-r] [-u fd] [-d delimiter] [-n count|-N count] [-t seconds] [names…]` saves partial input, deadlines and pending assignments |
| Here-strings | `<<<word` expands one input string, appends a newline, and retains its shared read cursor |
| Here-documents | `<<` and `<<-` retain lazy body expansion, quoted delimiters and shared input cursors |
| Redirections | `<`, `>`, `>|`, `>>`, `<>`, `<&`, `>&`, descriptor moves and closing, and scopes on groups, loops, branches, and function calls |
| Limits | Cumulative command/iteration counts, input/output bytes, pattern/arithmetic work, retained pipeline/document/read bytes, syntax depth, and active call depth survive restoration |

```ts
import { CommandRegistry, DurableExecution } from "@poe-platform/safe-bash-core-durable";

// Supply a SafeFS filesystem and commands from one compatible Contracts runtime.
const commands = new CommandRegistry([
  { name: "save", execute: async context => {
    await saveRecord(context.args[0]);
    return { exitCode: 0 };
  } },
]);
const source = "save first; save second";
const execution = new DurableExecution(source, { commands, fs });

await execution.step(); // before-command: first has not run
await execution.step(); // before-dispatch: arguments are available
while ((await execution.step()).kind !== "after-command") {}
const checkpoint = execution.snapshot();

// Persist checkpoint using your storage. Restore with the same filesystem state.
const restored = DurableExecution.restore(source, checkpoint, { commands, fs });
const result = await restored.run(); // Only second runs.
console.log(result.exitCode, result.stdout, result.stderr);
```

Official `printf` commands expose `before-printf-format` and
`before-printf-assignment` checkpoints. `printf -v` captures output within
`maxReadBytes`; `%n` saves its byte count before resolving the destination.
Array subscripts and integer assignments use the same resumable frames as
other shell writes. Captured locale and time-zone values retain their original
bytes through signals and recovery, including values outside UTF-8. Custom
registered `printf` handlers retain their own
execution behavior. Restore requires an official formatter whose configured
limits admit the saved limits; raising host limits never raises saved limits.

Pass `stdin` as text or a `Uint8Array` to supply command input. The execution
copies it at creation. Snapshots retain the bytes and shared cursor, so restored
commands consume the remaining input even if a different `stdin` is supplied to
`restore()`. Descriptor copies share that cursor. Background jobs inherit input
with monitor mode enabled; otherwise their default input is empty. `maxInputBytes`
counts bytes delivered to every reader, including each pipeline stage.

Registered commands can open `/dev/stdin`, `/dev/stdout`, `/dev/stderr` and
`/dev/fd/N` through `context.fs`. These paths expose the invocation's inherited
descriptors. Pipe reads and writes use the same bounded scheduler and I/O
boundaries as `context.stdin` and `context.stdout`; read sizes, partial writes
and pending requests survive checkpoints. An early reader exit releases blocked
writers with `EPIPE`. Cancelling one filesystem operation retires its remaining
request without cancelling the entire command.

```text
command opens /dev/fd/N → queued I/O → pause / snapshot → resume → bounded pipe
```

Opening a regular-file descriptor acquires an independent handle to the retained
inode, even after its original pathname is renamed or replaced. Commands can
compare these descriptors with ordinary paths and hard links using `sameInode`;
comparisons retain the opened file identity across restore without reopening it.
Host-supplied descriptors also appear in command directory listings. Each lookup
retains its selected host endpoint, so rebinding the descriptor number does not
change an endpoint already selected by the command. External commands do not
inherit the shell's temporary redirection backups.
Shell redirections resolve these same descriptor paths: `read value </dev/fd/3` and
`command >/dev/stdout` retain their selected stream across checkpoints. Normalized,
relative and symlinked descriptor paths use the same routing, including raw byte
aliases. Temporary namespace lookups close before the completed boundary. Regular
file opens preserve truncation, append and `noclobber` behavior; pipe aliases
continue through the scheduler with backpressure. Command cleanup
releases its handles while leaving the host's filesystem available. Fresh-process
recovery still requires an explicit continuation for host command code; filesystem
access does not make arbitrary JavaScript execution serializable.

Coprocesses let a script exchange requests and responses with a concurrent shell
command. They use the same bounded pipe scheduler as pipelines:

```text
parent -- name[1] --> child stdin
parent <-- name[0] -- child stdout
```

```bash
coproc worker { read -r request; printf 'reply:%s\n' "$request"; read -r finish; }
pid=$worker_PID
printf 'hello\n' >&"${worker[1]}"
read -r response <&"${worker[0]}"
printf '%s\n' "$response"
printf 'done\n' >&"${worker[1]}"
wait "$pid"
```

The final read keeps the coprocess available until the parent finishes the
exchange. For output that must remain readable after the child exits, duplicate
its read descriptor first (`exec 3<&"${worker[0]}"`). Bash closes the original
slots and removes the array/PID binding when it observes completion; explicit
duplicates remain open until you close them. Subshells inherit explicit
duplicates. Their close-on-exec flags propagate when duplicated to another
descriptor above 2, so external commands receive them through stdin, stdout or
stderr redirection. Command substitutions also retain the original
slots for shell builtins.
Foreground external commands can duplicate an original slot in their own
redirections, such as `head -n 1 <&"${worker[0]}"`. The command receives the
redirected input or output; the original coprocess slots close before invocation.
An explicit replacement, such as `cat /dev/fd/63 63<<<replacement`, remains
available to that command. Reusing an original coprocess endpoint in the slot
does not make it inheritable.

When a process substitution finishes with an external command, it releases
excluded inherited pipe endpoints at `before-pipe-close` before invocation.
This lets connected readers observe EOF after the other writers close.
Nested input/output process substitutions retain the endpoints used by the
command while excluded inherited writers close. Replacement is selected before
DEBUG runs; later shell commands and existing EXIT, ERR or signal handlers keep
their leases. A final external command after a subshell prelude follows the same
release rule when it has no redirections of its own and the subshell owns the
remaining task. Outer negation on a standalone background subshell preserves
this release; inner negation retains the shell needed to invert its status.
A terminal function retains the replacement decision selected at entry, even
when its body later installs handlers. Its final external command replaces the
process shell; RETURN and EXIT handlers from that shell do not run.

`before-coprocess` pauses before allocation and launch. `before-coprocess-array`
covers array creation and each descriptor element; `before-coprocess-pid`
precedes PID publication. `before-coprocess-cleanup` precedes automatic descriptor
and variable removal. Snapshots preserve startup progress, both pipe buffers,
child frames and cleanup ownership. Trapped signals wait until publication or
cleanup finishes; termination signals can still unwind those frames. PID
namerefs may expand command substitutions without changing the created child's
virtual identity. A second coprocess follows Bash's warning
and replacement behavior: the new coprocess takes over automatic cleanup, while
the previous descriptors and variables remain available for explicit management.

Process substitutions expose a descriptor filename to the consuming command.
The producer and consumer run concurrently, including when pipe capacity is one
byte. Closing a reader releases a blocked writer with SIGPIPE. Temporary
filenames remain valid through the consuming function or loop; persistent `exec`
aliases keep their endpoint alive until the final reference closes.

```bash
compare <(generate first) <(generate second)
produce > >(consume)
exec {input}< <(produce)
read -r -u"$input" line
exec {input}<&-
wait "$!"
```

`before-process-substitution` pauses before creating the child;
`process-substitution-started` identifies its task and descriptor.
`before-process-release`, `process-substitution-leave` and `before-pipe-close`
cover cleanup. `$!` can be passed explicitly to `wait`; process substitutions
remain hidden from `jobs` and `wait -n`. Snapshots retain partial pipe contents,
child AST frames and endpoint ownership. Host commands inside either task use
the same explicit invocation recovery as ordinary pipeline commands.

Regular sourced files follow Bash's NUL removal and binary-file detection.
Checkpoints retain the original file bytes and event offsets, including bytes
ignored by parsing. Binary rejection returns status 126 after the RETURN trap
has run with the source's arguments and temporary bindings.

`source <(producer)` and `source /dev/stdin` read to EOF before executing
sourced commands, matching Bash. Reads remain pausable while the producer is
running. `source` follows normalized, relative and symlinked descriptor paths
while preserving descriptors supplied by the host filesystem. The producer must
finish writing independently of the sourced commands. Ordinary pipelines retain
streaming execution and backpressure.

```text
producer → bounded pipe → source bytes → EOF → input units → AST frames
                            ↕                      ↕
                       pause / restore        pause / restore
```

`before-source-read` covers input consumption, and `before-source-unit` covers
parsing buffered bytes at their original offsets. Signals can select the parsing
locale at those boundaries. Multiline quotes, functions, compound commands and
here-documents retain their contents through checkpoints. A final line needs no
newline; a syntax error stops that source scope with status 2. Snapshots retain
EOF and reject a continuation that would execute sourced commands before it.
`maxReadBytes` bounds the buffered source and `maxInputBytes` retains cumulative
consumption. Host device reads use the same pending-read receipts and explicit
recovery as other descriptor reads. An early `return` releases the source's
reference and restores its caller's arguments and temporary assignments.

Conditional file tests also recognize inherited descriptor paths. For example,
`[[ -p <(producer) ]]` sees a FIFO, `[[ -L /dev/fd/3 ]]` sees its descriptor link,
and `[[ /dev/fd/3 -ef /dev/fd/4 ]]` compares the retained file or pipe identity.
Renaming or replacing a file path does not change the object inspected through
an open descriptor. Regular-file access tests use the supplied filesystem's
permission checks without reopening the file.

Virtual streams retain creation timestamps through restore. Pipe endpoints
share metadata and report read/write access independently of the direction of
the inherited endpoint. `predicateIdentity` supplies numeric ownership when
needed; streams created without it belong to the execution's unnamed identity.
Changing that identity on restore affects subsequent ownership checks. A
completed predicate retains its result even if metadata changes before resume.

For live input, pass an existing SafeFS file binding as `stdin`:

```ts
const execution = new DurableExecution(source, {
  commands, fs, stdin: { fs, file: inputFile },
});
```

The binding must belong to the supplied filesystem and be unowned by another
execution. Creation transfers its lifetime to the core; closing the last alias
or finishing execution releases it. Reads begin at offset zero for positioned
files; device stream position remains with the host's handle. The core uses the
same saved cursor, readiness probes, deadlines, pending-read receipts and input
budgets as redirected files. Restore with the retained or recovered `files` map,
plus `fileReadRecoveries` for uncertain reads in a fresh process. Replacement
`stdin` options on restore are ignored and remain owned by their caller.

For live control, retain the promise returned by `run()`:

```ts
const completed = execution.run();
await execution.pause();
const checkpoint = execution.snapshot();
execution.resume();
await completed;
```

`run({ onBoundary })` accepts a synchronous callback. Return `"pause"` to stop
at that boundary. Events carry a monotonically increasing `sequence` and their
owning `source`; command events also carry an `offset` within that source.
This identifies commands inside evaluated code and functions it defines.
`before-source-unit` pauses before parsing the next top-level input unit.
ANSI-C quotes retain the locale of that unit, including function definitions and
`$(…)` bodies. Backticks parse when executed and can read further input units
under a changed locale. Snapshots retain those choices, source offsets, and
completed effects; a later syntax error stops its input scope with status 2.
`before-dispatch` includes expanded
arguments, and `after-command` includes the resulting exit code. The `finished`
event retains the last sequence and is safe to request repeatedly.
Groups also emit `enter-group` and `leave-group`, preserving their nested frames
and shared variables across restoration. Command limits count simple commands,
assignment-only commands, function definitions/calls, and entry into groups, branches, and loops.
For loops expand their value list once and emit `loop-iteration` before assigning
the next value or executing the body. That event includes the zero-based `index`
and `value`. Saved frames retain the expanded list, current position, and last
body status, including when loops are nested. `maxLoopIterations` counts all
started iterations across nested loops and survives restoration.
Without an `in` list, `for item; do …; done` captures the current positional
arguments, including empty strings. Later shifts do not change that saved list.
Conditions emit `before-condition` before evaluating each test and
`branch-selected` before the chosen body starts. Both carry a zero-based branch
index; the `else` index follows the last explicit condition. The saved frame
keeps the condition or body cursor, so restoring never evaluates a completed
condition again.
While and until loops emit `loop-condition` before each test and `loop-body`
before each admitted body. These events include the zero-based iteration
`index`. The final condition determines whether to stop; the loop's exit status
remains the last body's status, or zero when no body ran.

`select item in choices…; do …; done` expands its choices once, writes a numbered
menu and `PS3` prompt to stderr, and reads replies into `REPLY`. Omitting `in`
captures the positional arguments. Valid decimal replies assign the chosen
value; invalid replies assign an empty value. Blank replies display the menu
again, and EOF ends the loop with status one. Integer, readonly and nameref
attributes apply to both `REPLY` and the loop variable. `COLUMNS` controls the
column layout; `TMOUT` supplies the input deadline.
UTF-8 menus use recorded GNU C.UTF-8 character widths from Unicode 15.1,
including combining characters, wide symbols and nonprinting labels. This
keeps layout independent of the host's Unicode version. C/POSIX menus retain
their byte-locale behavior, and labels preserve arbitrary bytes.

```text
expanded choices → select-menu → select-prompt → before-read
                 → select-input → select-choice → assignment → body
```

Menu rows, the current prompt, partial input, the chosen value and pending
integer assignments survive checkpoints. `select-menu` and `select-prompt`
precede their writes; `select-input` records the completed read's status;
`select-choice` precedes assigning the selected value. Restoring after a choice
does not read another reply or repeat an arithmetic side effect. Pipeline input
streams through the existing bounded pipes, and breaking the loop closes its
read end. Every input attempt, including a blank reply, consumes the cumulative
`maxLoopIterations` budget.

`[[ … ]]` supports `!`, parentheses, `&&` and `||`, with lazy operand expansion:
skipped branches never run their substitutions. String operands are not split
or expanded as filesystem paths. `=`, `==` and `!=` use shell patterns, including
`?(…)`, `*(…)`, `+(…)`, `@(…)` and `!(…)` with nested alternatives. Quoted pieces
remain literal, and expanded patterns retain their exact bytes. Empty repeated
alternatives terminate; cumulative pattern work bounds matching and allocation.
`<` and `>` currently compare byte order. Numeric tests
(`-eq`, `-ne`, `-lt`, `-le`, `-gt`, `-ge`) expand both words, then evaluate their
arithmetic expressions in order. Pending integer writes use the ordinary
arithmetic assignment boundaries.

`before-conditional-operand` precedes each selected word, and
`before-conditional-test` exposes its expanded operands. The following
`after-conditional-test` retains the result: restoring it does not repeat a
filesystem lookup or arithmetic mutation. Boolean and arithmetic frames remain
isolated inside subshells and streaming pipeline stages.

```text
selected branch → before-conditional-operand → expand selected word
                         ↑                            │
                         └──── next operand ──────────┘
                                                      ↓
before-conditional-test → evaluate → after-conditional-test → next branch
```

File predicates use the supplied filesystem, including access checks, inode
identity, timestamps and mode bits. All temporary lookups are released before
the completed boundary. `-O` and `-G` require the corresponding
`predicateIdentity.effectiveUid` or `predicateIdentity.effectiveGid` supplied
again by the host on restore. Missing metadata or identity support raises
`ENOTSUP`; missing paths produce false. These predicates do not borrow host
process identity or access the host filesystem.

Locale collation is still being implemented. Extended patterns are enabled
inside conditional comparisons; `shopt -s extglob` enables them in other pattern
contexts.
`[[ -R name ]]` checks the nameref attribute. The current descriptor model has
no terminal handles, so `-t` returns false. File predicates share the shell's
saved descriptor namespace, including `/dev/fd`, normalized paths, relative
paths and symlink aliases. Descriptor predicates retain file identity across
renames and recognize pipe identity without opening streams. Closed descriptor
numbers hide matching backing files; the standard `stdin`, `stdout` and `stderr`
aliases remain links even when their descriptors are closed.

`break`, `continue`, and `exit` run inside the interpreter and cannot be replaced
by registry commands. They emit the ordinary command boundaries, followed by
`before-unwind` before removing or resetting each enclosing frame. This event
includes the transfer's `action`, originating command `offset`, and affected
`frame` kind. A checkpoint retains both the destination and pending unwind phase.
Nested loop levels, completed effects, and exit status survive restoration.
`exit` without an argument uses the preceding status; signed decimal statuses
wrap modulo 256. Numeric arguments must fit a signed 64-bit integer.

Define functions with `name() { …; }`, `function name { …; }`, or `name() ( … )`. Calls emit
`function-enter` before installing arguments or prefix assignments, and
`function-leave` before restoring the caller's variables and arguments. Both
events include the function `name` and call-site `offset`. Saved calls retain
their selected body even when a later definition replaces the function.

`FUNCNAME` contains the active function names, with the current call first.
Sourced scripts add a `source` entry. `BASH_SOURCE` retains the matching source
filenames, including the path spelling used to load each file. Functions keep
their definition's filename after the source call returns. `BASH_LINENO` retains
the corresponding call-site lines through multiline arguments, eval, aliases,
command substitutions and streamed source input. Child tasks inherit their call
stack, and snapshots retain raw name bytes and removed entries. Ordinary assignments
leave these special arrays intact. Unsetting `FUNCNAME` removes its special behavior;
the next assignment creates an ordinary variable. Direct unsets of `BASH_SOURCE`
and `BASH_LINENO` fail, as they do in Bash.

Use `caller` to print the current call-site line and source filename, or `caller 0`
to include the calling function's name. Higher indices walk outward through the
retained stack. Its output resumes through bounded pipes without repeating rows.

`LINENO` reports the current source line through functions, sourced files, eval,
aliases and substitutions. Checkpoints keep its dynamic behavior and already
expanded arguments. Scalar assignments leave that behavior intact; a local
declaration, temporary command assignment or array conversion creates an ordinary
binding. Returning from a local scope restores the dynamic value. Unsetting the
original variable removes its special behavior for later assignments.

`BASH_SUBSHELL` retains the shell's nesting depth through subshells,
substitutions, pipelines, background jobs and coprocesses. Assignments, local
shadowing and exported values survive restore. Foreground simple-command
arguments expand before entering the child scope; external-command redirections
also expand before that transition. Builtin and function redirections use the
child scope.

```text
outer → inner → snapshot → restore → inner returns → outer
        [inner, outer]              [outer]
```

Redirections attached to a definition, such as `save() { record "$1"; } >>"$log"`,
expand and open on each call, after installing arguments and prefix assignments.
Defining the function does not run its target substitutions or touch files.
Here-document bodies also expand at each call. Redirected brace bodies and
subshell bodies have their ordinary command, scope and redirection boundaries;
entering that body consumes a command slot. Plain brace functions retain their
existing direct body execution.

Subshell function bodies isolate variables and traps. Their `return` and `exit`
finish only that child scope and run its EXIT handler before restoring the caller.
The return status, active locals, pending cleanup and retained file descriptions
survive every boundary.

`local name` and `local name=value` create dynamically scoped variables that
called functions can read and change. Returning restores the caller's values
and export flags. `return [status]` unwinds to the nearest function; `break` and
`continue` stay within the current function's loops. Quoted `"$@"` preserves each
argument, including empty strings; it expands to no arguments for an empty call.
`maxCallDepth` bounds active function calls, eval frames, and trap handlers, including recursion. The initial script has
no positional arguments. `local -a` and `local -A` create indexed and associative
arrays; `local -x` and `local +x` set and clear the local export flag. `local -p`
and no-operand `local` list the current function's declarations.
Redeclaring an existing local nameref such as `items[i++]` retains Bash's
literal local name without evaluating `i++`. Its values, array elements and
attributes survive checkpoints and disappear when the function returns. Names
containing invalid UTF-8 retain their original bytes in declarations, events,
exports and restored execution. `getopts` writes through these bindings, including
integer conversion paused across a signal. Required-value and readonly errors
retain the supplied alias or original name bytes as appropriate.
`local -I` copies the visible binding's value and attributes, except the nameref
attribute, into a new local binding. Arrays keep their elements independently of
the caller; repeated declarations keep an existing local value. `declare -I` and
`typeset -I` do the same inside functions. Inherited special bindings such as
`BASHPID`, `LINENO` and `BASH_SUBSHELL` keep their special behavior, including after
an unset local is assigned again. The selected option and local bindings survive
pause and restore.
`shopt -s localvar_inherit` applies inheritance to ordinary `local`, `declare` and
`typeset` declarations in functions. Changing it affects subsequent declarations;
an explicit `-I` still selects inheritance when the option is off. Child shells
inherit their own option value. `local -` does not restore this shopt setting.
`unset` keeps an empty binding for locals declared in the current function. By
default, unsetting a caller’s local removes that binding and exposes the previous
one. `shopt -s localvar_unset` keeps that caller’s binding empty instead. These
choices and child-shell isolation survive pause and restore.
`local -` saves the current `set` options until the function returns. Calling it
again replaces that save with the current settings. Nested functions have their
own saves; eval and source share the enclosing function's save, and child scopes
isolate changes. The save includes `inherit_errexit`; other implemented `shopt`
settings remain independent. Saving pauses at
`before-declaration`, and restoration follows `function-leave`; snapshots retain
both the active settings and the saved settings. EXIT traps observe the active
options when a function exits the shell, including an errexit failure.
`set -- args…` replaces the current positional arguments; `set --` clears them.
Each replacement pauses at `before-positional-assignment` with the expanded
arguments. Option changes pause individually at `before-shell-option`; a resumed
`set -fu` does not reapply `-f` after a signal handler has changed it.
`set -o` lists the implemented options and `set +o` prints reusable settings,
with a boundary before each row. The current options are `allexport`, `braceexpand`,
`errexit`, `monitor`, `noclobber`, `noglob`, `notify`, `nounset`, `physical` and `pipefail`. Other Bash option
implementations remain in progress and are rejected explicitly.
`set -b` and `set -o notify` enable `notify`; `+b` and `+o notify` disable it.
The setting appears in `$-` and option listings and survives child scopes,
`local -` saves and restore. Execution is noninteractive: completed jobs remain
available to `wait` and `jobs` under the ordinary input-unit rules, without
automatic completion messages.
An invalid short flag changes no options. An invalid `-o` name returns status 2
while retaining changes made before that name. A lone `-` ends option parsing;
following arguments become positional. A lone `+` leaves positional arguments
alone and continues parsing subsequent options.

```text
expand arguments → validate flags → before-shell-option → apply one option
                                             ↑                   │
                                             └── next option ────┘
                                  before-positional-assignment → replace arguments
```

Bare `set` prints initialized variables as reusable assignments, then function
definitions, preserving the positional arguments. Each entry pauses at
`before-declaration-list`. Temporary prefixes leave the listed bindings unchanged;
locale prefixes still select byte or Unicode quoting.
Plain `set args…` also replaces arguments when its first operand does not begin
with `-` or `+`. It uses ordinary command boundaries, so arguments expanded before
a pause remain fixed until installation. Functions restore their caller's vector;
child scopes isolate replacements; eval and argument-free source share them.
`set -e` enables errexit; `set +e` disables it. `set -o errexit` and
`set +o errexit` are equivalent. Option-only calls preserve positional arguments;
options may precede `--` and new arguments. `set -o pipefail` enables pipeline
failure aggregation; `set +o pipefail` disables it. Combined forms such as
`set -euo pipefail` are accepted. `set -u` / `set +u` enable or disable nounset;
`set -o nounset` / `set +o nounset` are equivalent.
A fatal missing value in the root shell exits with status 127 after restoring
local bindings and redirections, so `EXIT` sees the restored scope. With errexit
enabled, it exits with status 1 and `EXIT` sees the active scope. Child shells
retain their own fatal-error scope. Pausing during cleanup or inside `EXIT`
preserves the chosen status, even if the handler changes shell options.
For an external command, a missing value or invalid transform in its redirections
fails that command with status 1. The following `;`, `&&` or `||` list, ERR trap
and errexit handling see that failure normally; the command is never dispatched.
`set -a` / `set -o allexport` automatically export subsequent scalar assignments
and function definitions. This includes scalar `read` and loop bindings,
parameter default assignments, arithmetic scalar writes and named descriptor
variables. Explicit array element and compound-array assignments keep their
existing export flag. `set +a` stops automatic export without clearing flags
already set. Temporary command prefixes and local bindings restore the caller's
flags on return; child scopes isolate the option and its changes. `export -n`
can clear an automatically exported binding. A scalar assignment through
`declare +x name=value` or `local +x name=value` under `set -a` exports the new
value; bare `+x name` clears the flag.
`export name=value` still exports a readonly variable when its assignment fails;
the original value and failure status survive recovery.
`shift [n]` removes arguments from the current call (one by default); returning
restores the caller's argument vector. A count outside the available range fails
without changing arguments. Completed shifts remain completed after restoration.

Errexit stops the current shell scope after an unhandled nonzero command status.
Conditions, negation and non-final commands in `&&`/`||` lists suppress it, including
inside functions or eval invoked in those contexts. Groups, loops and branches do
not re-trigger exit solely because their last status came from an ignored failure;
function calls, eval, source, subshells and pipelines check their returned status.
The saved AST stack carries these contexts, so restoring cannot lose suppression.
After a direct failure in a function, EXIT can inspect the retained function
names, source locations and debug argument stacks even though local bindings
have been restored. Checkpoints preserve these values through handler calls.

Subshells and pipeline stages inherit the option; their changes stay in that child.
Command substitutions clear it on entry by default. `shopt -s inherit_errexit`
preserves the caller's current errexit setting in each new substitution;
`shopt -u inherit_errexit` restores the default. Changing the option inside an
already entered substitution affects its nested substitutions. The active
errexit setting still responds to `set -e` and `set +e`, and tested contexts
retain their usual failure suppression. Snapshots preserve both settings.
A stage may exit on an internal failure while a later stage determines the whole
pipeline's status. Signal handlers begin with their own conditional context.
Functions, eval and source share option changes with their caller.

A triggering `after-command` checkpoint already contains the pending exit decision.
Resuming first restores the failed command's temporary redirections and delivers
pending CHLD handlers while function locals and surrounding redirections are
available. It then unwinds locals and command scopes before running EXIT.
Root compound redirections are restored. Compound redirections established inside
a function remain available to EXIT unless an enclosing command scope restores
them. Retained files close at their cleanup boundaries. An EXIT handler can replace the status, including
with zero. No failing command is replayed. Host exceptions, cancellation and resource
limit failures remain execution failures and do not invoke shell EXIT handlers.

```text
after-command (failure + saved exit) → trap-enter → handler → before-unwind → cleanup
                 ↑                                      │
                 └──────────── snapshot / restore ───────┘
```

Quoted and expanded declaration operands such as `declare 'a[i++]=value'`
and `declare "$assignment"` create array members too. Subscript substitutions
run once, and their selected index survives a pause. Values in those operands
remain literal unless an integer attribute requires arithmetic evaluation.
`declare`, `typeset` and `local` preserve local/global bindings, array types,
attributes and append behavior across checkpoints, including `local -g`.
`declare --help`, `typeset --help`, `local --help`, `readonly --help` and `export --help`
print usage to stdout and return status 2, including through paused pipelines.

Invalid array targets fail during execution, after earlier commands have run.
`a[]=$(command)` expands its value before reporting the empty subscript;
`a[0]=(values)` rejects the compound member target before expanding the values.
Declaration builtins retain their own expansion order and failure status.
`before-array-error` lets you pause before the diagnostic. Restore preserves
that decision, including input-line recovery, child-scope cleanup and EXIT status.
Invalid entries inside a compound assignment warn and leave other entries intact.

`$((…))` evaluates signed 64-bit integers with wrapping, shell operator precedence,
decimal/octal/hex/base literals, assignments and increments. Variable values can
contain arithmetic expressions. Logical and conditional operators suppress variable
reads and mutations in unselected operands; numeric syntax and exponent checks
still apply. Negative exponents report an error even in a skipped branch, while
division by zero there is suppressed. Shell substitutions expand before
arithmetic evaluation begins.

`arithmetic-enter` precedes that expansion, `before-arithmetic` includes the expanded
expression, and `arithmetic-leave` retains its completed value. Each assignment or
increment emits `before-arithmetic-assignment` with its name, selected key (null
for scalar references), and value
before writing it. Restoring applies that write once; a signal handler cannot
replace a value already selected. Later variable reads see the current variables.

```text
arithmetic-enter → expand → before-arithmetic → evaluate AST frames
                                                    ↓
                   arithmetic-leave ← write ← before-arithmetic-assignment
                                              ↑
                                        snapshot / restore
```

Arithmetic failures emit `before-arithmetic-error` before their diagnostic.
An expansion error at the main input reader discards the current input unit;
the next unit or eval/source caller can continue. Unwinding releases local scopes
and redirections before the eventual EXIT trap. Errors in an external command's
redirection fail that command, preserving `||`, `!`, ERR traps and errexit behavior.
The failed command is not dispatched, including inside pipelines and background
jobs. Snapshots retain the selected unwind destination and completed effects.
Missing variables under nounset use `before-unbound-variable`.
Earlier assignments survive errors, including syntax errors later in an expression;
EXIT sees those values. An error inside EXIT preserves its entering exit status.
For example, `a++ ;2` keeps the increment before the invalid operator, while
`a=1;2` leaves `a` unchanged because its right-hand expression fails. Both outcomes
survive a pause at the error boundary.
`maxArithmeticSteps` defaults to 1,000,000 cumulative parsing/evaluation units;
`maxArithmeticDepth` defaults to 128 for expression nesting and recursive variable
evaluation, including nested array subscript evaluations. Saved decimal strings
preserve integers exactly through JSON.

Indexed and associative array operands retain the selected element across a pause.
`before-arithmetic-reference` precedes subscript expansion. Plain assignment evaluates
its right side before selecting the destination; compound assignment and increment
select and read their element first. For example, with `i=0`, `a[i++]=i+=10` writes
index 10, while `a[i++]+=i+=10` retains index 0. Nested indices, recursive element
expressions, sparse elements, negative indices, and byte-valued associative keys
use the same boundaries. Expanded key text remains data, so a key containing `]`
or `$(command)` does not introduce shell syntax. Restore does not repeat completed
subscript substitutions or index mutations.

Arithmetic keeps the distinction between adjacent signs and increment operators.
For example, `(x)++(y)` adds `x` and positive `y`, while `x++ + y` increments `x`.
Pending prefix/postfix writes and the following token's parsing context survive
pauses independently, including when a later operator is invalid.

With `shopt -s assoc_expand_once`, `let` treats associative subscripts as literal
keys until an indexed arithmetic evaluation changes that context. For example,
`let 'a[$key]+=indices[0]+3'` reads the literal `$key` entry first, then expands
`$key` when selecting its write destination. Each stage survives restoration;
commands required only by the write run once. Recursive variable values inherit
the current context, and skipped operands do not execute substitutions or writes.
The option also preserves literal associative targets in `read`, `printf -v`
and `unset`, including outer arrays reached through local name references.

`((…))` uses the same arithmetic boundaries as expansion and returns status zero
for a nonzero value, or one for zero. It works in conditions, loops, pipelines,
functions and dynamically evaluated source. Redirections apply before expression
expansion; a failed redirection prevents expression side effects.

`let expression…` evaluates expanded arguments from left to right using the same
bounded arithmetic evaluator as `$((…))`. Its saved frame retains the argument
cursor, selected array subscript, pending variable write and last result. Each
expression emits `before-arithmetic` and `arithmetic-leave`; writes use
`before-arithmetic-assignment`. Restoring does not repeat completed expressions
or subscript substitutions. An arithmetic error stops subsequent expressions.
The last value determines success: zero returns 1, any other value returns 0.
Temporary prefix variables remain visible in nested subscript commands, and
assignments to them persist as they do in Bash. `--` ends option handling.

Arithmetic command errors such as division by zero return status one, preserving
earlier assignments. They participate in `&&`, `||`, negation and errexit. Nounset
and nested expansion failures still exit their shell scope. For example,
`((1/0)) || save handled` runs `save`, while `save "$((1/0))"` exits before dispatch.

Raw bytes in arithmetic operands produce shell diagnostics through the same
error boundaries. Expressions and diagnostic messages retain byte values in
events and checkpoints; earlier assignments and EXIT cleanup survive recovery.
Short-circuited variable reads remain unevaluated, including variables containing
invalid arithmetic text.

`for ((initialize; condition; increment)); do …; done` initializes once, then
reevaluates its condition and increment on each pass. Brace bodies are also accepted.
An omitted condition is true; an expression that expands to an empty string is zero.
`continue [n]` runs the selected loop's increment; `break [n]` skips it.

`loop-initialize`, `loop-condition` and `loop-increment` precede expansion of each
header expression. Their `index` counts admitted bodies, starting at zero. Each
expression then emits its normal arithmetic boundaries. `loop-body` retains the
selected decision before charging `maxLoopIterations` and starting the body.
Signals can transfer control at these boundaries; a checkpoint retains the selected
increment or pending unwind. Header expressions share the cumulative arithmetic
budget, and the loop consumes one command admission plus its body commands.

```text
loop-initialize → loop-condition → loop-body → body → loop-increment
                        ↑                                 │
                        └─────────────────────────────────┘
```

The loop returns the last body's status, or zero when no body ran. Successful
header arithmetic preserves `$?`; command substitutions within a header can change
it. An arithmetic header error ends the loop with status one and does not by itself
trigger errexit. Nounset and nested expansion errors still exit the shell scope.

Pathname expansion follows word splitting for command arguments, loop values and
redirection targets. Quoted characters stay protected; unquoted variables and
substitutions can supply patterns. Assignments, here-documents and case subjects
remain scalar. An unmatched pattern keeps its original spelling. Multiple matches
in a redirection target produce an ambiguous-redirect error before opening a file.
Invalid descriptor duplication reports the original operand, including quotes and
command-substitution spelling. Named descriptor failures report the resolved
target. Rendering a bad-descriptor operand never reruns command substitutions.
Ambiguous-redirect diagnostics perform a second operand expansion: arithmetic
and nested substitutions keep their effects, while direct command substitutions
stay literal. `before-redirection-error` pauses after that expansion and before
the diagnostic is written. Named descriptor errors report the variable name
and skip that second expansion.

`glob-enter` captures the working directory. `before-glob-directory` and
`after-glob-directory` surround each directory read; `before-glob-stat` and
`after-glob-stat` surround checks for literal suffixes and trailing slashes.
These events include the absolute path. `glob-leave` retains the selected fields.
Each page has `before-directory-read`, `directory-read-started` and
`after-directory-read` boundaries. A pending page can acknowledge pause while
other pipeline stages continue. `before-directory-close` precedes handle release;
`after-glob-directory` follows release. The saved AST frame retains accepted names,
page size and pagination-cycle detection progress.
Missing, non-directory or inaccessible paths contribute no matches. A directory
read that becomes unavailable retains its earlier successful pages. Invalid pages,
cancellation and cleanup failures stop execution. Lookup references stay with the
retained directory until close, preserving an earlier operation's error if cleanup
fails too.

File release exposes `before-close`, `file-close-started` and `after-file-close`
for redirections, sourced files, prompt identity files and translation catalogues.
Pending release and lookup-reference cleanup acknowledge pause. Stage-owned
releases allow sibling pipeline progress; retained descriptor cleanup preserves
shell command ordering. KILL retains cleanup without running the next command.

Transfer live releases through `files: execution.files`. A detached started
release requires an equivalent binding and `fileCloseRecoveries`, keyed by the
file binding ID. The callback receives the binding and `{ id }` and reconciles
release. Prepared closes also accept reconciliation. After `after-file-close`,
the saved receipt restores without a live file handle or another release.

Directory release exposes `before-directory-close`, `directory-close-started`
and `after-directory-close`. A pending release or lookup-reference cleanup allows
pause and sibling pipeline progress. KILL retains the pending release through
unwind; it does not dispatch the enclosing command or repeat cleanup.

A started release restored without its original live binding needs
`directoryCloseRecoveries`, keyed by the directory binding ID. Supply an equivalent
binding in `directories`; the recovery receives that binding and `{ id }`, and
reconciles release of the handle and its lookup references. Prepared closes also
accept reconciliation. After `after-directory-close`, restore needs no directory
handle or recovery callback: the saved receipt already records successful release.

Filesystem predicates in `[[ … ]]` expose `before-predicate-check`,
`predicate-check-started`, `after-predicate-check` and `predicate-check-cancelled`.
Lookup, permission checks, retained-descriptor metadata, inode comparison and
reference cleanup can remain pending while pause is acknowledged. Sibling pipeline
stages can continue. Accepted true/false outcomes survive restore without repeating
filesystem observation; boolean short-circuiting still skips unselected predicates.

Pass `predicateChecks: execution.predicateChecks` to transfer live observations.
In a fresh process, reconcile a started observation with `predicateCheckRecoveries`,
keyed by its operation ID. The callback receives `{ fs, signal }` and
`{ id, operator, operands, cwd }`. Operands retain strings or raw `Uint8Array` bytes.
Return `0` for true or `1` for false, after reconciling observation and cleanup.
Prepared observations also accept reconciliation; accepted results need none.
Supply retained file bindings separately when the snapshot owns open descriptors.
The cwd and operand bytes count against the pending-byte budget.

Directory changes through `cd`, `pushd` and `popd` retain candidate searches,
logical parent traversal and pending stack mutations in AST frames. They expose
`before-directory-change`, `before-directory-change-candidate`,
`before-directory-change-commit` and `after-directory-change`. After cwd publication,
`before-directory-assignment` identifies each `OLDPWD` and `PWD` assignment.
Nameref destinations, array-subscript commands and integer evaluation retain their
own progress; restoring never repeats completed assignment side effects. Each directory
lookup, permission check and reference cleanup exposes `before-directory-check`,
`directory-check-started`, `after-directory-check` and `directory-check-cancelled`.
Pending checks acknowledge pause and allow sibling pipeline progress. KILL before
cwd publication preserves the old directory; after publication it preserves the
new directory. Completed parent checks and failed CDPATH candidates are not repeated.

Pass `directoryChecks: execution.directoryChecks` to transfer live checks. A
started check restored in a fresh process requires `directoryCheckRecoveries`,
keyed by its operation ID. The callback receives `{ fs, signal }` and `{ id, path }`;
return the reconciled canonical directory path as an absolute, NUL-free string,
or throw the observed `FsError`. The result confirms directory type, search
permission and completed reference cleanup. Prepared checks also accept
reconciliation; accepted results need none. Request and result bytes count against
the pending-byte budget.

Descriptor lookup before redirection and `source` acquisition exposes
`before-descriptor-resolution`, `descriptor-resolution-started`,
`after-descriptor-resolution` and `descriptor-resolution-cancelled`. Lookup and
reference cleanup acknowledge pause while pending; sibling pipeline stages can
continue. Accepted canonical paths and filesystem errors survive restore without
repeating the lookup. Direct `/dev/stdin`, `/dev/stdout`, `/dev/stderr` and
`/dev/fd/N` paths need no filesystem resolution.

```text
prepared → lookup + reference cleanup → accepted canonical path → file acquisition
   ↑                  ↑                         ↑
 pause             pause/reconcile            pause/restore
```

Pass `descriptorResolutions: execution.descriptorResolutions` when transferring
live lookups. In a fresh process, a started lookup requires
`descriptorResolutionRecoveries`, keyed by its operation ID. The callback receives
`{ fs, signal }` and `{ id, path, exclusive }`; return the reconciled absolute,
NUL-free canonical path as a string or `Uint8Array`, or throw the observed
`FsError`. An exclusive request must reject an existing regular file with
`EEXIST`. Prepared requests also accept reconciliation; completed results need
none. Request and accepted result bytes count against the pending-byte budget.

Pathname inspection for literal suffixes and recursive `**` candidates exposes
`before-glob-inspect`, `glob-inspect-started`, `after-glob-inspect` and
`glob-inspect-cancelled`. Pending lookups and temporary-reference cleanup allow
pause and sibling pipeline progress. Accepted file types and missing-path results
survive restore without repeating the lookup.

Pass `globStats: execution.globStats` to transfer live inspections. In a fresh
process, reconcile a started inspection with `globStatRecoveries`, keyed by its
operation ID. The callback receives `{ fs, signal }` and `{ id, path, followFinal }`
and returns the observed SafeFS file type, or `null` for an unavailable path.
Prepared inspections also accept reconciliation; completed results need none.

Directory acquisition exposes `before-directory-open`, `directory-open-started`,
`after-directory-open` and `directory-open-cancelled`. Resolution and opening
acknowledge pause while pending; sibling pipeline stages can continue. A prepared
request retains its exact path, reserves its byte length and one pending
operation, and can be cancelled before touching the filesystem. KILL during
acquisition retains cleanup progress and releases late handles exactly once.

Pass `directories: execution.directories` and
`directoryOpenings: execution.directoryOpenings` when restoring live resources. Each
`DirectoryBinding` contains its filesystem and `{ ino, dh, release }` directory
authority. A started acquisition in a fresh process requires
`directoryOpenRecoveries` keyed by its operation ID. The callback receives
`{ fs, signal }` and `{ id, path }`, and returns an equivalent `DirectoryBinding`.
Prepared acquisitions accept explicit reconciliation too; completed acquisitions
use the operation ID as their directory binding ID. The runtime never silently
reopens an uncertain acquisition. In a fresh process, supply recovered handles and
`directoryReadRecoveries` keyed by the saved operation ID for reads marked
`started`. The recovery receives `{ fs, directory, signal }` and
`{ id, offset, maximum, bytes }`; return the reconciled SafeFS directory page or
explicitly reissue it through the supplied handle. Restore never reopens the
pathname or invokes recovery by itself. Completed page receipts are consumed
without another read. Page names count toward both pending-I/O and glob budgets.

Shell globbing and `cd` share the command filesystem's descriptor namespace.
`/dev/fd/*` lists the current descriptors alongside ordinary backing entries;
descriptor numbers shadow backing names. Symlink aliases, relative paths and raw
byte names follow the same lookup rules. Root globs include the virtual `dev`
directory. Synthetic names count toward the same cumulative glob limits as backing
names, and snapshots retain completed listings without reading them again.

```text
before-glob-directory → before-directory-read → directory-read-started
                                 ↑                      ↓
                              next page ← after-directory-read
                                                        ↓ EOF
                            before-directory-close → after-glob-directory
                                                        ↓
                                                   match names
```

Snapshots retain names already read, even if those names are later removed.
Directories not yet visited are read when execution continues. A signal changing
`cwd` affects later words, while the current traversal keeps its captured directory.
Keep filesystem state consistent with checkpoints when those distinctions matter.

Patterns do not cross `/`; a leading dot requires a literal leading dot in its
component. Trailing slashes require directories, including directory symlinks.
Matches sort by byte order; locale-dependent collation is not used. Raw byte names
remain distinct from Unicode names. Opening them requires a filesystem backend
that supports byte names; the pinned memory backend accepts UTF-8 names only.
`shopt` controls `globstar`, `dotglob`, `nullglob`, `failglob`, `nocaseglob` and
`globskipdots`. Without `globstar`, repeated stars use ordinary `*` matching within
one component.
`maxGlobEntries` defaults to 10,000 cumulative directory entries and `maxGlobBytes`
to 1 MiB of cumulative names and constructed paths. Matching and sorting also use
`maxPatternSteps`. Restoring carries all three counters forward.

`GLOBIGNORE` filters completed pathname matches using colon-separated patterns.
Patterns match the full expanded path, so `dir/a` excludes that path while `a`
does not exclude `dir/a`. Escapes, bracket expressions and enabled extended groups
protect their internal colons. `nocaseglob` and `extglob` apply to filtering.
Removing every match follows the selected `nullglob` and `failglob` behavior.

Assigning a nonempty `GLOBIGNORE` enables `dotglob`; assigning an empty string
clears the filter but keeps that option. Unsetting the variable disables
`dotglob`. A nonempty filter always removes `.` and `..`. Function-local bindings
refresh the filter when installed and restored; child shells isolate it. As in
Bash, inherited environment values and bulk `mapfile`/`read -a` writes do not
activate or refresh the filter. Changing a nameref's target also leaves the last
selected filter intact until `GLOBIGNORE` is refreshed.

Each pathname expansion captures its ignore patterns at `glob-enter`. Signal
handlers can change the filter for later words; the current expansion retains
its selection across pauses and restoration. Matching uses the cumulative
pattern-work limit, including raw byte patterns.

```text
GLOBIGNORE assignment → retained filter → glob-enter → walk → filter → fields
                             ↑                └──── snapshot / restore ────┘
                      function restoration
```

`$(…)` and backtick substitutions emit `substitution-enter` before creating a child shell scope and
`substitution-leave` before inserting the captured result into the surrounding
word. Their commands have their own normal boundaries. For
`record "x$(first)y$(second)"`, a checkpoint before `second` retains the result
of `first`; restoring does not run `first` again. Arguments and loop-value lists
both preserve their word and word-part cursors.

Substitutions isolate variables, function definitions, local scopes, and argument
changes. Filesystem effects remain shared. Child `exit`, `return`, and inherited
loop transfers stop at the child scope. Captured stdout retains its bytes; stderr
remains visible. Final newline bytes are stripped, NUL bytes produce a diagnostic
and are removed. Invalid UTF-8 remains a byte value. Quoted results remain one
field; unquoted results use the supported splitting rules. Assignment-only commands
return the last substitution's status. `maxOutputBytes` counts every produced byte,
including captured output, and never resets when a capture is consumed or restored.

Backticks use the same saved child scopes and partial words. Their shell escaping
is normalized before parsing the body, including escaped nested backticks and
backslash-newline removal. Direct double quotes and parameter-default quotes keep
their different escape rules. Command events and syntax diagnostics still refer
to offsets in the original source; snapshots retain that source exactly. Quoted
here-document bodies and substitution-shaped delimiters remain literal.

Parentheses create a child shell scope: `(name=child; save "$name")` leaves the
parent's `name` unchanged. `subshell-enter` occurs before installing that scope;
`subshell-leave` occurs before restoring the parent. Variables, function
definitions, local declarations, and positional argument changes remain local
to the child. The child's final status becomes the compound command's status.

Redirections attached to parentheses also belong to that child. For example,
`(read value) <<<${input:=text}` leaves both `input` and `value` unchanged in
the parent. Redirect expansion can pause midway through arithmetic or command
substitution without repeating completed effects. Failed setup skips the body;
normal EXIT handlers finish before the redirected files are released.

```text
enter child → expand/apply redirects → body → EXIT → close → restore parent
```

Adjacent opening parentheses can also start nested subshells: `((command); command)`
runs two commands inside the outer subshell. A matching arithmetic close, as in
`((count += 1))`, selects an arithmetic command. Both forms survive pause and restore.

`time command` and `time command | next` measure the whole pipeline. `time -p`
uses portable output; otherwise `TIMEFORMAT` controls the report, including `%R`,
`%U`, `%S`, `%P`, precision and long duration forms. Empty `TIMEFORMAT` suppresses
output. Host commands have no separately attributable process CPU usage, so user,
system and utilization values are zero.

`before-time` pauses before the clock starts. `before-time-report` pauses after
the duration is captured and before selecting the current format. Wall time
includes pauses inside the timed body; pauses before its start or after its
measurement do not change the captured duration. The selected duration and queued
report survive restore. Loop transfers report their timing; function returns and
successful `exec` replacement skip it.

Unlike command substitution, a subshell sends stdout directly to its inherited
destination, preserving arbitrary bytes. Both forms share filesystem effects
and open-file positions. Child redirections restore the inherited descriptor
mapping on exit. `exit` ends only the child; `return` can end the child when it
inherits a function context. Parenthesized subshells reset inherited loop targets,
so `break` and `continue` apply only to loops created inside that subshell.
Nested function calls retain their own return targets. Cumulative budgets remain
shared across all these scopes.

`eval [--] args…` joins its expanded arguments with spaces and parses that text
as shell source. `eval-enter` precedes parsing and execution; `eval-leave`
precedes restoring temporary prefix assignments. The body shares the caller's
variables, function definitions, local scope, positional arguments, and control
targets. For example, `eval 'shift; return 7'` inside a function shifts that
function's arguments and returns from it. Prefix assignments such as
`name=temporary eval 'save "$name"'` are restored when eval completes or unwinds.

Snapshots retain each distinct successfully parsed dynamic source and parsing
context once, along with its script references and active eval frames. Restore reparses those sources
to rebuild the AST without executing them. Functions defined by eval therefore
remain callable after restore, and completed body commands stay completed.
Invalid or unsupported syntax returns status 2 before running any of that eval
body. An empty body returns zero. Resource-limit failures still fail execution;
recursive eval cannot reset the command or call-depth budget.

`trap 'save "$?"' EXIT` installs an exit handler (`0` also names EXIT).
`trap - EXIT` removes it, and `trap '' EXIT` ignores it.
Trap signal names accept ASCII letter case variations such as `term` and
`SigUsr1`; numeric operands such as `015` select the same signal as `TERM`. `trap-enter` precedes
parsing and running the saved action; `trap-leave` precedes completing the handler.
Both events carry `signal: "EXIT"` and the source location that installed it.
Commands inside the action have their usual boundaries and their own source text.

The handler runs on normal shell completion or explicit `exit`. On explicit
exit it runs before function locals, temporary eval assignments, or redirections
are unwound, so it can read and use that context. Its initial `$?` is the pending
exit status. Ordinary handler commands do not replace that status; an explicit
`exit` in the handler does. A `return` from an inherited function context ends
the handler with that return status. Inherited loop targets are reset.

Snapshots retain the handler's progress and suspended exit, so restoring midway
through the action does not restart it. Replacing the EXIT trap while it runs
does not trigger a second invocation. Subshells and command substitutions reset
inherited EXIT handlers and can install their own. Function returns alone do not
run EXIT handlers. Host exceptions, exhausted limits, and abort signals fail the
execution and release its files; they do not run shell exit handlers.
`trap -l` prints the virtual Linux signal catalog. `before-signal-list` pauses
before each entry; its cursor and pending output survive checkpoints and bounded
pipelines. Named standard and real-time signals can be supplied to `deliverSignal`;
untrapped `CHLD`, `URG`, and `WINCH` are ignored. `RTMIN+n` trap operands resolve
to the catalog's canonical signal name.

`kill` sends signals to this execution's virtual tasks and jobs. Use `kill -TERM
"$!"`, `kill -s USR1 %1`, or `kill -0 "$!"` to probe a task without signalling it.
`-n` and attached signal options are supported. `kill -l` and `-L` list the
catalog; operands translate signal names, numbers and signal exit statuses.
Numeric signals 32 and 33 can be sent or trapped, but have no catalog name.

`before-kill` precedes each operand and `before-kill-delivery` precedes each target.
The latter carries the operand, signal and virtual PID. Restoring between targets
continues at the next delivery. Controlled job specifications reach the job's
process group, including nested members; pipeline stages receive signals without
signalling the internal coordinator. Descendants are selected before owners and
the sending task comes last. Zero selects the sender's group, negative IDs select
a group by its public leader, and `-1` selects other virtual shell scopes. These IDs never
refer to host operating-system processes. Missing targets produce diagnostics;
a delivery command succeeds if at least one target accepts the signal.

`trap action CHLD` runs when a child completes. With job control enabled
(`set -m`), it also runs when a child stops. Each stopped pipeline stage notifies
once; continuing a child does not notify. Stop notifications stay with the owning
shell across nested scopes and snapshots. Background jobs, each pipeline
stage, subshells, command/process substitutions and external commands notify
their owning shell. A counted queue preserves separate completions through
checkpoints, including while the parent is in a nested shell. `CHLD` preserves
`wait` results. `wait -n` inside that handler returns 127 while the job table is
frozen; numeric waits can still retrieve completion status. An interrupted outer
`wait -n` retains its selected completion across the handler and restore.
Children created inside a `CHLD` handler do not recursively
trigger that handler. New child transitions observed while that handler runs
are also suppressed, including children started earlier. Later completions still
notify once the handler returns; nested shells retain their own handlers.
Hosted builtins and shell functions do not create children.
Failed external-command lookup and redirection also produce one completion.
Handlers run after the command's temporary descriptors are restored; a surrounding
group's redirections remain in effect.
Completions delivered together retain the selected action for the whole batch,
even if a handler changes that trap. Each handler sees the previous handler's
status and `PIPESTATUS`; after the batch, both return to the interrupted command's
values. A checkpoint between handlers retains the remaining count.
Outside a function, exiting from an automatic child handler preserves the
interrupted exit status. An explicit `exit` inside a function keeps its requested
status, and EXIT can override either result. `KILL` takes priority and skips handlers.

```text
child exits or stops → owning shell's saved queue → signal → trap-enter → handler
                      snapshot / restore             pause / resume
```

Bare `trap` and `trap -p` print reusable handler definitions in signal-number
order. `trap -p signal…` preserves the requested order and duplicates; signals
without a handler produce no output. Actions retain their literal quotes,
newlines and raw bytes. `before-trap-list` pauses before each entry is read.

Child shells keep inherited handlers for display until their first attempted
trap change. This display state never activates those handlers. It survives
subshells, command substitutions, pipelines and restoration separately from the
handlers that can run. Ignored signals retain their ordinary inherited behavior.

`deliverSignal(name)` queues a host event for the current shell scope. It accepts
the names and numbers in `trap -l`. Host events can run at the next eligible
checkpoint. A caught signal sent by shell `kill` during `((...))` waits until
the arithmetic statement finishes. Snapshots preserve this distinction, and a
host event can make an already queued signal eligible at the next checkpoint.
Its optional second argument is a scheduler task ID from an event's `task` field;
`"0"` selects the root task. A synchronous subshell or command substitution shares
its owning scheduler task, while keeping a separate virtual PID. Shell `kill`
uses virtual PIDs, including saved parent scopes; `before-kill-delivery.target`
is a virtual PID rather than a scheduler task ID.
`KILL` takes priority over queued signals, bypasses stored handlers and ignored
dispositions, and skips EXIT traps. It cancels in-flight invocations and owned
foreground pipeline stages, including a pipeline already running termination
cleanup. Checkpoints preserve that escalation while releasing owned resources.
KILL addressed to a saved parent scope also cancels its active foreground
subshell or substitution, so a stopped child cannot block the parent's exit.
`STOP` suspends the selected task's dispatch and interpreter I/O, emitting a
`signal` event with action `stop`. It cannot be caught or ignored. Its AST frames,
pending invocation receipts and unwritten pipe buffers survive restoration.
`TSTP`, `TTIN`, and `TTOU` also stop a task by default, but can be caught or
ignored. Snapshots preserve the specific stop signal for wait statuses and
long job listings, including tty-input and tty-output labels. These are
host-delivered signals; the interpreter does not infer terminal ownership.
`CONT` makes the task runnable again and cancels every queued stop signal;
a newly delivered stop signal cancels queued CONT delivery. A CONT handler runs through normal trap boundaries;
without a handler, its event has action `continue`. KILL and owned pipeline
cancellation release a stopped task. Other queued signals wait until it resumes.
An already-running host command can finish independently, but the interpreter
keeps its result and I/O pending while stopped. This API controls interpreter
tasks; external process suspension belongs to the host command implementation.
`trap action signal…` can install or remove several handlers at once, accepting
catalog names, their `SIG` prefixes, or their fixed numbers. This API operates on the interpreter; it does not
register listeners on the host process.
`before-trap-change` pauses before each installation or removal. A lone signal
operand resets that signal; an initial valid numeric signal resets all supplied
signals. Completed operands survive restore.
An invalid signal operand produces a byte-preserving diagnostic and status one;
valid operands in the same `trap` command are still applied. That failure follows
ordinary errexit and EXIT handling, including when the command installs EXIT.

Caught signals wait for a running host command to settle. Once a child body has
exited, pending caught signals cannot restart its handlers during resource
cleanup, including after restore. Default termination still works at cleanup
boundaries. Ignored signals and
default termination can be processed at its invocation or I/O boundaries,
including when a caught signal is already deferred. The
`signal` event names its disposition: `trap`, `ignore`, or `exit`.
A caught signal then emits `trap-enter` before running its handler and
`trap-leave` afterward. The handler sees the interrupted status in `$?` and
normal completion restores that status. Variable changes persist, while already
expanded command arguments remain unchanged. A signal handler can return from
the current function, break or continue its loops, or explicitly exit.

An absent handler terminates the current shell with status `128 + signal number`
and runs its EXIT handler. An empty action ignores the signal. Child shells
retain ignored signals and reset caught handlers. Duplicate pending signals
coalesce; delivery waits while a handler or control transfer runs. Signals still
queued when the shell exits are discarded. Sending to a finished or failed
execution rejects. The AbortSignal option still cancels execution and skips
shell handlers.
At `subshell-enter`, `substitution-enter`, and `pipeline-stage-enter`, child installation is still pending.
Signals at those boundaries act in the parent scope; handler changes become part
of the parent state saved when installation proceeds.

```ts
const source = "trap 'save signal' USR1; save body";
const execution = new DurableExecution(source, { commands, fs });
await execution.step(); // before-command: trap registration
await execution.step(); // before-dispatch
await execution.step(); // after-command: handler installed
execution.deliverSignal("USR1");

const restored = DurableExecution.restore(source, execution.snapshot(), { commands, fs });
await restored.run(); // Saves signal, then body.
```

```text
queued signal → signal boundary → trap-enter → handler → trap-leave → resume
                       │
                       └─ no handler → EXIT handler → scope cleanup → finished
```

```text
exit → after-command → trap-enter → handler AST frames → trap-leave
                                        ↑                    │
                                  snapshot / restore         ↓
                                   before-unwind → scope cleanup → finished
```

```text
eval-enter → parse/reuse source → execute saved AST frames → eval-leave
                                      ↑                         │
                                snapshot / restore              ↓
                                 restore prefix assignments → after-command
```

```text
subshell-enter → copy shell state → execute child → subshell-leave
       ↑                               │                  │
       └──────── snapshot / restore ───┘                  ↓
                                  restore parent state → after-command
```

`case` expands its subject once, then expands patterns only as needed. Alternatives
after a match are skipped. `;;` ends selection, `;&` runs the next body without
expanding its patterns, and `;;&` resumes matching at the next clause.
`before-case-pattern` includes the saved `subject` and zero-based `clause` and
`pattern` indexes. `case-selected` precedes its body and includes the clause index.
Snapshots preserve these decisions and do not repeat completed substitutions.

Patterns support `*`, `?`, escapes, bracket lists, negation and ranges. Quoted
wildcards remain literal. Matching uses Unicode code points for valid UTF-8,
and bytes in C/POSIX locales or for malformed input. Named classes such
as `[:alpha:]`, `[:digit:]` and `[:space:]` follow Unicode classifications unless
`LC_ALL`, `LC_CTYPE` or `LANG` selects `C`/`POSIX`, in that precedence order; empty
settings defer to the next variable. Those two locales select ASCII classes.
Pathname traversal saves its selected class locale across pauses and signals.
The same classes apply to case conversion, edge removal and replacement.
Backslash-quoted class names such as `[:a\lpha:]` retain their meaning. Unknown
names contribute no matching characters; other members of the bracket expression
still match, and negation applies normally. Checkpoints preserve these patterns
through pathname filtering, replacement and signal delivery.
Extended patterns are always supported in `[[ … ]]` comparisons. Use
`shopt -s extglob` to enable `?(…)`, `*(…)`, `+(…)`, `@(…)` and `!(…)` in pathname
expansion, case selection, parameter removal/replacement, and case conversion.
Nested alternatives preserve quoting and use the same cumulative work budget.
Collating symbols such as `[[.a.]]`, `[[.newline.]]` and `[[.hyphen.]]` match a
single character, including in range endpoints (`[[.a.]-[.c.]]`). They follow the
selected byte or Unicode mode and case-folding options. Malformed and unknown
symbols retain Bash's matching behavior. Equivalence classes such as `[[=a=]]`
also support byte and Unicode matching. Their failed probes retain Bash's
input-dependent bracket continuation, including inside extended groups.
Replacement searches preserve the pattern's original fixed width even when
that continuation changes its match. Locale-dependent range ordering and
language-specific equivalence are still being implemented.

Enable the option before the input unit containing extended syntax is parsed:

```bash
shopt -s extglob
printf '%s\n' @(report|summary).txt
value=abbac
printf '%s\n' "${value//+(a|b)/X}" # Xc
```

Checkpoints retain the parsing option for every source unit, including evaluated
and streamed source. Already parsed functions use the current option when they
match patterns. A pathname walk retains its selected options even if a signal
changes them while paused. Each extended alternative enforces leading-period
rules: `@(.hidden|*)` admits `.hidden` explicitly without admitting every hidden
file through `*`. The default
`maxPatternSteps` ceiling is 1,000,000 units, charged for input size, compilation
and matching work. It is cumulative across patterns, child scopes and restores.

Parameter transforms support `${value@P}` (prompt expansion), `${value@Q}` (reusable shell quoting), `${value@E}`
(backslash escapes), `${value@U}` (uppercase), `${value@u}` (uppercase first
character), and `${value@L}` (lowercase). Case mappings follow the same locale
precedence as patterns. Quoting distinguishes an unset value from an empty one.
Positional transforms apply to each selected argument; assignment contexts and
indirect references retain their Bash joining rules.

Prompt expansion decodes shell prompt escapes, then expands parameters,
arithmetic and command substitutions. `shopt -u promptvars` disables those
expansions while retaining prompt escapes. `prompt-enter` and `prompt-leave`
mark each selected value; substitutions retain their usual command boundaries.
Decoded text, selected array operands, timestamps and completed substitutions
survive pause and restore. Ordinary expansion errors report a diagnostic and
return the decoded prompt; readonly assignment and arithmetic nounset errors
retain their fatal behavior. Array default assignments evaluate their subscript
again when assigning, with both passes saved independently. Malformed command
substitutions preserve the outer diagnostic and the child parse separately;
complete child input lines can finish before a later syntax error.

```mermaid
flowchart LR
  A[prompt-enter] --> B[Decode escapes]
  B --> C[before-prompt-read]
  C --> D[Read virtual identity]
  D --> E[after-prompt-read]
  E --> B
  B --> F[Expand through saved AST frames]
  F --> G[prompt-leave]
```

Identity escapes use the virtual filesystem and supplied environment.
`\u` resolves `predicateIdentity.effectiveUid`, then `EUID`/`UID`, through
`/etc/passwd`; without a UID it uses `USER`/`LOGNAME` or `sandbox`.
`\h`/`\H` read `/etc/hostname`, with `HOSTNAME` or `localhost` as fallback.
These reads pause before and after access and share the input/read budgets.
`\l` uses `TTY` (or `tty`), `\s` uses `argv0`, and `\v`/`\V` use the virtual
`BASH_VERSION` (default `5.2.0`). Clock escapes and `\D{format}` use the supplied
`TZ` and time locale, defaulting to UTC and C. Date formats preserve raw bytes,
unknown directives, byte widths, and localized standalone month names. Like Bash,
a date escape expands to empty text when its result exceeds 127 bytes; completed
text and the original timestamp survive a pause. `\w`/`\W` use the virtual working
directory, `HOME` and `PROMPT_DIRTRIM`. Trimming accepts signed decimal counts
and Bash-compatible whitespace; `HOME=/` leaves the root directory as `/`.
Prompt nesting shares `maxSyntaxDepth`,
with a default ceiling of 128; cumulative work budgets also survive restore.

Identity file acquisition has `before-file-open`, `file-open-started` and
`after-file-open` boundaries. Live restore transfers `fileOpenings`; a started
acquisition in a fresh process requires `fileOpenRecoveries` returning the
equivalent retained file. Pausing does not wait for the backend open to finish.
KILL cancels acquisition before the enclosing command runs. Completed unavailable
results keep their fallback, while unexpected backend errors fail execution.
Identity file loading retains its descriptor and captured bytes. Each read has
`before-file-read`, `file-read-started`, and `after-file-read` checkpoints;
`before-close` precedes release. Pending reads allow pause and progress in sibling
pipeline stages. Restore supplies retained `files` and explicit recovery for
reads started in another process. Unavailable identity files retain fallback
selection across recovery, while byte limits and cleanup failures stop execution.

Unknown transforms such as `${value@Z}` follow Bash's expansion order: unset
values produce no text, `set -u` reports an unbound value, and set values pause
at `before-parameter-transform` before reporting a bad substitution. Commands before the expansion and EXIT traps
still run. The selected binding and failure survive snapshot restoration.
Closed but invalid expansions such as `${x!bad}` and `${#x:-fallback}` pause
at `before-bad-substitution` when reached. An unused default branch leaves
them unevaluated.
Missing subscript brackets retain Bash's quote-extraction order: earlier
substitutions in the same quoted word do not run, while earlier arguments do.
A bad substitution discards the current input unit; the next line can continue
unless errexit requires an exit. In external-command redirections, the failure
belongs to that command, so its following list and ERR handler can run. Malformed
`$(...)` uses status 2 with errexit and status 1 otherwise; unterminated backticks
and parameters retain status 1. These decisions survive restoration before or
after the diagnostic.
Fatal transform and nounset errors keep their distinct exit behavior.

`${value@a}` reads the binding's attributes: `a` for indexed arrays, `A` for
associative arrays and `x` for export. Array vectors repeat their attributes per
element. Declared-but-unassigned arrays retain one attribute entry; assigned
empty arrays retain an empty vector. Scalar and element reads can inspect
unassigned bindings unless nounset requires a value. Attributes selected before
`before-parameter-transform` survive later signal changes to the binding.

`${value@A}` produces reusable assignment text, including supported attributes.
`${array[@]@A}` includes all array keys and values; `${array[index]@A}` captures
that element as a scalar assignment to the array's name. `${@@A}` produces a
`set --` command for positional arguments. Assignment contexts retain one string
that can be passed to `eval`; command arguments follow Bash's quoting and IFS
rules. Selected values, keys and attributes survive pauses and signal handlers.

```bash
items=([3]="three words" [8]=eight)
saved=${items[@]@A}
unset items
eval "$saved"
```

`${array[@]@K}` renders the selected array as quoted key/value text.
`${array[@]@k}` produces separate alternating keys and values; `[*]` joins them
using IFS. Scalar elements and positional arguments use reusable shell quoting
for both operators. Array kind, order, keys and values are captured before the
transform checkpoint. Raw byte values survive quotation and subsequent `eval`.
Transform assignments use the first IFS byte in C/POSIX locales and the first
character in Unicode locales.

`before-parameter-transform` pauses after selecting the input and before doing
the transformation. A signal cannot replace an already selected operand.
`parameter-leave` retains the result, so restoration does not repeat conversion.
Input scanning and rendered output consume the cumulative `maxPatternSteps`
budget. UTF-8 decoding preserves BOMs; invalid UTF-8 retains its exact bytes.
Quoted braced positional expansions preserve Bash's byte splitting when a
multibyte IFS occurs inside a result. Plain `"$@"` keeps its usual argument boundaries.
Malformed-byte case conversion follows Bash's partial decoder state, including
its distinction between omitted and explicit case patterns.

```text
parameter-enter → save input → before-parameter-transform → parameter-leave
                                     ↑                           │
                                     └── snapshot / restore ─────┘
```

`shopt -s nullglob` removes unmatched pathname patterns; quoted words remain
literal. Removing every redirection target produces an ambiguous-redirection
error before any file opens. `shopt -s dotglob` includes hidden entries even when
the component does not begin with a literal dot. `.` and `..` remain excluded by default.
`shopt -u globskipdots` permits `.` and `..` when the component starts with a
literal dot, including an escaped dot. `dotglob` and bracket-dot patterns do not
select those entries by themselves. `shopt -s globskipdots` restores the default.
Implicit dot entries are considered only after a successful directory read;
restoring a failed lookup does not invent them even if the path now exists.
`shopt -s nocaseglob` compares wildcard-containing components without case
sensitivity; literal directory and leaf components still require exact spelling.
Matched paths keep the original filename bytes. Use `shopt -u` to disable any
of these options.

`shopt -s failglob` rejects unmatched pathname patterns before dispatch and
before opening their redirection targets. It takes precedence over `nullglob`.
`before-glob-error` exposes the selected pattern before its diagnostic is written;
restoring that boundary keeps the failed result even if files or options change.

An expansion error discards the rest of the current input unit, including `||`
fallbacks and semicolon-separated commands. A later top-level newline can
continue with status 1. `eval`, sourced files and traps have their own input
units. Errors inside subshells, substitutions and pipeline stages end that child
scope. `set -e` exits on the failure, except when a tested `eval` or source
invocation suppresses it. Existing unwind boundaries preserve local-variable and
descriptor cleanup.

```text
unmatched pattern → before-glob-error → diagnostic → before-unwind …
                          ↑                                │
                          └──── snapshot / restore ────────┘
                                     ↓
                         next input unit / scope exit
```

`shopt -s globstar` makes an exact unquoted `**` path component recurse through
zero or more directory levels. `**/*.txt` searches descendants; `**/` selects
directories. Three or more stars keep ordinary wildcard behavior. Quoting the
component keeps it literal. `dotglob`, `nullglob`, `failglob` and `nocaseglob`
continue to apply.

Recursive descent inspects entries without following directory symlinks.
Explicit suffix components can still traverse a symlink, as in
`**/link/*.txt`; Bash also permits a following wildcard to inspect those links
when `**` has a prefix. Adjacent `**` components share one walk. Separate
recursive routes retain Bash's duplicate results and byte ordering.

Directory listings, pending entry inspections and selected descent routes are
saved in the glob frame. `before-glob-stat` and `after-glob-stat` surround each
recursive inspection; the directory events surround each read. Completed
listings are not re-read on restore. Entry, pathname-byte and pattern-work
ceilings remain cumulative across all recursive levels and resumes.

An unavailable directory open contributes no matches. If a directory becomes
unavailable after opening, traversal retains pages already read; a recursive
pattern can still select its zero-level prefix. Checkpoints distinguish an open
failure from a read failure and preserve whether implicit dot entries were
observed through a successful page. Changing access before restore affects later
reads, without repeating completed or denied reads.

Directory handles and inode references remain owned across page checkpoints and
are released at the saved close boundary.
Release failures, unexpected I/O errors, malformed pages, invalid or cycling
pagination cookies, cancellation and resource-limit failures stop execution.
A simultaneous read and cleanup failure preserves the original read error.

Each glob captures these settings with its directory and locale at `glob-enter`.
Signal handlers can change the shell's settings while traversal is paused;
the current glob finishes with its saved settings and later words use the new
values. Subshells, substitutions and pipeline stages isolate their changes.

`set -f` or `set -o noglob` leaves pathname patterns literal in command words and
redirection targets. `set +f` or `set +o noglob` enables expansion again. Field
splitting, `case` matching and parameter pattern operators keep their normal
behavior. Functions and sourced scripts share the option; child scopes and
pipeline stages inherit independent copies. Checkpoints retain each scope's
setting. A directory traversal already selected before a signal completes with
its saved progress; the changed option applies when the next word reaches pathname
expansion.

```text
save subject → before-case-pattern → expand / match → case-selected → body
                      ↑                   │                          │
                      └── next pattern ───┘             ;; / ;& / ;;&
```

Sourced files execute in the current shell. A filename without `/` searches
`PATH`, then the current directory; executable permission is not required.
`before-source-read` pauses before opening or reading the supplied `path`.
Source acquisition uses `before-file-open`, `file-open-started` and
`after-file-open`. The source frame retains PATH and its search cursor, so a
restored search never retries a completed acquisition. Live recovery transfers
`fileOpenings` alongside `files`; a started acquisition in another process
requires `fileOpenRecoveries`. The callback supplies the retained file even if
the original pathname has changed. Pending opens permit pause and sibling
pipeline progress. Signal handlers wait until acquisition finishes; a signal
before `before-source-read` advances can still change PATH. KILL cancels pending
acquisition and releases any late handle before completing its unwind.
Regular files retain their loading descriptor and captured bytes across
`before-file-read`, `file-read-started`, `after-file-read`, and `before-close`.
A pending backend read permits pause and lets sibling pipeline stages progress.
Restore transfers `files`; a read started in another process requires explicit
`fileReadRecoveries`, just like other descriptor reads. `source-enter` identifies
the selected absolute path after reading and closing it, before parsing or
installing arguments. The snapshot retains those bytes: editing or removing the file afterward does not
change the saved execution. A later separate source command reads the file again.

Supplied arguments temporarily replace positional arguments. Without arguments,
the sourced script shares them, including `shift` changes. `return` exits the
nearest active source or function. `source-leave` pauses before restoring source
arguments and temporary prefix assignments. Functions, ordinary variables and
directory changes made by sourced code persist in its calling shell. Source reads
consume `maxInputBytes`; source frames share `maxCallDepth` with functions, eval
and handlers. Filesystem read failures return status 1; malformed syntax reports
its shell diagnostic. Invalid UTF-8 bytes retain their original spelling.
Cancellation, limits, invalid backend responses and cleanup failures fail
the execution.

```text
before-source-read → checkpoint open → checkpoint reads → before-close → close
                                                                    ↓
after-command ← restore arguments ← source-leave ← body ← source-enter
```

Parameter defaults distinguish unset variables from empty strings. `-` uses its
word when the parameter is unset; `:-` also uses it for an empty value. `+` uses
its word when the parameter is set; `:+` requires a nonempty value. Unselected
words run no substitutions. Nested defaults retain quoting, positional argument
boundaries, partial fields and completed captures across snapshots.

`parameter-enter` pauses before checking the named parameter. `parameter-leave`
pauses after the selected value or word has expanded, before attaching it to its
parent word or applying an assignment/error. Both events include `name`. A signal handler can change variables at
these boundaries; a selected or completed expansion is never recomputed.

```text
parameter-enter → select value or word → nested expansion boundaries → parameter-leave
        ↑                                          │                         │
        └────────────── snapshot / restore ────────┘                         ↓
                                                              continue parent word
```

`${name=word}` assigns when unset; `${name:=word}` also assigns when empty.
The selected word expands once as a scalar, retaining spaces in the stored value.
The outer expansion then applies its own quoting: `${name:="a b"}` produces two
arguments when unquoted, while `"${name:=a b}"` produces one. Assignment preserves
export attributes and active local scope. `parameter-leave` precedes the write,
so a snapshot there retains the chosen value without applying it yet. Special
parameters can use their existing value, but cannot receive an assignment.

`${name?message}` exits the current shell scope when unset; `:?` also rejects an
empty value. The selected message expands once, and `parameter-leave` pauses before
the diagnostic and exit. Explicit quotes inside the message protect its fields;
quotes around the whole parameter do not. An omitted message uses a default
diagnostic; an explicitly empty message stays empty. Errors return status 1 and
run that scope's EXIT handler before unwinding locals and retained redirections.
An error inside a substitution, subshell or pipeline stage stops that child;
normal parent status handling still applies. Neither `!` nor `||` rescues an
expansion error within its failing scope. An explicit exit from an EXIT handler
may override the status; an expansion error inside that handler stops it while
preserving its original status.

`${!ref}` reads the parameter whose name is held in `ref`. Targets can be scalar
variable names, positional numbers and the supported special parameters `?`, `#`,
`@` and `*`. Defaults, assignments, slices, case conversion, replacement and edge
removal also work through a reference. Assignments update the selected target.
Invalid references fail before expanding their fallback; nounset diagnostics and
EXIT cleanup remain resumable. Indirect references to array vectors, such as `ref='items[@]'` followed by
`${!ref}`, retain their selected target across checkpoints. `[@]` and `[*]`
keep their normal splitting, substring and transformation behavior, including
`${!ref@a}` and `${!ref@A}` for integer arrays.

Scalar array targets also work: `ref='items[i++]'; value=${!ref}` selects an
element through saved subscript-expansion and arithmetic frames. Indexed,
associative and raw-byte keys survive checkpoints, including command
substitutions inside the subscript. A `parameter-reference` event exposes the
original target before evaluation and the selected key after evaluation.
Transformations retain Bash's second lookup where required: for example,
`${!ref^^}` evaluates `i++` twice when the first selected element is set. Both
passes are saved, so restore does not repeat completed arithmetic or commands.
Invalid targets reject before embedded commands run. Default assignment to an
unset indirect array element rejects as it does in Bash.

Runtime array references used by `read`, `unset`, indirect expansion and
arithmetic strings preserve a literal dollar before quoted text: `a[$'key']`
selects `$key`. Direct source assignments and named descriptor targets still
interpret ANSI-C quotes, so the same spelling selects `key`. Nested parameter
and arithmetic operands inherit the reference context; command substitutions
parse ordinary shell source. Checkpoints retain the parsing context alongside
each dynamic source, including when identical text occurs in both contexts.
Raw-byte keys remain literal across arithmetic evaluation and restore.

Quoted fallback operands in runtime references use Bash's extraction rules:
embedded double quotes are removed before the operand is parsed. Existing
nested substitutions retain their quoting. For example, with `key=selected`,
the runtime target `a["${missing:-$"key"}"]` selects `selected`. Original source
positions remain attached to the resulting commands across restore.

Malformed parameter names inside an expanded reference produce a
`before-bad-substitution` boundary with the rejected `expression`, followed by
a diagnostic and scope exit. Skipped fallback operands do not fail. Checkpoints
retain an admitted failure through signals and EXIT-trap cleanup.

```text
original operand → extract quotes → build AST → expand selected branch
                                                  │
                                           snapshot / restore
```
`parameter-reference` follows `parameter-enter` and exposes the original `name`
and selected `target` (or `null` for an unset reference). Snapshots retain that
decision. A signal can change the target's value before the following selection,
but changing the reference variable cannot redirect the saved lookup. Resolving
references consumes `maxPatternSteps`; restore does not repeat completed lookups.

```text
parameter-enter → resolve name → parameter-reference → select value → apply operator
                                      │
                               snapshot / restore
```

Indirect positional slices and edge removals retain Bash's space joins and empty
argument behavior, including control-marker quoting with empty `IFS`. In
assignments and here-strings, quoted modified `@` vectors join using the first
`IFS` character, falling back to a space when `IFS` is empty. Ordinary `"$@"`,
here-document bodies and case subjects keep their scalar space joins.

`${!prefix@}` lists variable names beginning with `prefix` in sorted order.
Quoted `@` keeps separate arguments; `*` joins names with the first `IFS`
character, including when unquoted with empty `IFS`. Names include visible local,
exported and temporary assignment bindings. Functions and invalid imported names
are excluded. With no matches, quoted `@` produces no fields and quoted `*`
produces one empty field, including under nounset.

`parameter-enter` precedes enumeration; `parameter-leave` retains the selected
names before continuing the word. A signal after selection cannot change that
list. Enumeration and sorting consume the cumulative `maxPatternSteps` budget.

`${#name}` and `${#1}` return the value's length in Unicode code points;
`${#@}` and `${#*}` return the number of positional arguments. `${##}` measures
the number of digits in `$#`, and `${#?}` does the same for the last status.
Unquoted lengths use normal IFS splitting. Unset values have length zero unless
nounset is enabled. Length results already expanded before a pause stay fixed.

`${name:offset:length}` selects a scalar substring by Unicode code points;
omitting `:length` selects the remainder. Offset and length are arithmetic
expressions, including substitutions and variable writes. A negative offset
counts from the end (write a space before it, as in `${name: -2}`); a negative
length selects an end position relative to the end. An end before the start
raises an expansion error. `${1:1:2}` slices an individual positional argument.

`${@:offset:length}` selects positional arguments, keeping separate fields when
quoted. `${*:offset:length}` joins selected arguments using the first `IFS`
character when quoted. Position one is `$1`; position zero includes `$0`. Negative
offsets count from one past the final positional argument. A negative vector
length raises an expansion error. Empty selections preserve normal `$@`/`$*`
quoting rules. Arithmetic uses signed 64-bit values, including Bash's positional
end-overflow behavior.

An invalid slice discards the current input unit and allows the next unit or
its eval/source caller to continue. In an external command's redirection, it
fails just that command, so conditionals and errexit retain their normal behavior.
A saved slice error keeps its selected value, earlier effects and unwind target.

The optional `argv0` creation argument supplies `$0`, defaulting to
`safe-bash-core-durable`. It is independent of `set --`, function arguments and
sourced arguments. Snapshots retain it; restoring with a different creation
option does not change the saved identity. Scalar operators also work on `$0`.

The parameter frame selects the text or argument vector before evaluating indices. Unset variables
skip both indices unless nounset applies; out-of-range offsets skip length
evaluation. Index evaluation uses the existing arithmetic boundaries and budget.
`before-parameter-slice` retains the chosen bounds before slicing, and
`parameter-leave` retains the result. Signals cannot change selected text or arguments or
repeat completed index effects. Scanning and copying also consume
`maxArithmeticSteps` across restores.

```text
parameter-enter → select text → offset → length if needed
                                             ↓
continue word ← parameter-leave ← slice ← before-parameter-slice
```

ANSI-C quoting supports forms such as `$'line\nnext'`, `$'\t'`, `$'\u00e9'`,
and `$'\xc3\xa9'`. Ordinary ANSI-C literals preserve spaces and wildcard
characters, concatenate with adjacent word parts, and do not expand variables
or commands. Control, octal, hex and Unicode escapes follow Bash's decoding;
unknown escapes keep their backslash. Raw escapes such as `$'\xff'` retain their
bytes. Unicode escapes use the parsing locale: `C`/`POSIX` retains non-ASCII
escapes as literal text; UTF-8 retains Bash’s extended and surrogate byte
sequences. Values above `0x7fffffff` become NUL. NUL truncates an ordinary literal.

Quoted compound declarations such as `declare -A 'a=([key]=$(printf value))'`
expand at declaration time. Pauses retain completed element expansions and the
pending replacement; appends expose earlier writes to later elements. Local and
global destinations, attributes, translations and raw bytes survive recovery.
`export` and `readonly` require an explicit `-a` or `-A` flag to interpret a quoted
value as a compound array. Malformed compound text fails before its commands run.

Compound-array words preserve Bash's control-byte quoting across nested
substitutions and recovery, including bytes `0x01` and `0x7f`. Generated quote
escapes consume `maxPatternSteps` before allocation, including initial parsing,
dynamic source and snapshot reconstruction. Recovery retains the original charge
without charging reconstruction a second time.

Inside a double-quoted parameter default, Bash parses decoded text as part of
that default: `"${missing:-$'$name'}"` expands `name`. The core retains the
resulting expansion frames and maps command offsets back to the original source.
Decoded NUL in this context rejects as malformed syntax. Here-document bodies,
including their parameter fallbacks, keep `$'…'` text literal. Here-document
delimiters accept ANSI-C quoting and suppress body expansion like other quoted
delimiters. Raw bytes in double-quoted parameter-default syntax and here-document
delimiters still reject.

Locale quotes (`$"…"`) select GNU MO catalogues through `TEXTDOMAIN`,
`TEXTDOMAINDIR`, `LC_ALL`/`LC_MESSAGES`/`LANG`, and the exported `LANGUAGE`
preference list. Each input unit retains its selected settings. The runtime
checks language/territory/codeset/modifier fallbacks in order and pauses at
`before-translation` and `after-translation` around catalogue reads. Each read
also exposes `before-file-read`, `file-read-started`, and `after-file-read`;
`before-close` precedes releasing the catalogue. A pending read allows pause
and progress in other pipeline stages. Snapshots retain captured catalogue bytes
and their descriptor, with explicit recovery for reads started in another process.
Missing or
malformed catalogues leave the message unchanged. Reads consume the input
budget and are bounded by `maxReadBytes`; catalogue processing and reparsing
consume the pattern-work budget. Catalogue strings use their declared charset
through the runtime's text decoder, with exact ISO-8859-1 handling.

Catalogue acquisition also exposes `before-file-open`, `file-open-started` and
`after-file-open`, for ordinary scripts and streamed source units. Pending opens
acknowledge pause, and KILL cancels them before translated commands execute.
Live restore transfers `fileOpenings`; detached recovery uses `fileOpenRecoveries`
to supply an equivalent retained file. Completed unavailable acquisitions retain
their fallback selection, so restoring does not retry them. The selected locale,
catalogue candidate and AST owner remain fixed through acquisition and cleanup.

Translated words use ordinary parameter, arithmetic and command-substitution
frames. Unclosed translated substitutions fail when their argument is expanded;
preceding commands and EXIT traps retain their normal behavior. `shopt -s noexpand_translation` keeps both translated and untranslated
messages literal. The option takes effect for the following input unit.
Translated here-document delimiters remain quoted and do not execute embedded
substitutions. Snapshots retain selected translations, so restoring a parsed
unit does not read those messages again. Streamed source can pause for a
catalogue before its translated here-document delimiter has arrived.

`${name/pattern/replacement}` replaces the leftmost longest match. `//` replaces
all occurrences; `/#` and `/%` restrict matching to the beginning or end. Omitting
the replacement deletes matches. Unquoted `&` inserts the matched text; quote or
escape it for a literal ampersand. Quotes also protect wildcards in the pattern.
`shopt -u patsub_replacement` makes the expanded replacement literal, preserving
ampersands and backslashes supplied by variables. `shopt -s patsub_replacement`
restores matched-text references; it is enabled by default. Child shells isolate
the option, while function calls share it.
Positional-vector forms transform each argument separately, then apply the outer
quoting and `IFS` rules. An empty pattern does nothing except in anchored forms,
which insert at the selected edge.

Empty extended groups follow Bash's wildcard rules. For an empty value,
`${value/%@()/X}` stays empty while `${value/%?(a)/X}` yields `X`. Ordinary stars
before extended groups also retain Bash's endpoint behavior in `case`, `[[ … ]]`
and pathname filters. Byte and multibyte replacement searches preserve their
respective empty-match behavior.

The AST frame saves the original value, expanded search pattern and partial
replacement. It selects literal or reference interpretation when the replacement
operand begins and retains that choice through signals and restoration. Nested
commands run once when resuming from a checkpoint that
records their completion. `before-parameter-match` pauses before matching and
`parameter-leave` saves the completed result. Set empty values still expand both
operands; unset values and empty positional vectors skip them. Search states keep
the earliest start that can reach each pattern position, avoiding repeated
substring scans. The cumulative pattern budget also bounds replacement output.

`${name^pattern}` uppercases the first character if it matches; `^^` considers
every character. `,` and `,,` provide the corresponding lowercase operations.
The pattern uses the same rules and work budget as `case`. An omitted or unquoted
empty pattern matches any character; a quoted empty pattern matches none.
Positional forms (`${@^^}`, `${*,,}`) transform each argument before joining or
splitting according to its quoting and `IFS`.

Conversion uses the published byte-codec engine's simple Unicode mappings, so
`ß` stays one character and `İ` lowercases to `i`. `LC_ALL`, then `LC_CTYPE`, then
`LANG` select ASCII-only conversion for `C`/`POSIX`; other values use the Unicode
mapping. Pattern character classes retain the ASCII rules described above.

The parameter frame saves the original values before pattern expansion and pauses
at `before-parameter-match` before conversion. Restoring preserves nested pattern
effects and the completed result. Unset variables and an empty positional vector
skip the pattern; a set but empty variable still expands it. `set -u` reports an
unset scalar before evaluating its pattern.

`${name#pattern}` removes the shortest matching prefix; `##` removes the longest.
`%` and `%%` do the same at the end of the value. For example,
`${path##*/}` extracts the final path component and `${file%.txt}` removes a
matching suffix. Matching uses the same bounded Unicode patterns as `case`.
Quotes around the whole expansion protect its result; quotes or backslashes
inside the pattern protect wildcard characters.

`parameter-enter` pauses before operand selection. The frame saves that selection,
expands the pattern once, and emits `before-parameter-match` before matching. `parameter-leave` retains
the completed result before adding it to the parent word. Signals cannot change
an operand already selected or repeat a completed pattern substitution.
Empty/unset scalars and empty argument vectors skip pattern effects; a vector
containing empty arguments evaluates its pattern once. Nounset rejects a missing
operand before pattern effects. Quoted `@` preserves separate results; quoted `*`
joins them with the first IFS character. Unquoted results use normal splitting.
Candidate scans, matching and buffer copies consume the cumulative
`maxPatternSteps` budget, including work across restores.

```text
parameter-enter → save operand → expand pattern → before-parameter-match
                                                        ↓
continue parent word ← parameter-leave ← save removal result
```

With `set -u`, expanding an unset variable or missing positional argument exits
the current shell scope with status 1. Assigned empty strings and empty `$@`/`$*`
remain valid. Parameter defaults and alternatives keep their lazy behavior.
All child scopes inherit nounset; functions, eval and source share option changes.

`before-unbound-variable` exposes the selected name before its diagnostic or exit.
Restoration retains that decision even if a signal handler sets the variable or
disables nounset during the pause. Completed substitutions are retained, and later
parts of the failing word do not run. Cleanup uses the normal EXIT and unwind
boundaries. An unbound error inside an EXIT handler stops that handler while
preserving the status that entered it.

```text
parameter-leave → assign saved scalar → continue parent word
        │
        └──────→ emit saved diagnostic → EXIT handler → resumable unwind
```

Unquoted variable, substitution and selected parameter-word expansions split on
`IFS`. An unset IFS uses space, tab and newline; an empty value disables splitting.
IFS whitespace is trimmed and grouped, while other separators create empty fields
between adjacent delimiters. Literal and quoted text stays intact. Word frames
retain completed fields and pending separator state across nested expansion
boundaries, so resuming midway through a word neither repeats expansion nor adds
an empty field between whitespace and a following separator.

Quoted `"$*"` joins positional arguments with the first Unicode character of IFS
(a space when unset); `"$@"` retains its argument vector. Unquoted forms undergo
splitting; with empty IFS they retain argument boundaries while dropping unquoted
empty arguments. Scalar `$@` assignments join with spaces, while scalar `$*`
assignments use the IFS join character. Ordinary arguments expand first, then
prefix assignments expand from left to right, then redirections are applied.
Prefix assignments affect subsequent prefix values. Completed argument expansions
survive pauses even when a later prefix expansion changes a shell variable.
Command substitutions in a command's prefix inherit earlier prefix bindings as
exported values. Assignment-only statements retain each variable's existing
export flag. These temporary child exports disappear when the substitution returns.

Scalar `name+=value` appends without splitting or pathname expansion, including
with `local` and `export`. A fresh local starts empty; a local already bound by a
function prefix keeps that value. Completed prefix values survive checkpoints,
and substitutions inside an append run once. An unset command-prefix target
starts with an empty base even when its RHS creates that variable; an
assignment-only append reads the value after its RHS finishes. These follow
Bash's scalar behavior.

Indexed and associative arrays retain sparse elements, empty values and raw-byte
keys across checkpoints. Use `a=(one two)`, `a[7]=seven`, `a+=(last)`, or
`declare -A a=([key]=value)`. `declare -a`, `declare -A`, `typeset`, and local array
declarations preserve the surrounding function and child-shell scopes. `-g`
selects a global declaration, including when a local or temporary binding hides
the global. The visible local keeps its value; the updated global becomes visible
when the last shadowing scope returns. Hidden writes survive checkpoints and stay
isolated inside subshells, command substitutions and pipeline stages. `-gp`
listings still read the visible binding. For subscript operands, Bash applies
global array attributes first and resolves the element write through the visible
binding; compound operands inside functions write the global array.
When an associative global receives an untyped `declare -g a=(...)` inside a
function, Bash reconstructs an indexed array from single-quoted operands. The
core retains those quoted values and pauses before replacing the array; explicit
`-gA` keeps associative assignment semantics. Subscript operands in that implicit
reconstruction are quoted arithmetic expressions and diagnose invalid syntax.
Implicit associative-to-indexed `+=` conversions are rejected before changing
the binding, because native Bash exposes uninitialized storage in that case.
`declare -p`, `typeset -p` and `local -p` print
reusable declarations with byte-aware quoting, array kinds and export flags.
Requested names retain their argument order; listings without names sort by name.
`local` listings select declarations in the current function scope. Missing names
return status 1 while remaining requested names still print. `declare -a` and
`declare -A` without operands list arrays of that kind. `declare -x` lists exported
variables. Combined `-r`, `-i`, and `-x` filters select variables with any requested
attribute; `-a` and `-A` additionally require the selected array kind. Requesting
both array kinds without names prints nothing. `-xp` and `+xp` with named operands
print their current attributes without changing them. Local listings include all local declarations regardless
of attribute filters. Bare `declare` and `declare +x` print initialized variables
as reusable assignments, followed by function definitions. Unassigned bindings
are omitted from those bare listings.

`declare -f [names…]` and `typeset -f` print function definitions without running
their bodies or opening their redirections. `-F` lists function names; no-operand
`-F` and `-Fp` print `declare -f name` entries. Explicit names retain their order,
and missing functions return status 1. Each entry has a
`before-declaration-list` checkpoint. Definitions retain quoting, byte literals,
here-documents, compound commands and nested substitutions across restore, and
can be evaluated again. `declare -fr name` and `typeset -fr name` protect an
existing function from replacement, removal and clearing its readonly flag.
Protection survives pauses and is inherited by child scopes; marking a function
inside a child does not change the parent. Failed redefinitions return status 1
and honor `set -e`. Function listings preserve `r` and `x` attributes; combined
`-rx` filters select functions with either attribute. Each named attribute change
has a `before-declaration` checkpoint. `readonly -f` provides the same protection.

`readonly name[=value]`, `declare -r`, `typeset -r`, and `local -r` protect scalar
and array bindings. Protection survives checkpoints, local/global scope changes,
subshells and background tasks. `readonly` inside a function protects the visible
binding; `local -r` creates a local one. An inner function can shadow an outer
readonly local. `readonly -p` lists protected bindings; named operands still mark
those bindings. `-a` and `-A` select indexed and associative assignments. Listings
and `${value@a}`/`${value@A}` preserve the `r` attribute.

A name reference to an array element selects that element for assignment and
append. `declare` prepares its array type before evaluating the key; an invalid
index leaves a valid array and returns status 1. `readonly` cannot protect an
individual element: use the array name to protect the whole binding. Through an
element reference, plain `readonly` performs the assignment and reports an
invalid identifier; explicit array flags protect the array before the attempted
write, matching Bash. These prepared states and diagnostics survive restore.

Rejected writes follow each operation's shell behavior: a plain assignment exits
the current shell scope, a declaration reports failure, and a rejected temporary
command assignment still allows the command to run. Earlier assignments and RHS
effects retain their normal ordering. Pausing between evaluation and assignment
does not bypass protection added by a trap. `read`, `unset`, arithmetic, loop
variables, descriptor variables, `wait -p`, `getopts`, and directory changes also
respect their operation-specific rules. Regex capture replacement clears
protection on `BASH_REMATCH`; `mapfile` can continue through a retained array
target after a callback marks it readonly, matching Bash.

`declare`, `typeset` and `local` accept `-x` to export a binding and `+x` to clear
its export flag. `-gx` and `-g +x` retain global export changes while a local or
temporary binding hides the global, applying them when that scope returns.
Compound operands update their arrays during argument expansion; export flags
change during builtin dispatch, after later argument substitutions have run.
With both `-x` and `+x`, removal wins. Prefixed scalar declarations using `-x`
promote the temporary value to the visible binding; combining `-x` and `+x` in
that case preserves the visible binding's previous export flag.

Declared-but-unassigned scalars and arrays stay distinct from assigned empty
values, including across local scopes and checkpoints. For example, `declare -a a`
prints without `=()`, while `a=()` prints with it. Under `set -u`, arithmetic reads
of the former fail as unbound; initialized empty arrays evaluate to zero.

Associative compound assignments accept explicit entries such as
`a=([key]=value)` or alternating keys and values such as `a=(key value other next)`.
The first entry selects the form. Their words expand as scalars without field
splitting or pathname expansion, including `"$@"`. An unmatched final key gets an
empty value. Invalid empty keys and unkeyed entries in the explicit form produce
diagnostics and continue with later entries; `before-array-error` pauses before
each diagnostic. Selected keys, expanded values and entry cursors survive restore.
Ordinary assignments reject empty associative keys before expanding their values,
retaining the original entry in the diagnostic. Declarations expand their operands
first and report the selected quoted key and value.
Unkeyed entries in an explicit associative list retain their source spelling and
never expand, including command substitutions and parameter assignments.
Bracket words such as `[missing]` remain ordinary array values unless followed by
`=` or `+=`; their quoting, whitespace and pathname expansion survive recovery.
Indexed entries reselect their subscript, value and append operation after expansion.
An expanded bracket that becomes an ordinary word uses the next implicit index;
an empty expanded subscript reports its completed operand without writing.

Standalone associative appends expose each completed entry to later expansions:
`a+=(key new other "${a[key]}")` sets both entries to `new`. Declarations such as
`declare -A a+=(...)` expand that compound operand before applying its writes. Completed
standalone append entries also survive a later expansion failure and remain
visible to EXIT traps. Fresh local arrays start empty, preserving the caller's
array for restoration when the function returns.

Compound declarations run during argument expansion. For example,
`declare -a a=(new) b="$a"` gives both arrays the value `new`. Prefix assignments
are supported, including `x=temp declare -A a=([key]=value)`, and run after the
compound operand finishes:

```text
expand compound → checkpoint and assign → expand later arguments
                → expand command prefixes → dispatch
```

Each completed stage survives restore. A same-name temporary assignment can
replace a local declaration's value: `a=temp local -A a=(key value)` leaves an
empty exported local associative array, matching Bash. Incompatible local
conversions diagnose and let the builtin continue; incompatible global compound
conversions exit after their operands expand, before command prefixes run.

Element declarations such as `declare -a a[$key]=$value` expand the key and then
the value while preparing arguments. All element operands expand before their
writes, so `a=old; declare -a a[0]=new b[0]="$a"` stores `old` in `b[0]`.
Prepared operands survive signals and checkpoints. A function shadowing the
builtin receives the expanded `a[index]=value` argument.

```text
expand key → expand value → prepare remaining operands → expand prefixes
           → dispatch → checkpoint and write each element
```

A prefixed indexed declaration cannot reinterpret an existing associative
array: the command returns status 1 and preserves the original array.

`${a[index]}`, `${a[@]}`, `${a[*]}`, `${!a[@]}` and `${#a[@]}` read elements,
vectors, keys and counts. Indexed vectors use numeric index order; associative
vectors preserve Bash's bucket order, including collisions and table growth.
Snapshots retain that order and capacity across replacement and function returns.
Negative indexed subscripts count from
the last element. Sparse array slices select by index, and parameter defaults,
assignments and transforms retain their ordinary expansion boundaries.
`unset 'a[index]'` checkpoints expanded subscript text and arithmetic mutations
before removing the element. Arrays remain absent from host command environments.

Array values and subscript expansions are saved separately. Completed
substitutions and arithmetic writes are not repeated after restore.
`before-array-assignment` precedes declaration binding changes, array clearing or an element write;
`before-declaration` precedes each declaration operand;
`before-declaration-list` precedes each declaration read and output;
`before-unset-element` precedes removal.

Exported variables and functions reach registered commands, together with that
command's prefix assignments. Supplied environment entries retain their names and values
across snapshots, including names that shell assignment syntax cannot express.
Passing `context.env` to another execution also preserves byte-named entries.
Inherited entries whose names are not shell identifiers stay outside shell
variables and take precedence over exports with the same name. `exec -c` omits
them. Environment names containing NUL or `=` are rejected at construction.
`export name` marks even an unset variable for future export;
`export name=value` accepts spaces without field splitting. `export -n name`
removes the export attribute while retaining its value. `unset` removes a variable
or, if no variable exists, a shell function. Use `-v` or `-f` to select one kind.
Local variables and their export attributes return to their caller's values when
a function returns; child scope edits stay in that child.

`export values=(one two)` assigns an array during argument expansion, with a
checkpoint before each write. Inside a function it updates the visible binding;
a new export remains available after the function returns. `-a` and `-A` select
indexed and associative arrays for assignments and filter listings. With both
flags, scalar assignments select indexed arrays, compound operands select
associative arrays, and listings have no matching type. Existing associative
arrays retain their type inside functions, including append; this avoids Bash
5.2's implicit retyping and nondeterministic heap bytes in that case.

Bare `export`, `export -p` and `export -n` print exported variables in sorted,
reusable declaration form, including unassigned bindings and arrays. Listings
read the visible shell bindings and ignore temporary command-prefix values.
With operands, `-p` still exports those names; `-np` removes their export flags.
Every operand pauses at `before-declaration`, and every listing entry pauses at
`before-declaration-list`. Completed writes and partial streaming output survive
restore. Function export uses `export -f` and `declare -fx`, described below.

For a name reference to an array element, an assignment updates that element;
append reads its previous value. A bare export leaves the subscript unevaluated.
Bash reports an invalid identifier for the element export without changing the
command status; `-n` suppresses that diagnostic and preserves the array's export
attribute. Explicit `-a` or `-A` assignments prepare and export the array before
evaluating its subscript, after checking readonly and conversion errors. An
invalid subscript leaves that prepared array intact and returns status 1.
Negative indexed subscripts must resolve to an existing nonnegative index;
unquoted `@` and `*` require explicit associative assignment. Quoted and computed
associative keys keep their literal meaning. The selected target or failure
survives a pause even if a signal retargets the name reference or changes the array.

`read`, `getopts`, and `printf` also reject invalid element references without
creating an invalid array entry. Their diagnostics retain the original target.
`read` stops assigning later destinations after the failure; `getopts` retains
its scan position and publishes option arguments in the normal order. A signal
cannot turn an already rejected selection into a successful write after resume.
`select` applies the same checks to its loop variable and skips the loop body
when its destination is invalid, preserving the menu, prompt, and input already
consumed. Quoted and computed associative keys remain valid destinations.
Coprocess PID publication also skips rejected destinations. The child still
starts normally, and `$!` remains available for `wait` and signal delivery.
Opening `{fd}` through a name reference assigns the opened descriptor to its
scalar or array element destination. `before-descriptor-variable` pauses before
resolving that destination; subscript checkpoints retain the opened resource.
Readonly or invalid destinations fail without running the command body, and
restore never opens or truncates the resource a second time. Bare `[@]` and
`[*]` in a descriptor name reference are invalid even for associative arrays;
quoted or computed keys still select literal entries.

`cd` checks that its destination is a directory and that the supplied filesystem
allows traversal before changing shell state. Its default logical mode keeps
symlink spelling; `-P` follows the physical path. No operand selects `HOME`;
`cd -` selects `OLDPWD` and prints the destination. Relative operands can search
`CDPATH`; a nonempty matched entry also prints the destination. `PWD` and `OLDPWD`
retain their export attributes, and `set -a` exports the updated bindings.
Groups and functions share the
working directory; subshells, substitutions and pipeline stages restore it.
The working directory is a saved absolute path. Directory identity across an
external rename is not retained; the host must keep filesystem names consistent
with the checkpoint.

```text
before-dispatch → resolve directory + check access → update cwd/PWD → after-command
       ↑                                                                   │
       └────────────────────── snapshot / restore ─────────────────────────┘
```

Pipeline stages run concurrently through a scheduler. Each stage keeps its own
AST frames, shell state and pending command I/O. Pipes retain unread bytes and
partially completed writes across checkpoints. `pipeline-stage-enter` precedes
installing a stage; `pipeline-stage-leave` precedes its endpoint cleanup. Both
include a zero-based `index`; child events also include their `task` identifier.
`before-pipe-close` precedes an endpoint release. A simple external stage closes
replaced pipe endpoints before dispatch, so a downstream reader can reach EOF
while that command continues using its redirected file.

Stage variables, functions, positional arguments, locals and caught traps are
isolated by default. Each stage inherits the status from before the pipeline. By default,
the final stage determines its status. With `pipefail`, the rightmost nonzero
stage status wins. `!` applies once to that result. Closing the last reader
rejects producer writes with EPIPE; an uncaught EPIPE gives that stage status
141. This supports `yes | head -1` without retaining the producer's entire output.

With `shopt -s lastpipe`, a foreground pipeline's final stage runs in its caller's
shell when job control is inactive. For example, `producer | read value` leaves
`value` available to the next command. Functions, locals, traps, and loop control
also share that shell. An explicit subshell still isolates its body. Direct
asynchronous pipelines keep all stages isolated; a foreground pipeline inside a
background compound can use that compound's shell.

```text
producer task ── bounded pipe ──► final stage on caller's AST stack
      │                                   │
      └──────── snapshot / restore ────────┘
```

The pipeline selects this behavior before its first stage event, so a later
option change cannot move an active stage into another shell. The final stage
keeps the same enter/leave checkpoints, restores the caller's stdin on completion,
and preserves other descriptor changes. `break` and `continue` wait for preceding
stages; `return` lets the caller continue while those stages finish. Their saved
frames and pipe ownership survive that return, including repeated calls to the
same function. Ordinary shell exit also preserves preceding-stage effects while
the execution drains its remaining tasks.

`jobs` lists these producers while the final stage runs and after it returns,
using their stage identities without selecting them as the current background
job. `jobs -l` lists every producer; `jobs -p` reports the first one's identity.
An explicit `wait %1` or producer identity waits for completion and returns the
preceding pipeline's status, including its selected pipefail rule. Plain `wait`
and `wait -n` skip these foreground producers. Job signals still reach remaining
stages after the first producer has completed. Checkpoints retain the job's
listing, wait progress, and per-stage stop and completion observations.

`&` starts an entire AND/OR list as a cooperative child with isolated shell state.
`before-background` pauses before creation; `background-started` identifies the
new task, and `$!` retains its logical identifier. Default child stdin is empty;
explicit input redirections replace it. Child jobs inherit the visible `$!`,
while each shell can wait only for its own children.

`set -m`, `set -o monitor`, and `shopt -o monitor` retain monitor mode across
checkpoints and child scopes. `local -` restores it when a function returns.
Host-delivered stops are observed immediately by the cooperative scheduler.
Ordinary waits report an observed stop without consuming the eventual completion,
even after monitor mode is disabled. `wait -n` ignores stopped jobs; `wait -f`
waits for termination. Selecting an already stopped job by jobspec warns once.
A pending `-p` assignment retains its selected observation even if the job
continues and finishes during subscript expansion.

`bg [jobspec…]` resumes stopped jobs in the background. It preserves selection,
printed output and queued continuation signals across checkpoints. `before-bg`
precedes each selection; `before-job-resume` follows the announcement and pauses
before any continuation signal is queued. A pipeline resumes as a process group;
nested jobs started with their own job control remain separate. `$!` becomes the
selected job's first process, matching Bash. Running jobs succeed with a diagnostic;
terminated jobs and jobs launched without job control fail.

With monitor mode enabled, external commands, subshells and pipelines have a
saved foreground owner. `foreground-started` reports their creation before they
run. A stopped command or fully stopped pipeline returns control to the shell
and becomes a selectable job. `fg` or `bg` resumes the same tasks without
rerunning completed commands. Prefix values and open descriptors survive the
calling function returning; file renames keep the original open file. Shell
builtins and functions execute in their calling environment. `$!` keeps its preceding background value. The launch-time
`pipefail` setting persists; `!` changes the original pipeline result and does
not invert a later `fg` result.

```text
command launch → foreground wait → completed
                         ↓
                    stopped job → fg/bg → same command tasks
```

`fg [jobspec]` brings a selected job into the foreground, continues it if stopped,
and waits for completion or another stop. `before-fg` precedes selection;
`before-foreground` follows the announcement; `foreground-enter` retains the
selected job while waiting; `foreground-leave` captures its result. Completed
jobs lose their wait receipts, while newly stopped jobs remain available to `bg`.
`fg` preserves `$!`. A final quoted `&` requests background continuation instead.

A foreground `%job` command uses the same selection, waiting and recovery
boundaries as `fg`. `command %job` also uses this shorthand, even when `fg` is
disabled or a function has the same name. `builtin %job` keeps builtin lookup.
Direct pipeline stages and background launches retain ordinary command lookup;
a final `lastpipe` stage executing in the current shell keeps the shorthand.

Caught signals delivered to the waiting shell run after its foreground job
settles. Terminating that shell cancels its selected process group, including
pipeline stages, and waits for cleanup. Each launch retains its process-group
identity even after intermediate parents exit, so continuation and cancellation
still reach orphaned members. TERM cleanup and KILL escalation survive
restore; nested jobs launched with independent job control remain separate.

The visible monitor option is distinct from active job control: subshells,
pipeline stages and background shells inherit the option but begin with job
control disabled. An explicit `set -m` or `shopt -so monitor` enables it there.
Jobs retain whether they were launched with job control. A command substitution
keeps its private job observations and cannot resume them using `bg`.


`wait` selects running children one at a time and returns zero after all finish.
It warns about stopped jobs and preserves their selectors; bare `wait -f` has
the same behavior. Stopped pipeline statuses follow Bash's first-stage status,
including the internal value 256, which reduces to zero at a child-shell exit.
An explicit exit from a caught signal handler keeps its numeric exit status;
it is distinct from termination by that signal, even when both produce 143.
It clears consumed receipts, retaining the last background job if that job
finished before it was selected and has not been waited for explicitly.
That receipt remains available to a later numeric or job-selector wait.
Numeric operands return the
last selected child's status, retaining completed numeric receipts for repeated
waits. Ordinary numeric operands require a leading digit, accept trailing C
whitespace, and stop on malformed digit-leading values or values above 2147483647.
`-n` also accepts a sign and leading C whitespace in numeric operands.
`-n` selects a not-yet-waited child, optionally restricted by operands;
`-p name` clears a scalar destination before waiting and records the selected
identifier on completion. Array destinations evaluate their subscript once,
when publishing the result. `-f` waits through stops until the selected job
terminates. `%number`, `%%`, `%+`, `%-`, `%prefix` and `%?substring`
select jobs, and ambiguous names diagnose without choosing one. `before-wait`
marks wait preparation, selection and result publication. A caught signal
interrupts a pending wait with `128 + signal`, preserving the child's receipt
for a later wait.
An ordinary wait leaves a completed job selectable by `%1`, `%%`, `%+`, or
`%-` until cleanup; with one visible job, `%+` and `%-` both select it.
An explicit `wait -n` for an already-waited but still visible job returns 127
without an unknown-job diagnostic. Current and previous selectors are saved as
job identities. Stopped jobs take priority, with the most recently stopped job
selected first. Otherwise, creating a background job chooses the latest running
job and its preceding running job; a single job serves as both selectors.
Completion retains the existing markers until cleanup changes the selected
entries. Removing either selected entry chooses the remaining running jobs,
or clears both selectors when none remain. A successful `wait -n` removes that job's
selector immediately, while its numeric status remains available.
Launching an external command, background job, pipeline, subshell, or command
substitution removes notified completed jobs from the visible job table.
Their numeric receipts remain available, and a new job can reuse a freed job
number. Registry commands named `echo`, `printf`, `true`, `false`, `pwd`, `test`,
or `[` follow shell-builtin behavior and do not trigger this launch cleanup.
Cleanup occurs after the corresponding launch boundary and is saved in snapshots.
After selection, a pending `-p` assignment carries its own completed receipt.
A signal handler can consume the job table, enter a subshell, or start another
job without losing the selected result during restore. Checkpoint format 116
records this receipt and job visibility; earlier experimental formats are rejected.

`jobs` lists visible jobs, with `-l` including each pipeline stage's logical
identifier and status, `-p` printing the first stage's identifier, and `-n`
selecting states not yet reported. `$!` identifies the final stage. These
identifiers are reserved before background launch and survive snapshots taken
before any stage has started. Waiting for any visible stage reports the whole
pipeline's status, including `pipefail`. After job cleanup, only the final
stage's numeric receipt remains available. Ordinary numeric `wait -p` publishes
the requested stage; job selectors and `wait -n -p` publish the final stage.
`wait -p` follows references to whole variables when clearing and publishing its
destination, preserving local scope. A signal can change that reference between
the two operations. References to ordinary array elements are removed before
publication, while literal local bindings remain addressable.
Listing a running job does not prevent waiting for it; completion becomes
reportable again. `-r` selects running jobs and `-s` selects stopped jobs.
Explicit selectors bypass these state filters. A pipeline is stopped when all
unfinished stages are stopped; completed stages retain their exit statuses in
long listings. Partial stops still display a running pipeline. STOP and CONT
make the changed state reportable again through `-n`, without retiring the job
or consuming its eventual completion. Snapshots preserve each stage's stop state
and the stopped-job selection order. Substitutions keep their private observation
when the parent continues the actual job.
Explicit listings retire completed, notified selectors before the next operand;
their numeric receipts remain available to `wait`. PID-only listings do not mark
a job notified, but retire one whose completion was already reported.
Reading the next input unit, entering nonempty eval/source/trap input, and
completing another wait remove previously reported jobs from the listing. Their
numeric wait receipts remain available. Newlines inside an already parsed
function or group do not trigger input-unit cleanup. During a CHLD handler,
listings and waits retain the job table until the handler returns. These changes
occur after the corresponding source, trap or wait pause boundary.
`jobs -x command args…` replaces matching `%` selectors with logical job identifiers
and dispatches the resulting command, preserving prefix variables and redirections.
These identifiers refer to durable tasks, rather than operating-system processes.
`before-jobs` marks listing preparation, each subsequent entry and each argument
replacement. Listing and replacement cursors survive restoration, signals and
partial pipe writes. A direct `jobs` pipeline stage lists its inherited job view
without changing the parent shell's notification state. Command substitutions
also retain a private inherited listing, across functions, eval, nested
substitutions and external commands. New children use job numbers after those
inherited entries; inherited listings count toward the saved job limit.
Substitutions also inherit completed numeric receipts whose selectors were already
removed. On entry, completed jobs other than the latest background job lose their
selectors in the private view; numeric waits retain their recorded exit status.
Foreground command, pipeline, subshell and nested substitution completion also
retire reported jobs in that view. Descendant shells preserve their own cleanup
timing, including job-number reuse and repeated waits, across snapshots.
Completion in the parent updates its own receipt while the copied listing keeps
its previously observed state. Explicit subshells and compound pipeline stages
start with an empty job listing. Restore validates each inherited record against
its enclosing shell's source and job identity. Copied listings do not move the
parent's wait receipts into the substitution.
Inside a substitution, waiting for an inherited running identifier or job
selector reports Bash's internal `-1` status without consuming the parent's
receipt. A selector wait updates the private listing; a numeric wait retains
its previous state. `wait -n` first handles owned children, then records a local
zero-status observation when no owned children remain. `-p` publishes the
selected identifier even for the internal `-1` outcome, including array targets.
These outcomes survive signal handlers and restoration. Leaving the substitution
converts an internal `-1` to exit status `255`; the parent still receives its real
child's eventual status. Copied completions already known at entry retain their
recorded status.
Long listings preserve completed stage statuses while a pipeline continues,
and omit repeated status labels when stages share the same state. Terminal job
control remains unfinished.

Child completion and resource retirement are separate. A child can finish while
its descendants continue through inherited pipes and files. Execution drains
those descendants before `run()` settles, retaining the foreground exit status.
`foreground-finished` marks the foreground shell's completion while children
remain; `finished` is emitted only after the last child and owned resource finish.
Pausing or restoring at `foreground-finished` continues the remaining children.
Command substitution waits for its inherited capture writers; children writing
elsewhere can continue after that capture reaches EOF. This also preserves early
reader closure for background `yes | head -1` pipelines.

```text
parent AST ── fork ──► child AST ── completion receipt ──► wait resumes
     │                    │
     │                    └── descendant AST ── releases inherited descriptors
     └────────────────────────────────────────► execution settles
```

A pipeline selects its pipefail setting before the first `pipeline-stage-enter`
event and saves the choice in its frame. A later signal-handler change affects
future pipelines, while the active pipeline retains its selected rule. The frame
saves the rightmost failure independently from the incoming status supplied to
each stage. Stage EXIT handlers contribute their final status. Nested pipelines
and command substitutions inherit pipefail, and child changes remain local.
The completed pipeline result participates in `&&`, `||`, conditions and errexit.

`${PIPESTATUS[@]}` exposes each foreground stage's original status, in source
order. `!` changes `$?` while preserving that vector. Simple commands replace it
with their own status; groups and asynchronous launches preserve the last
completed command's vector. Capture it before running another command:

```bash
producer | consumer
saved=("${PIPESTATUS[@]}")
```

The vector survives checkpoints, child-scope restoration, signal handlers and
foreground job completion. EXIT handlers see the preceding pipeline when an
explicit `exit` ends execution. Explicit scalar or uninitialized local/array
bindings named `PIPESTATUS` retain Bash's shadowing behavior.

`maxPipelineBytes` defaults to 1 MiB per pipe. Consumed bytes are reclaimed;
small writes remain atomic and larger writes retain their partial progress.
`maxTasks` defaults to 128 active child tasks. `maxJobs` defaults to 4096 retained
completion receipts per shell; bare `wait` releases receipts except an unconsumed
last background job that finished before selection. Queued command and shell writes share
`maxPendingBytes` (16 MiB) and `maxPendingOperations` (4096). `maxInputBytes`
counts reads and `maxOutputBytes` counts admitted writes, including intermediate
stages. Restoring can tighten these ceilings but cannot raise them.

`|&` merges a stage's stderr into stdout after explicit redirections. The merge
has ordinary redirection boundaries with `fd: 2` and `target: "1"`. A failed
merge skips that stage's command. Function-body redirections can replace the
inherited merge. Both streams use the same pipe and cumulative output budget.

A redirection on an entire pipeline stage closes a replaced pipe endpoint before
the stage body runs. This includes groups, subshells, loops, branches and function
calls. Descriptor aliases keep their endpoint open. Redirections inside a group
or on a function's definition remain temporary, preserving the pipe for later
commands and cleanup. Whole-stage redirections remain installed for EXIT handlers;
a function invoked directly as a stage also keeps its locals and arguments until
its EXIT handler finishes. Each endpoint close and file release has a pause boundary.

```text
producer AST frames → bounded pipe → consumer AST frames
     queued write       ↑  ↓           queued read
          └──────── JSON checkpoint ──────────┘
                         +
       retained invocations or explicit continuations
```

All registered host commands yield `before-invocation` with a stable UUID
before the handler starts, then `command-started` and boundaries before
and after their queued reads and writes. Persist the first boundary when the host
needs an identity for external-effect reconciliation. Shell diagnostics also pause around
partial writes. A snapshot saves these I/O receipts, but a JavaScript command's
promise stack remains a live host capability. Supply the retained `invocations`
map when restoring a snapshot that contains active host commands:

```ts
const restored = DurableExecution.restore(source, execution.snapshot(), {
  commands, fs, files: execution.files, fileOpenings: execution.fileOpenings,
  directories: execution.directories, directoryOpenings: execution.directoryOpenings, globStats: execution.globStats, descriptorResolutions: execution.descriptorResolutions, directoryChecks: execution.directoryChecks, predicateChecks: execution.predicateChecks,
  invocations: execution.invocations,
});
```

The original handler and its recovery continuation receive this same UUID as
`context.capabilities.invocationId`, using Contracts' existing capability
extension field. Use it to correlate the command with the host's durable record
or an external service's idempotency key.

Restoration validates receipts and transfers ownership. Stale receipts, missing
invocations, incompatible command definitions and busy owners reject before
transfer. The old execution cannot continue using transferred invocations.
To recover in a new process, supply an explicit continuation for each active
invocation UUID using `recoveries`. The original handler is not called. The
continuation receives the original command arguments, environment and cwd with
the new host filesystem and cancellation signal. Its second argument contains
each saved pending I/O request and a `result` promise. Await these promises to
finish queued writes or receive queued reads, then continue the command through
the supplied context. Partial writes resume at their saved offsets and retain
their existing budget charge.

Pipe files opened through a command's filesystem have independent reader/writer
ownership. Opens and closes emit `before-command-open`, `after-command-open`,
`before-command-close` and `after-command-close`, alongside the existing read/write
events. A pipe can be opened for either direction or both, regardless of the
direction of the inherited descriptor. Closing the last writer produces EOF;
closing the last reader gives writers `EPIPE`. Unread bytes remain available if
a reader is reopened while a writer still holds the pipe.

The continuation's third argument contains previously opened pipe handles. Each
has an `id`, original `fd`, `mode` (`r`, `w` or `rw`), and `read(size, signal?)`,
`write(bytes, signal?)`, and `close()` methods. A pending open's `result` resolves
to its handle. A pending close's `result` confirms its release. Use the supplied
handles to continue existing operations; opening the descriptor path again
acquires another handle. A zero-size read returns an empty byte array; a read at
EOF returns `null`.

```text
before-command-open → acquire pipe ownership → after-command-open
                                ↓ snapshot / restore
                     continuation receives saved handle
                                ↓
before-command-close → release pipe ownership → after-command-close
```

Open handles share `maxPendingOperations` with queued I/O. Closing uses the
handle's existing reservation, so a full budget still permits cleanup. Remaining
handles close when the continuation finishes; termination releases them without
starting a deferred continuation. Read/write requests retain their handle IDs,
and close waits for operations already queued on that handle.

```ts
import type { InvocationContinuation } from "@poe-platform/safe-bash-core-durable";

const recoveries = new Map<string, InvocationContinuation>([
  [invocationId, async (context, pending) => {
    // This command had queued its final write before the checkpoint.
    await Promise.all(pending.map(operation => operation.result));
    return { exitCode: 0 };
  }],
]);
const restored = DurableExecution.restore(source, checkpoint, {
  commands, fs, recoveries,
});
await restored.run();
```

For a command waiting on external work, the continuation must reconcile that
work using the host's durable state. It can return a known outcome or continue
the remaining work. A recovery can also replace a prepared invocation from
`before-invocation` if the process crashed after its effect but before saving
`command-started`. Without an explicit recovery, a prepared invocation starts
normally. Missing recoveries for started invocations reject, as does supplying
both a live binding and a recovery for the same UUID.

Restore validates the snapshot before running any continuation. Continuations
start when their AST frames are scheduled; the restored execution can be
checkpointed again before they start. Subsequent live transfers use the new
execution's `invocations` map. Termination releases pending requests and does
not start a deferred continuation merely to cancel it.

JSON does not reconstruct arbitrary handler locals, completed read results or
external work. The host must persist command-specific progress consistently
with the shell checkpoint and stop obsolete workers before recovering. Pending
read results must be consumed by the continuation; writing a fresh copy of an
already queued write would duplicate output. Open files still require recovered
file bindings as described below. Pausing stops scheduler progress and queued
I/O, while host work outside those boundaries may continue.

Here-documents read their bodies after the command line, in delimiter order.
Quoted or escaped delimiters keep their bodies literal. Unquoted bodies expand
variables, parameter operators and `$(…)` when their command is selected;
skipped branches run no substitutions. Quotes in the body remain ordinary text,
and body expansions do not split fields or expand pathnames. `<<-` removes leading
tabs after joining unquoted backslash-newline continuations. At EOF, a missing
delimiter produces a warning and uses the collected body, adding a final newline
to a nonempty unterminated line. An unfinished enclosing compound command still
fails syntax validation. Streamed input waits for EOF before issuing the warning.

`before-source-warning` exposes the original source offset and warning `message`
before writing it. Snapshots retain warning progress, so restoration does not
repeat a completed warning or begin body expansion early.

Malformed substitutions in an unquoted body fail when the body is expanded.
Completed earlier substitutions keep their effects across pause/resume; the
command receiving the failed document is not dispatched. Malformed parameter
fallback syntax fails before evaluating that fallback, including any nested
substitutions inside it. Quoted bodies remain literal.

`before-here-document` precedes body expansion and includes `fd` and `delimiter`.
Nested expansion events retain offsets in the original source. The existing
`before-redirection` event exposes the prepared body in `target` before installing
it. Installed document bytes and input positions live in the snapshot itself;
no filesystem binding is needed. Descriptor aliases share a cursor, including
through child scopes. `before-close` also identifies document buffers before
their owning redirection scope releases them.

`<<<word` supplies one expanded string followed by a newline. It expands parameters,
arithmetic and command substitutions without field splitting or pathname expansion.
Quoting and ANSI-C literals retain their normal word meaning. `before-here-string`
pauses before expansion; `before-redirection` exposes the completed input, including
its added newline, before installation. Functions can retain here-strings on their
definitions and expand them separately for each call. Descriptor aliases and child
scopes share the saved input cursor.

`maxHereDocumentBytes` defaults to 1 MiB across all installed here-document and
here-string buffers, including added newlines.
Consumed bytes remain retained until their scope closes. `maxInputBytes` charges
each read; substitution output also consumes `maxOutputBytes`. Saved ceilings
survive restoration. Documents do not use temporary host files.

```text
before-here-document → expand body → before-redirection → install input buffer
          ↑                │                │                    │
          └──────── snapshot / restore ─────┘                    ↓
                                          saved read cursor → before-close → release
```

`read` consumes a line, assigns its fields, and returns zero when its delimiter or
character count is reached. EOF assigns the remaining text and returns one; an
empty EOF clears its target names. With no names, `REPLY` keeps surrounding spaces.
Named fields use `IFS`, including escaped separators and a final variable receiving
the remaining fields. `-r` preserves backslashes; otherwise backslash-newline is
removed. Local and exported variables retain their scope and attributes, while
read results assigned to a temporary prefix binding stay temporary.

Destinations can select indexed or associative elements: `read 'a[i++]' 'a[i++]'`
assigns two elements in order. Each subscript sees earlier assignments, including
writes to a temporary prefix variable. `before-read-subscript` retains the
unexpanded destination, arithmetic and substitution boundaries retain its expansion,
and `before-array-assignment` precedes the selected element write. A pause after
selection retains that key even if a signal handler changes the index variable.
Invalid destinations stop assignment while preserving earlier writes. Arithmetic
and nounset failures in a subscript exit its shell scope and retain the source
needed to resume error cleanup.

`read -a name` replaces an indexed array with all input fields, starting at zero;
it ignores subsequent variable names. Empty input produces an empty array.
`before-array-assignment` precedes clearing and each element write. Restoring
midway retains installed elements and the remaining fields without rereading.
Associative arrays and invalid array names return status one without replacing
the target. A signal handler changing the target type is checked again before
the next mutation.

`-u` selects a descriptor. `-n` stops after the requested number of Unicode
characters or the delimiter; `-N` ignores the delimiter and field splitting.
Once `-N` is selected, a later `-n` changes the count while retaining those
semantics. Count and descriptor operands accept C whitespace and a sign within
the nonnegative signed-32-bit range. Each `-u` checks the open descriptor table
in option order; a later valid descriptor does not hide an earlier invalid one.
`-d` uses the first byte of its operand, with an empty operand selecting NUL.
Other NUL bytes are skipped. Raw delimiters and malformed UTF-8 retain their bytes.
`C`/`POSIX` locales count bytes; other locales count multibyte input, including
partial characters at EOF. The selected locale survives signal changes.
`-e`, `-s`, `-p prompt`, and `-i text` follow Bash behavior on nonterminal
descriptors: prompts and initial text are consumed without being displayed or
inserted. Their argument expansions still execute once. Terminal input is not
implemented yet.

`read -t seconds` accepts decimal seconds. Expiration assigns the partial input
and returns 142; reaching EOF first returns 1. A positive `TMOUT` supplies the
default when `-t` is absent. Invalid or zero `TMOUT` values disable that default.
Regular-file reads ignore positive timeouts. `-t 0` checks readiness without
consuming input or assigning variables, returning 0 for available input or EOF
and 1 for a pipe that would block. Polling checks whether the descriptor is open,
without requiring read access: a write-only regular file reports ready, and a
pipe writer reports ready when its readers have closed. Captured output sinks
report not ready. File-backed descriptors use SafeFS `probeRead` on their retained
handle, after checking saved read-ahead bytes. Explicit `blocked` or `unknown`
results report not ready. If the backend lacks the operation or returns ENOTSUP,
only a regular file is assumed ready; other device types remain unknown. Backend
errors and cancellation fail the execution. None of these checks consume input,
change the shared cursor, or repeat a recorded poll after restoration.

The read frame saves an absolute wall-clock deadline. Pausing, stopping a task,
running a signal handler, or restoring in a fresh process does not extend it.
Once input is complete, later pauses cannot turn a successful read into a timeout.
The scheduler wakes blocked readers when their deadline arrives and removes the
wake timer when paused or interrupted. Timeout completion uses the ordinary
assignment boundaries; it does not deliver an ALRM trap. Decimal input rounds
to microsecond precision, while wakeup scheduling follows the host's clock and timer
resolution. Hosts restoring on another machine must keep their clocks aligned.
Conversion follows Bash's signed 64-bit seconds component and unsigned fraction:
negative whole seconds reject, while a negative sign on a zero whole-second
component does not negate the fraction. For example, `-.1` selects 100 ms and
`.0000009` selects one microsecond rather than readiness polling.

Special-file reads, including character devices, keep positive deadlines. The
backend receives a cancellation signal when the deadline expires. A successful backend
response arriving after the deadline stays in shared read-ahead for the next
read; the timed-out read assigns only input accepted before expiration. Caller
cancellation and unrelated backend failures still fail execution. The host must
rebind retained device handles when restoring in another process.

`umask` keeps the shell's creation mask, initially `0022`. It accepts octal
modes, symbolic permission clauses, `-S` and reusable `-p` output. Each call
pauses at `before-umask` before reading or changing the mask. Functions share
the caller's mask; subshells, command substitutions, background jobs and pipeline
stages retain their own copies. Redirections apply the current mask when creating
files and preserve the mode of existing files.

Registered commands receive a SafeFS scope with the mask captured at
`before-invocation`. Signal handlers changing the shell mask cannot change an
already-prepared command's permissions. Fresh-process continuations receive that
same saved mask. This filesystem scope borrows the host's backing filesystem;
it owns only the command's handles and references. Completion, cancellation and
shell interruption release those resources without destroying the host filesystem.
Explicit creation modes retain the SafeFS API's exact-mode behavior; commands can
read the standard Contracts `creationUmask` symbol when computing their own modes.

`mapfile` and `readarray` collect records into an indexed array, defaulting to
`MAPFILE`. They support `-d`, `-t`, `-n`, `-s`, `-O`, `-u`, `-C` and `-c`.
An explicit origin preserves existing elements; otherwise the destination is
cleared before input begins. Each record keeps its delimiter unless `-t` is set.
Callbacks receive the destination index and record before assignment, every
selected quantum (5,000 by default). Their shell commands have the same pause
boundaries as other commands, including nested reads from the shared input.

```text
before-mapfile → before-array-assignment (clear) → before-read
  → before-mapfile-callback → callback AST frames → mapfile-callback-leave
  → before-array-assignment (record) → before-read … → after-command
```

Snapshots retain partial records, callback progress, destination indexes and
cumulative input limits. `maxReadBytes` includes records held while callbacks
run nested reads. Callbacks can change existing array elements; unsetting the
whole destination detaches the original target, so subsequent records do not
recreate it or overwrite a replacement. Regular-file read-ahead is discarded
before callbacks and on completion, preserving the consumed offset for the next
reader. Pipes and devices keep unread bytes shared across callbacks and aliases.
An explicit `-u` validates that its descriptor is open when the options are
parsed. A closed default descriptor, a write-only endpoint, or a descriptor
closed by a callback acts as EOF during input, with successful array completion.
Unexpected filesystem backend errors still fail the execution.

`read -t0` checks file readiness without consuming input. Its backend observation
has `before-file-probe`, `file-probe-started` and `after-file-probe` boundaries,
with stable operation and file binding IDs. Pending probes acknowledge pause
and allow other pipeline stages to advance. Accepted `ready`, `blocked` or
`unknown` results stay on the interrupted read's AST frame, so a trap can poll
or read the same descriptor independently. Replacing a descriptor slot does not
change the handle already selected by an outstanding poll.

Pass `files: execution.files` for live recovery. In a fresh process, supply
retained handles and `fileProbeRecoveries` keyed by the saved operation ID. Each
recovery receives `{ fs, file, signal }` and `{ id }`, and returns the recorded
`ready`, `blocked` or `unknown` value. Started observations require explicit
reconciliation; prepared observations may use it too if dispatch occurred before
the next checkpoint was saved. Completed observations need no recovery and are
not sampled again. A probe reserves one pending operation and zero input bytes;
its completed receipt retains that reservation until consumed or unwound.

```text
before-file-probe → file-probe-started → after-file-probe → read status
                           │                   │
                    explicit recovery     saved AST result
```

Filesystem reads yield `before-file-read`, `file-read-started` and
`after-file-read`, each carrying a stable `operation` ID and retained file
`binding` ID. Pending backend reads leave the scheduler free to pause, handle
signals or advance other pipeline stages. The checkpoint records the requested
position, maximum size, deadline and phase; a completed response, including EOF,
is saved before a command consumes it. Completion while paused does not mutate
the checkpoint. Continuing accepts it at the next boundary. Reads through the
same descriptor share one operation and the resulting read-ahead.

Live restoration transfers pending reads with the existing `files` map. A fresh
process must supply `fileReadRecoveries` for every started operation. The core
does not reopen files or automatically repeat uncertain reads. Each recovery
receives the retained filesystem handle, a cancellation signal, and the saved
request. It returns reconciled bytes, an empty byte array for EOF, or `null` for
a timed-out read. The host may explicitly reissue a read when its own record
establishes that doing so is safe.

```ts
const restored = DurableExecution.restore(source, checkpoint, {
  commands, fs, files: recoveredFiles,
  fileReadRecoveries: new Map([
    [operationId, async (_context, request) => {
      return await inputJournal.reconcile(request.id);
    }],
  ]),
});
```

Recoveries run when input or a waiting write needs the operation, after snapshot and
ownership validation. They may also replace a prepared read if a crash happened
between starting the backend and saving the next checkpoint. A recovery for an
expired deadline still runs with an aborted signal so it can return bytes that
were already consumed externally; later reads retain those bytes. Missing,
duplicate and mismatched live operations reject before ownership transfers.
Completed responses need no recovery. The host must stop obsolete workers and
preserve external input position consistently with its shell checkpoint.

Each prepared read reserves one pending operation and its requested capacity
(at most 65,536 bytes) under `maxPendingOperations` and `maxPendingBytes`.
Consumption or descriptor closure releases the reservation. Writes to the same
description wait for a started read to settle; shell writes retain their queued
bytes across checkpoints. Closing a descriptor cancels its active I/O and waits
for the backend to settle before releasing the handle.

File output uses `before-file-write`, `file-write-started` and `after-file-write`
boundaries with stable `operation` and retained file `binding` IDs. A held write
or append leaves the scheduler free to pause and advance other pipeline stages.
Each backend call writes at most 65,536 bytes. Partial results retain their
accepted count and shared file cursor before the next chunk is dispatched.
Builtins and registered commands both retain their unsent output. Reads through
an alias wait for the active write's accepted cursor.

```text
queued output → before-file-write → file-write-started → after-file-write
                        │                  │                    │
                   not dispatched     needs reconciliation   saved result
                        └──────────────── snapshot / restore ───┘
```

Live restoration transfers writes through `files: execution.files`. In a fresh
process, supply retained file handles and `fileWriteRecoveries` keyed by the saved
operation ID for every started write. A recovery receives `{ fs, file, signal }`
and `{ id, position, append, bytes }`. Return the backend's native result:
a positive byte count for an ordinary write, or `{ count, position? }` for an
append, where `position` is the resulting bigint cursor. An append without a
reported position leaves that cursor unknown. The core does not repeat an
uncertain write automatically. A host may reconcile its external receipt or
explicitly reissue the saved request when its own record establishes that this
is safe. A recovery can also replace a prepared operation if dispatch occurred
before its next checkpoint was saved. Completed writes need no recovery.

Each prepared chunk reserves its bytes and one pending operation, in addition
to the owning output request's reservation. These reservations survive restore
and retire on consumption or closure. Output quota is charged once for the
owning request. A command failure or cancelled write retires unsent bytes after
already dispatched I/O settles; accepted effects remain in the file. Stop
obsolete workers and preserve filesystem state consistently with checkpoints.

`before-read` precedes each input step of at most 65,536 bytes;
`before-read-assignment` retains the completed input and precedes each named
destination. Both include `fd`. Snapshots preserve partial characters, escapes,
split fields and the next destination cursor.
File descriptors retain up to one chunk of read-ahead bytes, shared by aliases,
child scopes and later commands. Already buffered bytes survive external file
changes; unread backend content still requires consistent host filesystem state.
`maxInputBytes` charges consumed bytes, including delimiters and removed escapes,
without charging unused read-ahead. `maxReadBytes` defaults to 1 MiB across active
read buffers, including a suspended read while its signal handler reads another
line. Registered commands continue to receive bounded byte chunks.

```text
before-read → consume shared input → before-read-assignment → assign → after-command
     ↑              │                         │
     └── next chunk ┘                         └── snapshot / restore
```

Redirections apply from left to right. `command > /out 2>&1` sends both streams
to one shared file position; `command 2>&1 > /out` keeps stderr on the original
stdout. `<` supplies command input, `>` truncates once, and `>>` uses the
filesystem's native append operation. `2>&-` closes stderr for that scope.
`&>file` and `&>>file` open stdout, then duplicate it onto stderr, with a pause
boundary before each operation. Later redirects can change either descriptor;
both initially share the same file position. `>|file` also truncates once
(`set -C` enables noclobber).
Command arguments expand before redirections; each redirection target expands
immediately before it is applied, including nested substitutions.

`before-redirection` occurs before opening, truncating, duplicating, or closing
the selected descriptor. `after-redirection` confirms the change. Both include
`fd` and the expanded `target`. `leave-redirections` precedes restoring the outer
descriptor scope; `before-close` identifies each retained file `binding` before
release. These boundaries also occur during `return`, `break`, and `exit` cleanup.
File input positions and partial redirection progress survive restoration.

File acquisition for redirections exposes `before-file-open`,
`file-open-started` and `after-file-open`, each carrying a stable `operation` ID.
The checkpoint retains the expanded path bytes, access mode, permissions,
exclusive-create flag and any source descriptor used for `/dev/fd` reopening.
Pending acquisition acknowledges pause and allows sibling pipeline stages to
advance. The backend may finish while paused; only a subsequent scheduler step
accepts its result into the shell state. Signal handlers wait for acquisition;
KILL can cancel it, emitting `file-open-cancelled` while cleanup remains pending.
Late acquired handles are released once before the cancelled scope finishes.

```text
before-file-open → file-open-started → after-file-open → after-redirection
                         │                   │
                  explicit recovery     retained file binding
```

Keep the execution's `files` and `fileOpenings` maps when replacing an
interpreter with open files or pending redirection acquisition:

```ts
const source = "{ save first; save second; } > /log";
const execution = new DurableExecution(source, { commands, fs });
while ((await execution.step()).kind !== "after-redirection") {}
const checkpoint = execution.snapshot();
const restored = DurableExecution.restore(source, checkpoint, {
  commands, fs, files: execution.files, fileOpenings: execution.fileOpenings,
  directories: execution.directories, directoryOpenings: execution.directoryOpenings, globStats: execution.globStats, descriptorResolutions: execution.descriptorResolutions, directoryChecks: execution.directoryChecks, predicateChecks: execution.predicateChecks,
});
await restored.run();
```

Each binding contains `{ fs, file }`, where `file` is a retained `openFuseFile`
result from the compatible Contracts runtime. JSON holds binding IDs and offsets,
not handles. Restore requires every referenced binding, rejects active owners,
and transfers ownership to the new interpreter. Continue only the restored
instance. Completed scopes and failed executions release their owned handles
and remove them from the map. Do not mutate the map while execution is active.

Fresh-process recovery of a started acquisition requires `fileOpenRecoveries`
keyed by the saved operation ID. Each callback receives `{ fs, source?, signal }`
and `{ id, path, mode, permissions, exclusive }`, and returns an equivalent
retained file with `ino`, `fh`, `attr` and `release`. `source` is the retained file
selected for a descriptor-path reopen. Reconcile the external operation using
its ID before returning its resource: reopening a write path can truncate it
again. Prepared acquisitions also accept explicit reconciliation when the
backend ran after the last saved checkpoint. Successful completed acquisitions
use `files` with the operation ID as their binding ID; completed failures retain
their diagnostic and never retry the path. Acquisition reserves one pending
operation and the path's byte length until consumed or cancelled. These events
cover redirection, source, prompt identity and catalogue acquisition;
directory acquisition uses its separate directory-opening events and authority.
Descriptor-path resolution outside directory acquisition retains its existing behavior.

Retaining the actual file preserves writes across rename or pathname replacement.
For recovery in another process, the host must recover equivalent file resources
and bind their saved IDs before restoring. JSON alone cannot recreate an open
file, and this package does not reopen paths. A filesystem without durable handle
recovery can resume within its live resource lifetime, or from checkpoints with
no open files. `maxInputBytes` limits cumulative reads; `maxOutputBytes` also
counts redirected writes. Command admission precedes redirection effects and
failed redirections consume a command slot.

```text
before-redirection → apply once → after-redirection → command/body
        ↑                              │                  │
        └──── snapshot + file bindings ┘                  ↓
                              leave-redirections → before-close → release
```

```text
function-enter → install arguments/locals → execute body → function-leave
      ↑                        │                                │
      └──── snapshot/restore at nested boundaries ───────────────┘
                                                               ↓
                                              restore caller → after-command
```

```text
break → after-command → before-unwind → remove one frame
                              ↑                │
                              └── repeat ──────┘
                              │
                         target loop → continue after loop
```

```text
before-command → expand words → before-dispatch → execute → after-command
       │                             │                         │
       └────────── snapshot / restore at any boundary ─────────┘
```

Commands use the existing Contracts `CommandRegistry` and `CommandContext`.
The caller supplies the filesystem, command registry, optional environment,
absolute working directory, abort signal and limits. The package never launches
a host shell. Captured stdout/stderr remain bytes; command input is empty unless
redirected or supplied by a pipeline. The filesystem and registry are borrowed and are never serialized or
destroyed. Published Contracts 0.0.32 uses SafeFS 1.0.148; use that matching
filesystem runtime when composing this initial package.

Registered commands use the retained invocation and queued-I/O model described
above, both inside and outside pipelines. A pause can stop scheduling while a
command waits on external work. Snapshot only after that pause is acknowledged
or `step()` returns. Command handlers must finish their asynchronous
work before returning and must not await their own execution's `pause()` request.
After a command settles, its input and output close to new operations. Already
dispatched file I/O settles before the next boundary, including when its command
fails while the operation is in flight. Queued operations that have not started
are rejected on command failure. Aliased descriptors serialize
I/O against their shared position. Backend I/O failures fail the execution even
if a command catches them, and handle release is never implicitly retried.
Exceptions fail the
execution and prevent implicit retries. A normal nonzero exit status remains shell
control flow and participates in `&&` and `||`.

Save the filesystem state consistently with the interpreter checkpoint. Restoring
an old checkpoint after an unrecorded external effect can repeat that effect;
deduplication or reconciliation belongs to the host. Restoring the same checkpoint
twice creates two independent branches only when it needs no retained file
or invocation bindings; retained capabilities transfer one continuation. Exact source matching and format validation
detect incompatible data, but do not authenticate storage or authorize commands.

`[[ subject =~ pattern ]]` matches extended regular expressions, including groups,
intervals, backreferences and POSIX character classes. Quoted pattern fragments
match literally. Expansions preserve each fragment's quoting and exact bytes
through nested substitutions and checkpoints. `C`/`POSIX` locales use byte
characters; multibyte locales retain exact byte captures.

`shopt -s nocasematch` enables case-insensitive regex tests, string-pattern tests,
`case` selection and parameter replacement. `shopt -u nocasematch` disables it.
Captures and replacements keep original subject bytes. Regex matching follows
GNU uppercase canonicalization; shell patterns use lowercase comparison and
retain the meaning of POSIX character classes. Edge removal and case-conversion
patterns keep their usual matching behavior.

`shopt -q` queries quietly; `-p` prints reusable commands. Named operations run
in order, and invalid names produce diagnostics. `-o` addresses the core's
`braceexpand`, `errexit`, `noclobber`, `noglob`, `nounset` and `pipefail` options. Listings without
names include the implemented options; `-s`/`-u` filter those listings. Every
selected name emits `before-shell-option` before mutation or output. Pending
names, listing position, errors and option values survive checkpoints. Functions
share option changes; subshells, substitutions and pipeline stages isolate them.

A match returns zero and replaces global `BASH_REMATCH` with the complete match
and its capture groups. A nonmatch returns one and clears that array. Invalid
patterns return two and preserve earlier captures. Local shadows stay local.
`before-regex-captures` exposes owned capture values before publication; restoring
that checkpoint publishes the saved result without rematching, even if a signal
handler changed the operands or ran another match. Regex compilation, matching
and capture publication consume the cumulative `maxPatternSteps` budget.

```text
expand operands → before-conditional-test → match → before-regex-captures
                                                         │
                                                snapshot / restore
                                                         ↓
                                      publish → after-conditional-test
```

Brace expansion happens before parameter expansion, substitutions and tilde handling.
`before-brace-word` pauses before expanding each selected word. Its zero-based
`index` identifies the variant; `count` is a decimal string so even very large
ranges remain exact. Checkpoints retain completed fields and pending declaration
operands, so restoring does not repeat earlier substitutions or arithmetic effects.
Ranges and Cartesian products are selected without allocating the entire result;
`maxPatternSteps` bounds selection and accumulated fields across restores.

`set -B`/`set +B` and `set -o braceexpand`/`set +o braceexpand` control expansion.
Prefix assignments, associative compound values, conditionals, case subjects,
here-strings and here-documents preserve literal braces. Indexed compound elements
and declaration operands follow their own assignment rules. Generated declaration
operands undergo splitting and pathname expansion; assignment-shaped results
preserve literal tildes. A redirection producing
multiple paths fails before opening or truncating a file.

```text
before-brace-word → expand selected word → retain fields → next variant
        ↑                    │                                 │
        └──── snapshot / restore at nested boundaries ──────────┘
```

Tilde expansion uses the shell's `HOME`, `PWD` and `OLDPWD`. Resolved prefixes are
protected from word splitting and pathname expansion. Assignment values also
expand tildes after colons, including assignment-shaped command arguments.
Quoted prefixes and here-document bodies remain literal; redirections,
here-strings and unquoted parameter alternatives expand normally. Expansion
proceeds in word order, so a later tilde can observe an earlier parameter
assignment. Unresolved names remain literal. The sandbox does not consult host
accounts for `~user` or an unset `HOME`. Numbered prefixes (`~N`, `~+N`, `~-N`)
select saved directories from either end of the directory stack; unavailable
entries stay literal.

`pushd`, `popd` and `dirs` manage a saved directory stack. Push a path, swap the
first two entries, rotate with `+N`/`-N`, or remove an indexed entry. `-n` changes
the remembered stack without changing the working directory. `dirs -c` clears it;
`-l`, `-p` and `-v` control full paths, one entry per line and numbered output.
Functions share the caller's stack; subshells, substitutions and pipeline stages
have isolated copies. Relative entries added with `-n` resolve when visited.

`before-directory-stack` pauses after argument expansion and command admission,
before filesystem checks or stack changes. It includes the builtin name and
arguments. Checkpoints retain the pending operation and saved entries. Completed
operations are not repeated on restore. Failed rotations retain Bash's stack
mutation order; a failed `popd` directory change leaves its entry in place.

Values in arguments, variables, local scopes, environments, patterns, read input
and redirection targets retain arbitrary bytes across checkpoints. Events and
saved AST frames represent valid UTF-8 as strings and other values as octet arrays.
Commands receive owned Contracts values: use `getCommandArguments(context).bytes(index)`
and `getEnvironmentValue(context.env, name)` when exact bytes matter; `context.args`
is a display-text view. Use `environmentEntries(context.env)` for environment
entries whose names also contain raw bytes. Variable-related boundary names use
the same string-or-octet-array representation. Boundary objects are copies and
cannot mutate execution.
Lengths, slices and patterns use byte characters in `C`/`POSIX` locales.
Multibyte counting also recognizes the extended four-, five- and six-byte forms
accepted by Bash/libc. They remain byte values. Pattern matching falls back to
bytes when an operand is malformed; global replacement can resume multibyte
matching after consuming the last malformed byte in its remaining input.

Script input accepts a string or `Uint8Array`. The interpreter owns a copy of
byte input. Valid UTF-8 becomes text; other input retains its exact bytes in
events and snapshots. Offsets count UTF-16 units for text sources and bytes for
byte sources. Pass the original input to `restore()`; source identity is checked
before execution continues.

`eval`, sourced files, trap handlers, backticks and here-document delimiters/bodies
preserve raw source bytes. Source reads join chunks before decoding, so a UTF-8
character split across reads stays intact. Restoring a sourced script uses its
captured contents even if the file has since changed. Source-file operands and
`PATH` entries retain raw filenames, including in source events and missing-file
diagnostics. Working-directory APIs still require UTF-8.
This experimental core rejects terminal job control. Syntax known to be unsupported is rejected
before that input unit executes; unsupported expansion values reject when encountered. Commands
resolve to shell functions, the control transfers, `:`, `local`, `declare`, `typeset`, `readonly`, `shift`, `set`, `shopt`, `export`, `unset`, `cd`, `pushd`, `popd`, `dirs`, `read`, `mapfile`, `readarray`, `umask`, `getopts`, `alias`, `unalias`, `enable`, `command`, `builtin`, `type`, `let`, `wait`, `bg`, `fg`, `kill`, `eval`, `exec`, `source`, `.`, `trap`, or registry commands.
`command` and `builtin` retain their function-bypass mode across checkpoints,
including nested modifiers and signal handlers. `before-command-resolution`
pauses after each modifier selects its target; the underlying command retains
its normal invocation or builtin boundaries. Modifiers count as part of one
command for `maxCommands`. Their operands keep ordinary field splitting.

```text
before-dispatch → command/builtin → before-command-resolution → target
                                       ↑                        │
                                       └── nested modifier ─────┘
```

`command -v` prints matching names; `-V` describes them. Either succeeds if any
operand is found. `type` succeeds only if every operand is found. Its `-t`
prints kinds, `-p` prints a registry name when it resolves as an external
command, `-P` forces registry lookup, `-a` lists all matches, and `-f` skips
functions. `before-command-lookup` precedes each operand. Restoring preserves
already written results and looks up subsequent operands against the current
shell state and supplied registry.

The registry defines executable availability. External matches use their
registered names, including path names registered by the host. `command -p`
uses that same registry; it grants no host process or PATH access. Standard
hosted builtins such as `echo` are available only when supplied in the registry,
and are reported as builtins rather than external matches. Function definitions
use the same shell rendering as `declare -f`.

`alias name=value` defines an alias, `alias -p` lists definitions, and `unalias`
removes them. `shopt -s expand_aliases` enables expansion in subsequent input
units. Chaining, recursion suppression, trailing blanks, quoted names, shell
syntax and raw bytes retain their shell meaning. Functions keep aliases from
when their bodies were read; command and process substitutions resolve aliases when they
run. `type` and `command -v` report enabled aliases. Subshells, pipelines and
background jobs isolate their alias changes.

Every definition, removal and listing row has a pause boundary. Listings retain
their selected rows if a signal changes the definitions. Parsed input units keep
their original alias inventory through restore, including streamed `source`.
Alias insertion is limited to 1 MiB per input unit and nesting is bounded by
`maxSyntaxDepth` (128 when unset).

`enable -n name` disables a builtin; `enable name` restores it. `builtin name`
rejects disabled names, while ordinary invocation and `command name` can use a
registered external command. Functions retain their usual precedence. Changes
persist through function returns and remain isolated in subshells, substitutions
and child tasks. A command already selected for invocation keeps its builtin or
external behavior if a signal handler changes availability while it is paused.

```text
before-builtin-change → change one name → next name → command complete
before-builtin-listing → write one saved row → next row → command complete
```

`enable -a` lists all available builtins, `-n` lists disabled ones, `-p` lists
without changing names, and `-s` filters listings to special builtins. Invalid
names report errors while subsequent valid names still take effect. Listings
retain their selected rows across signals and streaming backpressure. Native
shared-library loading is unavailable; the host supplies commands through the
registry. Each parsed input unit retains its builtin availability, including
the declaration syntax recognized by `eval` and streamed `source` input.

`getopts optstring name [arg ...]` accepts clustered flags, attached or separate
required arguments, `--`, and the leading-colon silent error mode. `OPTERR=0`
suppresses diagnostics. With no explicit arguments it scans the current
positional parameters. The scanner retains the byte offset inside a cluster;
replacing the argument vector does not implicitly reset that offset.

```text
before-getopts → scan one option → publish OPTIND → publish OPTARG/name
                                      ↑                    ↑
                             before-getopts-assignment boundaries
```

Each publication is saved separately. Successful options publish `OPTARG` before
the destination; option errors publish the destination first. Restoring resumes
the remaining publications without scanning the option again. Raw option and
argument bytes survive checkpoints, including bytes that are not valid UTF-8.

`OPTIND` and `OPTERR` start at 1. Assigning `OPTIND=1` resets the scanner even
when its value was already 1. Function-local `OPTIND` bindings save and restore
the outer cursor, and subshells, substitutions and pipeline stages retain their
own copies. Temporary prefixes and writes through `read`, arrays, arithmetic,
loops and declarations preserve their distinct shell reset behavior.

The initial `OPTIND` binding evaluates arithmetic assignments. Those evaluations
use saved AST frames and emit `before-integer-value` and `before-integer-write`,
so arithmetic side effects are not repeated after restore. A new local binding
or `unset OPTIND` removes that initial integer attribute; leaving the local
scope restores it. `declare -i`, `typeset -i`, and `local -i` give scalar or array bindings the
same arithmetic behavior. `+=` adds numerically, and `+i` removes the attribute.
Setting `-i` without an assignment keeps the existing text until the next write.
Local bindings save and restore attributes independently of global declarations;
subshells, substitutions and background jobs keep their own copies.

Integer assignments from `read`, `mapfile`, loops, parameter defaults and
`getopts` use those same saved evaluation frames. The selected array subscript
and completed arithmetic result survive an interruption without reevaluation.
Temporary command prefixes create string bindings and restore the caller's
attributes when their scope ends. `declare -p`, `export -p`, `${value@a}` and
`${value@A}` include the integer attribute. Readonly and nameref attributes
are retained across pauses as well.

Temporary assignments promoted by `readonly`, `declare -r` or `declare -x`
keep the assigned value and persistent integer/case conversion. Their required
arithmetic passes survive pauses independently. Typed array destinations retain
other elements, including cases where native Bash crashes or exposes stale data.

`declare -l name` converts subsequent assignments to lowercase; `declare -u`
converts them to uppercase. `declare -c` capitalizes the first character and
lowercases the rest. `+l`, `+u` and `+c` clear the corresponding attribute.
Selecting multiple case attributes together clears them.
Existing values stay unchanged until assigned, and appending converts the whole
result. These attributes work with arrays, `read`, `mapfile`, `printf -v`,
parameter defaults and namerefs. Local inheritance, global declarations,
function metadata and attribute listings survive pause and restore. Conversion
uses the active character locale and preserves raw bytes under the C locale.

`declare -n ref=target` and `local -n ref=target` make a name refer to another
binding. References follow the active function scope and can select indexed or
associative array elements. `declare +n ref` clears the reference attribute;
`unset ref` removes its target and `unset -n ref` removes the reference itself.
`${!ref}` returns the target name. Declaration listings preserve the raw reference.
Removing a nameref while changing other attributes retains the selected binding
and the last reference in its chain across pauses and signals.
Invalid explicit targets are rejected before a new local can hide an existing
binding. Self-referential local targets retain their warning order, including
indexed targets and declarations rejected by readonly protection. Rejected
integer/nameref assignments preserve the existing value and still apply the
requested variable attributes, matching Bash. Converting a scalar to a nameref
clears its old integer and case-conversion attributes before applying the requested
attributes, so they cannot rewrite the reference target. Element-shaped
declarations with `-n` reject before changing the binding or evaluating the
subscript. Explicit array attributes preserve Bash's conversion and local
inheritance behavior.

```bash
values=(first second)
i=0
declare -n item='values[i++]'
item=updated
```

The selected destination and completed subscript effects live in AST frames.
Pausing after selecting `values[0]` retains that destination even if a signal
handler changes `item` or `i` before the write. Arithmetic operations retain their
separate read and write selections, including Bash's repeated subscript evaluation.
References also work with `read`, `mapfile`, `getopts`, integer and readonly
attributes, and implicit scalar lookups such as `IFS` and `HOME`. Pipeline and
background tasks inherit independent reference state.

An unassigned reference accepts a valid target name. Invalid writes retain each
builtin's Bash error behavior across recovery. Assigning an array, `read -a`, or
`mapfile` can convert an unassigned reference into an ordinary array. Circular
references preserve their bindings on failed scalar writes; circular local
references can still write to the outer variable even when the local reference
itself is readonly.

Dynamic bindings such as `SECONDS` can produce invalid numeric reference names.
Writes keep the relevant builtin's diagnostic and exit status, including failed
array declarations in subshells and background jobs. Pausing before the failure
retains the selected target and declaration type.

```
reference → select destination → saved AST frame → restore → apply pending write
```

Nounset failures return 127 in the root shell and pipeline stages, and 1 in
explicit subshells and command substitutions. An EXIT handler observes that
status; a failure inside the handler retains the status that entered it.

A successful flag clears `OPTARG` while retaining its binding and export state.
For arrays, the cleared first element remains a null entry with its key intact;
listings and snapshots retain that distinction. Expanding such an array uses an
empty value for the null entry instead of reproducing Bash's native crash.

Other shell builtins are not included yet. There is no
claim of full Bash compatibility. Pipeline, here-document, read, pattern, pathname and arithmetic limits have default ceilings;
other limits are optional. Supply them for bounded
command count and output capture. Restoring preserves previous ceilings and can
only tighten them.

`$-`, `${-}`, and `${#-}` report the active supported shell flags, in Bash order:
`abefmuBCP`. Named options without a letter do not appear. Expansions use the current
function or child scope; `local -` restores the caller's options, and command
substitution follows `inherit_errexit`. Empty flags are still a set parameter.
Default, slicing, pattern removal, replacement, transformation, and indirect
reference operators work across checkpoints. A selected transformation keeps its
sampled flags if a signal changes options while it is paused. Direct `${-,,}` and
related case-modification forms fail before evaluating their operand; `${-@L}`
and case modification through an indirect reference remain valid.

Nameref operators such as `${!ref@Q}`, `${!ref#prefix}` and `${!ref:1:2}`
retain their selected names or array elements across checkpoints. Array
subscripts run once; signal handlers can change the original binding without
replacing an already selected operand. Vector results preserve Bash's quoting,
IFS joins and assignment behavior.

`$$` is the execution's virtual root PID (`2`) and stays fixed in descendants.
`BASHPID` identifies the current shell scope: subshells, substitutions, pipeline
stages and background children receive fresh IDs, while functions and eval keep
their caller's identity. The current-shell stage under `lastpipe` keeps its PID.
`PPID` is the inherited readonly virtual parent (`1`). These values and the next
identity survive snapshots; IDs are never reused within an execution.

```text
root: $$=2, BASHPID=2, PPID=1
  └─ subshell: $$=2, BASHPID=3, PPID=1
       └─ substitution: $$=2, BASHPID=4, PPID=1
```

Direct writes to the special `BASHPID` binding do not change its PID. Local and
temporary bindings can shadow it; unsetting it removes its special behavior.
Exported PID strings retain Bash's cached-value behavior independently of reads
of the current PID. `kill "$BASHPID"` addresses the current scope, while
`kill "$$"` addresses the root, including when it is waiting for a child scope.
These identities grant no access to host operating-system processes.

`set -C` or `set -o noclobber` protects existing regular output files. New files
use exclusive creation, including when another writer creates the target while
execution is paused. `>|` permits replacement and `>>` still appends. Device
outputs retain the inspected inode, so replacing a device alias cannot redirect
the pending write into a regular file. The option is saved in checkpoints and
isolated in subshells, substitutions and pipeline stages.

`<>` opens a file for reading and writing, creating it if missing and preserving
existing contents. It uses descriptor 0 unless another number is specified.
Reads and writes through duplicated descriptors share one position. Checkpoints
retain that position and unread bytes; writes discard stale read-ahead. The
retained file survives rename and pathname replacement across a pause.

```bash
{ read -r -n 1 first <&3; emit replacement >&3; } 3<>file
```

`4>&3-` and `4<&3-` move descriptor 3 to descriptor 4 and close the source.
Moving a descriptor to itself leaves it unchanged. The final dash selects move
syntax before operand expansion, so `$fd-` moves the expanded descriptor while
a dash contained inside `$fd` does not. Checkpoints preserve both the prepared
operand and the descriptors that the surrounding scope will restore. An unsaved
source can remain closed after the command, following Bash's redirection rules.

`>&file` or `1>&file` redirects both stdout and stderr to one file description.
The expanded target selects the behavior: a numeric target duplicates that
descriptor, while a filename opens one shared output file. Existing-file
protection with `noclobber` also applies. The redirection boundary surrounds
the whole operation, and restoring its completed state retains both stream
bindings without opening or truncating the file again.

```text
before-redirection → move descriptor → after-redirection → command → restore scope
         ↑                                    ↑
    pause / restore                      pause / restore
```

`{name}>file` allocates a descriptor at least 10 and assigns its number to
`name`. It stays open after the command, including when its variable was local
to a function. Indexed and associative array destinations such as
`{fds[i++]}>file` can pause during their subscript expansion. The
`before-redirection` event includes the variable spelling.
`before-descriptor-variable` pauses before publishing a scalar or evaluating
an array subscript. Failed array bindings preserve the selected
index across a pause, even if a signal replaces the array. Under `set -e`, a
fatal array binding exits its active shell scope; a failed close remains an
ordinary redirection error. Closing a scalar or an unassigned array skips its
subscript, following Bash's descriptor lookup behavior.

```bash
: {output}>report
emit first >&"$output"
{ : {saved}>&3; } 3>details
emit second >&"$saved"
```

A command that expands to no command name and uses a named descriptor runs
its redirections in a child scope. Explicit assignments remain in the parent,
while descriptor allocations and subscript variable changes stay in the child. Files are still created or
truncated. For example, `x=ready {fd}>report` keeps `x=ready` and creates
`report`, then closes the child descriptor without setting `fd` in the parent. Ordinary
redirections keep expansion side effects in the current scope: `i=0;
<<< "$((i++))"` leaves `i=1`.

External commands expand their redirections in a child scope too. For example,
`cat <<< "${x:=value}"` sends `value` to `cat` without setting `x` in the caller.
Argument expansion still runs in the caller. Functions and builtins expand
their redirections in the current scope. Snapshots retain both environments,
including a paused expansion or failure, and restore the caller after cleanup.
Pipeline stages and standalone background commands use their existing child
scope, preserving streaming EOF and broken-pipe behavior.

```text
parent assignments → child redirections → close child descriptors → parent resumes
                         pause / restore
```

Aliases share one retained file and position. Restoring the execution keeps the
same file even if its pathname changed. A child scope releases its new files
when it exits; a pipeline child can keep using a borrowed file after the parent
closes its descriptor. Cleanup emits `before-close` and can itself be paused and
restored. `shopt -s varredir_close` limits named allocations to the opening
command's scope. An ordinary `{name}>&-` close is scoped and undone afterward.

```text
open → bind variable → command finishes → aliases keep the file alive
                                             ↓ last reference leaves
                                        before-close → release
```

`exec` keeps its redirections in the current shell. With a command, it replaces
the current shell or pipeline stage through the supplied command registry,
bypassing shell functions and builtins for that command. `before-exec` pauses
before committing redirections; the existing invocation boundaries then cover
launch and command I/O. Successful replacement skips subsequent commands and
EXIT traps. Pauses retain the replacement intent, arguments, environment and
file bindings.

```bash
exec {output}>report
emit first >&"$output"
exec {output}>&-
exec -c -a worker process input
```

`-c` clears the command environment, `-a` selects `CommandContext.argv0`, and
`-l` prepends a dash to that argument. The command lookup name stays unchanged.
The command context's `argv0` interface requires UTF-8. Option errors and an
`exec` without a command keep the applied redirections.

A missing command name runs EXIT on failure. A failed executable launch exits
without EXIT; returning status 126 or 127 from a launched program also ends the
replacement. `shopt -s execfail` lets the parent shell continue after lookup or
launch failure, restoring its traps. Subshells and pipeline stages still exit.
A host command reports failure to launch with `CommandResult.launchFailure`.
Temporary backup descriptors are excluded from replacement I/O, so redirected
stages release unused pipes and downstream readers can receive EOF.

The current checkpoint format is version 332. Recoverable readonly failures retain their trap input-unit discard target. Eval frames preserve their caller command text through normal returns and unwinding. Fatal DEBUG unwinds retain handler suppression through EXIT cleanup and recovery. Nameref declarations retain the selected reference and whether its attribute was already removed. Export preserves selected hidden-global bindings and their attributes across local nameref changes and recovery. Integer export promotion retains its evaluation passes and temporary bindings through signals, arithmetic side effects and failure cleanup. Associative replacements retain their pending entries separately from the prior array, so element appends use the correct base across signals and recovery. Quoted compound declarations retain their compiled operand, selected array kind, pending replacement and translation progress. Integer appends retain separately evaluated operands, preserving completed base effects and original operand diagnostics across signals and recovery. Decoded delimiter errors retain their owning expansion, array or substitution scope and selected diagnostic across signals and recovery. Errors introduced by decoded operand quotes are deferred to expansion, preserving earlier effects and their fatal decision across recovery. Quoted fallbacks retain their lexical extent before expansion, so embedded quotes and braces cannot change the selected operand after recovery. Quoted parameter operands preserve canonical process-substitution text and nested expansions without launching the literal process body; their compiled source positions survive recovery. Sole negated subshell bodies retain their original status through ERR handling and invert it at shell completion; return and errexit cleanup preserve that inversion, while explicit exit and signal termination keep their exit status. Fatal expansion frames retain the original failure and inversion decision before EXIT handlers, including arithmetic, readonly, array and failglob errors. Ambiguous redirections retain diagnostic expansion and completed operand effects before reporting the error. Redirections on sole external commands preserve replacement through launch and expansion failures, including nested subshell cleanup. Sole external commands and nested sole subshells retain their selected replacement scope; inherited ERR and DEBUG-installed EXIT handlers do not run after that shell has been replaced. Command-list frames retain ERR eligibility selected before execution, including DEBUG and function-body changes to trap definitions. Final commands after a subshell prelude retain their selected replacement scope across DEBUG, invocation and unwind. Final direct process-substitution commands retain their replacement decision from before DEBUG runs, including launch and redirection failures. Terminal function calls retain their selected process-replacement intent through redirection and exit cleanup. Pipeline scheduling frames retain pending inherited-endpoint releases; sole external commands in explicit subshells release excluded inherited pipes before invocation. Descriptor tables retain close-on-exec flags, including duplication, redirection undo and exec cleanup. Monitored foreground frames retain process-substitution endpoints through redirection and release. Failed external redirections retain the selected missing-parameter status through cleanup and traps. External redirection scopes retain the caller environment and child expansion progress. Source RETURN handlers see the caller’s identity stack while retaining source arguments, including the extdebug argument stack. Empty sources retain explicitly supplied argument frames when extdebug is enabled. Empty regular sources preserve caller stack identity and defer pending shell signals through cleanup or RETURN-handler entry. Source returns retain temporary bindings through the caller’s RETURN handler; top-level source exits finish cleanup before EXIT handlers run. Regular sources retain their call context before parsing so pending handlers can return without evaluating malformed input. Streamed source input retains its own return target before and between parsed units; signal handlers return from the sourced script while preserving the caller context. Signals raised during compound redirection setup wait for the admitted body or condition. Case subjects and patterns finish before a pending handler runs; empty or unmatched branches retain signals through cleanup. Transfers from those handlers preserve the admitted command and its final status across recovery. Pending break and continue counts remain independent when a trap and its admitted body both request transfers; each loop consumes its own count, and residual transfers survive function returns. Signal frames retain their arrival origin. A shell trap can request a loop transfer while an already admitted body command finishes; snapshots retain the pending transfer and nested-loop count. Later command entries are skipped until a loop consumes it. Host interrupts still intervene at checkpoints. Shell signals received during loop word expansion wait for the selected variable assignment; conditional tests publish their completed status before handlers run. Compound redirections install their descriptors before entering a handler, while arithmetic and conditional commands finish redirect cleanup first. Trap frames retain pending signal batches across recovery, including when a handler resets or replaces another pending trap. Signals raised inside a handler can invoke nested handlers, while earlier queued signals retain native signal-number order; a new trapped signal reopens the pending batch. Child notifications stay with their owning shell environment, and recursive handlers retain command and call-depth budgets. Direct function returns restore caller variables, arguments and redirects before pending shell signals run. Eval, source and mapfile callback input retain their earlier return-signal timing; RETURN handlers admit shell signals within their saved status context. Signals raised during command argument or redirection expansion survive builtin frame changes and run after the command and its redirection cleanup. Function, eval, source and mapfile callback entry release pending signals after their call context is installed; builtin-internal subscript signals keep their own timing. Assignment-only commands finish their writes and redirection cleanup before shell traps run. Fatal assignment errors preserve earlier writes; shell signals can run within EXIT cleanup, and snapshots retain the original failure status when a handler changes the final status. Required-parameter errors return 127 in the main shell and 1 in child shells. Arithmetic writes through local references retain conversion of global circular targets to indexed arrays, while rejected subscripts preserve the original target and diagnostic. Pending signals retain their shell or host origin through recovery. Shell traps in arithmetic for headers run after initialization or increment and the condition complete; host-delivered signals still act at checkpoints. Uninitialized arithmetic nameref roots retain the empty-target diagnostic after subscript effects, including across recovery. Arithmetic circular-reference diagnostics retain their order around subscript effects and resume without repeating completed warnings. Read assignments reselect their destination after subscript effects, preserving replacement arrays, readonly protection and completed effects across recovery. Invalid subscripts through rejected roots retain their original diagnostic and completed index effects, without an additional name-reference error. Arithmetic whole-array subscript warnings retain rejected reads and writes without terminating the shell; named associative writes preserve their separate rejection behavior. Nested and circular array roots retain rejected reads and writes without converting or deleting the reference; arithmetic rejection and nounset behavior survive recovery. Removing scalar element zero clears its case and trace attributes. Self-referencing local scalar removals preserve the outer binding, while array elements retain their selected outer scope. Global array-reference writes retain root nameref conversion before subscript expansion; reads and element removal retain their resolved destination. Named element removal preserves Bash readonly behavior, and negative indices retain scalar versus missing-root selection. Arithmetic through local array references retains the resolved array and outer binding separately for reads and writes, preserving subscript side effects across recovery. Local array references retain their resolved root and outer binding through subscript expansion, assignment and recovery; append assignments read the selected outer array. Temporary command assignments retain the selected scalar nameref target before value expansion; readonly targets reject before expansion effects. Retained declarations preserve integer attributes and combined case flags through evaluation, local scopes and restoration. Directory variable assignments retain the old value, binding selection, integer evaluation and publication order. Filesystem predicates retain prepared/started/accepted observations, cancellation cleanup and explicit detached reconciliation. Directory changes retain AST candidate, logical-parent traversal, cwd publication and directory-stack progress with prepared/started/accepted authorization receipts. Descriptor resolution retains prepared/started/done receipts, canonical path bytes, cancellation and explicit detached recovery before redirection and source acquisition. File release retains started/done receipts through pause and signal unwind; accepted releases restore without handles or repeated cleanup. Directory release retains started/done receipts through pause, recovery and signal unwind; accepted releases need no live handle. Pathname inspections retain prepared/started/done observations, cancellation, exact path and symlink-following selection through lookup-reference cleanup. Directory acquisition retains its path, prepared/started/done receipt, cancellation and owning glob frame. Catalogue acquisition retains its locale-selected candidate and opening ownership in scripts and streamed source frames. Prompt identity acquisition retains its selected file and opening receipt. Source acquisition retains PATH selection, candidate progress and file-opening ownership. Redirection acquisition retains prepared/started/done receipts, exact open requests, cancellation and resource ownership. Readiness probes retain their chosen descriptor, operation identity and accepted AST-frame result. File output retains partial progress, queued owners and prepared/started/done backend write receipts. Directory enumeration retains separate directory bindings, prepared/started/done page receipts, pagination cookies, cycle detection and pending close progress. Prompt identity loading retains its descriptor, captured bytes, unavailable-read outcome and pending close. Catalogue loading retains descriptor ownership, captured bytes and pending close progress for both ordinary scripts and streamed source units. Regular source loading retains its descriptor, captured bytes, read receipts and pending close or read-error diagnostic. Recursive arithmetic may revisit a variable after changing it or advancing a terminating condition. Each active evaluation retains its own source and continuation; active depth and cumulative work remain bounded through recovery. Arithmetic tokens retain whether they follow a variable, numeric value, parenthesis or completed prefix/postfix increment. Shell environments retain `assoc_expand_once` and the evolving arithmetic expansion context. Incremental arithmetic AST frames retain token spans, lexical modes, operator precedence, skipped branches and independently selected read/write targets; builtin reference frames preserve literal parsing and hidden outer-array ownership. Conditional array-presence tests retain their selected root, subscript expansion, arithmetic parsing mode and error unwind across pauses and signals. Associative arithmetic writes retain a separate destination lookup from their reads, including repeated key evaluation and the computed value across pauses and signals. Arithmetic validates numeric lookahead before evaluating pending array references and preserves whitespace boundaries before subscripts. Malformed arithmetic subscripts retain Bash diagnostics and completed assignment effects through recovery; literal parentheses and braces in associative keys remain valid. Nested arithmetic retains static quoting, protects expanded subscript values against repeated expansion, and preserves the selected indexed or associative parsing mode across pauses. Invalid indexed subscripts retain their fatal unwind; prompt expansion keeps its recoverable failure behavior. Direct descriptor array syntax respects unquoted shell word and operator boundaries; quoted keys, enabled extended patterns and substitutions retain their ordinary meaning. Arithmetic preserves carriage returns as invalid expression characters instead of treating them as spaces. Descriptor sources retain indexed arithmetic parsing separately from associative key parsing across pauses. Circular descriptor targets retain pending warning progress and discard the unresolved reference value only after a valid destination is selected. Local descriptor name references retain their selected array target through expansion and recovery. Global descriptor references convert a referenced root name reference before expanding the subscript, matching Bash. Descriptor arithmetic retains its selected array type. If a signal replaces that target with an incompatible array type, the assignment reports an error and preserves the replacement array and its attributes. Direct descriptor subscripts retain their resolved name-reference destination, hidden local binding, or rejected target across pauses and signal handlers. Direct descriptor subscripts retain temporarily removed integer attributes through expansion and restore them after a valid destination is selected. Scalar descriptor publication uses the same retained binding frame as name references, including readonly failure unwinds. Redirection-only commands with named descriptors retain a child scope while preserving explicit assignments in the parent; redirection side effects, failure cleanup and pending descriptor publication survive restore. Descriptor name-reference publication retains its opened descriptor and selected binding without reopening or truncating it on restore. Coprocess PID publication retains rejected element selections and leaves the launched child waitable without writing an invalid array entry. Select loops retain rejected element assignments and skip the body without creating invalid array entries. Input and option assignments retain rejected element selections without publishing invalid array entries. Declaration references prepare their array types before key evaluation and retain readonly and failed-index behavior across pauses. Invalid export element selections retain their diagnostic and never create invalid array entries. Export references retain selected array elements and reject nonassigning recovery operands. Export frames retain array flags, and compound exports retain their visible binding scope. Mixed array declarations retain both requested types and report conversion errors without losing completed compound assignments. Selected conversion failures retain their original type through signal handlers. For native Bash cases that corrupt a scalar during mixed-type conversion, this runtime preserves its old value in a valid associative array. Invalid declaration flags retain their shell diagnostics and statuses; rejected function attributes cannot resume as mutations. Capitalization attributes survive the same scope and declaration continuations as lower/upper case. Retained temporary declarations preserve their prepared value and remaining writes through arithmetic and signal boundaries. Variable and function case attributes, local/global case selections, and declaration option cursors survive recovery. Rejected array declarations retain their declared type and child exit status. Invalid dynamic nameref selections retain their diagnostic decision through signals and recovery. Epoch bindings retain their cached values and unset-local state. Each environment retains the SECONDS origin and assigned offset. SRANDOM bindings retain their cached value, integer attribute and unset-local state. Each environment retains its RANDOM generator and previous draw; dynamic bindings retain their cached value and integer attribute. Each environment retains its zeroth argument, BASH_ARGV0 bindings retain their dynamic behavior, and getopts frames retain the name used for the selected diagnostic. Shell scopes retain extdebug and diagnostic context; function/source frames retain argument-stack ownership, and DEBUG returns retain their unwind target. Unstarted pipeline endpoints close before cancellation waits for producers. Each shell retains its observed command; dynamic BASH_COMMAND bindings retain their current spelling and last read or assigned value. DEBUG observations, hidden function/source handlers, selected function entry and deferred loop transfers survive restoration. Variable trace attributes survive local scopes, temporary assignments, global writes and parameter transforms. Function definitions retain trace attributes, calls retain their selected trace mode, and declarations retain trace-attribute mutation cursors. RETURN handlers retain their function/source owner, the status visible inside the handler, and the final return code. Shell scopes retain functrace and hidden function RETURN handlers; empty sourced input retains its incoming status. ERR trap frames retain the failed command and pipeline status until handler completion. Shell scopes retain errtrace, function frames retain hidden ERR handlers, and inverted commands retain whether errexit was active at entry. Invalid for/select variable names retain their source spelling and raw bytes; rejection happens before list expansion and survives recovery. Malformed prompt command substitutions retain their outer warning and deferred child source separately, including raw diagnostic bytes and completed child input lines. Unclosed prompt transforms, slices, replacements and quoted operands retain deferred diagnostics without running malformed operand commands. Invalid subscript warnings and fatal default assignments retain their separate recovery boundaries. Prompt parsing preserves completed side effects before malformed operands, and array diagnostics retain the original reference spelling. Prompt frames retain decoding cursors, virtual identity reads, timestamps, selected operands and expansion error boundaries; compiled prompt words have their own source identity. Parameter default assignments retain their separate destination evaluation. Quoted declaration operands retain their compiled member references and prepared values. Array target errors and input-unit recovery retain their selected diagnostic and expanded operands. Invalid parameter transforms retain their binding selection and fail at the transform boundary; unset values follow the active nounset option. Deferred translated-substitution failures retain their diagnostics and enclosing word ownership. Translation frames and source units retain locale/domain selection, translated messages and catalogue lookup cursors. Shell scopes retain noexpand_translation and the last materialized exported LANGUAGE value. Timing frames retain start and measured elapsed milliseconds, completion status and suppression during exec replacement. Child scopes retain removed ancestor-local bindings for parent restoration. Shell environments retain the localvar_unset and localvar_inherit options independently of saved set options. Declaration frames retain explicit inheritance selection, and unset inherited special bindings retain their dynamic behavior separately from whether a value is assigned. Shell environments retain their virtual process identity, and saved AST scopes establish ownership of every live PID. Dynamic BASHPID bindings retain their current, last-read and cached exported values. Parsed source retains its original locale separately from the locale used for newly inserted aliases. Deferred alias text retains its own input-unit newline boundaries and maps events to the original source. Alias definitions, alias expansion settings and parsed input-unit inventories survive restore. Alias frames retain selected listing rows and pending mutation operands. Disabled builtin inventories and empty declaration expansion receipts are retained too. Printf count destinations retain their original argument bytes and are validated against the consumed operand. Printf frames retain formatting cursors, captured bytes, locale values, configured limits and selected assignment destinations. The shell start time survives restore for timestamp formatting. Global indexed declarations retain their independently selected visible write destination and append base. Arithmetic subscript frames retain the selected global binding beneath self-referencing locals. Coprocess frames retain launch and publication phases; job receipts retain the active name, original descriptor slots and cleanup readiness. Shell environments retain patsub_replacement; replacement frames preserve their selected literal or reference expansion mode. Shell environments and pathname frames retain selected GLOBIGNORE patterns independently of later variable changes. Shell environments, parsed source units, streaming-source readers and pathname walks retain their extglob selection. Lastpipe job receipts retain producer identities, statuses and signal observations independently of the final stage. It retains the selected lastpipe mode, current-shell final-stage progress, saved stdin, and detached producer ownership after return or exit. Bad-substitution frames retain source ownership for ordinary words as well as expanded references. Kill frames retain the operand, selected virtual targets and next delivery cursor. Fatal unwinds retain child-handler cleanup progress and the selected exit-status context. Signal frames retain a selected child-handler batch, its remaining count and the interrupted pipeline status. Each shell environment retains its pending child-completion count. Signal-list frames retain the next catalog entry across queued writes. Command pipe handles retain independent endpoint ownership, open/close receipts and explicit recovery access. Shell pipe paths can be reopened for reading, writing, or both, including after the original direction closes. Duplicated descriptors retain those directions across pipeline stages, function returns, and restore; EOF and broken-pipe behavior follow the remaining endpoint owners. Virtual descriptor metadata retains creation time and creator identity, shared by both ends of a pipe. Streaming source frames retain incomplete bytes, per-unit parsing locale, source extents and borrowed descriptor references. Process-substitution frames retain child bodies, descriptor leases, hidden completion receipts and pending endpoint closes. Command descriptor I/O retains the inherited descriptor number, read size, partial write offset and cumulative accounting. Input-unit frames retain parsing locale, shared source ownership, deferred backtick bodies and the next source cursor. Select frames retain menu, prompt, input and chosen-value progress, including their nested read and assignment frames. Subshell redirection setup and body frames retain child ownership through expansion, failure and cleanup. It includes foreground stage-status receipts and interrupted pipeline bindings saved by trap frames, plus scoped nameref attributes, selected scalar/array destinations, hidden local bindings and arithmetic reference continuations, plus scoped readonly variable attributes, saved local/global protection and readonly failure continuations, plus scoped readonly function flags and declaration modes, plus extracted fallback operands and pending bad-substitution failures, plus source versus expanded-reference parsing context, scalar indirect-array sources, lookup passes and selected keys, plus scoped integer attributes, global attribute writes and declaration options, plus getopts scan results and publication phases, scoped OPTIND cursors and integer-binding metadata, pending integer evaluation, null array elements, plus command resolution modes and lookup cursors, shell and invocation creation masks, mapfile record/callback progress, and exec replacement intent and saved launch traps, plus named descriptors, retained ownership and descriptor-variable expansion, output-word filename redirection, descriptor undo history and move-operand parsing, read/write file descriptions and their unread bytes, noclobber settings, directory-page evidence and unavailable-read recovery, recursive pathname inspection/reading queues and globstar settings, plus failglob error/discard progress, globskipdots and selected pathname options, shell-option cursors and matching settings, plus regex quote fragments and pending capture publication, plus brace variant ordinals, completed fields,
prepared array declaration operands and saved brace-expansion settings. It also includes selected array key/value metadata, assignment-transform metadata and attribute-transform operands,
trap operand/listing cursors
and inherited handler display state, bare `set` listing continuations,
export operand and listing cursors,
typed variable/function listing entries and selected function output modes,
implicit global array reconstruction boundaries,
selected declaration export actions,
hidden global values and export flags in each shell environment,
declaration operand expansion frames and prepared keys/values,
explicit global declarations, compound declaration expansion scopes and conversion diagnostics,
associative bucket capacity and iteration order,
selected array kinds, partial associative appends, entry warnings,
unassigned bindings, declaration listing cursors, local declaration markers, array variables, partial
array assignments, selected subscripts, declarations, unset continuations, and
array-read clearing and element-write progress, arithmetic lvalue identities,
subscript expansion frames, pending nonfatal subscript diagnostics, ordered read
destinations, and dynamic subscript source identities during error cleanup,
plus conditional branch,
operand, arithmetic and completed-result frames. It retains arithmetic byte sources
and diagnostic messages, plus byte source identities
for dynamic AST frames, traps, scheduler boundaries and queued shell output,
plus raw source-file paths.
It includes extended multibyte read progress and distinguishes snapshots made
under earlier character-counting rules.
It retains byte-valued shell data, selected read/slice locales, parameter-transform inputs,
resolved indirect targets, assignment expansion modes, the zeroth shell argument,
selected positional slice operands, selected variable names and each scope's noglob setting.
All host commands use invocation boundaries. Stage redirection cleanup, invocation launch state and original command contexts, child signal queues, scheduled task frames, pipe endpoint
ownership, queued I/O receipts and scheduler position are included. It records original and dynamic source,
script identifiers, eval/source/trap frames, retained source text and arguments, signal queues and deliveries, pending exit handlers and errexit decisions, saved shell options,
directory stacks and pending stack operations, partial words and pending separators, quoted pathname patterns and directory traversal, nested parameter frames and pending assignments/errors, removal/case/replacement operands, saved search patterns, replacement quoting and quoted empty markers, arithmetic AST tokens/operands/writes and work counters, unbound-variable decisions, captures, loop and case progress, pattern work, function definitions/call scopes,
subshell and pipeline scopes, selected pipefail rules and accumulated statuses, pipe buffers and cursors, redirection scopes, document buffers, read progress and file read-ahead, descriptor positions, and control transfers, and rejects earlier
experimental checkpoint versions.

`set -P`, `set -o physical`, and `shopt -so physical` make subsequent `cd`,
`pushd`, and `popd` resolve symbolic links physically. `cd -L` overrides that
mode for one command, and `set +P` restores logical resolution. The option
survives checkpoints, is shared by function calls, and is isolated in subshells,
command substitutions and pipeline stages. In physical mode, `CDPATH` and
`cd -` print the selected path spelling while `PWD` records the resolved path.

`export -f name` and `declare -fx name` make a function available in registered
commands' environments as `BASH_FUNC_<name>%%`. `export -nf name` or
`declare +x -f name` removes that attribute. Redefining an exported function
keeps its attribute; unsetting the function removes it. Subshells, substitutions
and pipeline stages isolate these changes, while functions share their shell's
function table. Names can contain punctuation, numeric prefixes, Unicode or raw
bytes. A quoted or expanded definition name fails only when that definition
executes; substitutions in the name do not run. Function entry and exit events
carry the name as a string or byte array.

`export -pf` lists exported definitions with their attributes. Declaration
listings with `-p` inspect attributes without changing them, so
`declare -fxp name` does not export an unexported function. Each selected
mutation or listing has a declaration boundary and retains its operand cursor.

Environment serialization preserves the function's body bytes, here-documents,
nested syntax and redirections without executing the body. A prepared invocation
keeps that exact environment even when a later signal redefines the function.
`exec -c` clears function exports along with the rest of the command environment.
Use `environmentEntries(context.env)` to read the prepared environment as
`{ name, value }` pairs of Contracts `ShellValue`s. It preserves byte names and
duplicate entries that a string-keyed object cannot represent. Pass either
field to Contracts' `shellValueBytes()` when you need its exact bytes. The
ordinary `context.env` object contains text names, with the last value for a
repeated name. `export -f` rejects names containing `/` or `=`, as Bash does;
declaration and automatic exports retain their distinct Bash behavior.
Host-provided `BASH_FUNC_` entries remain environment data; execution requires an
explicitly supplied shell definition rather than an automatic environment import.
