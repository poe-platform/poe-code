# Durable Safe Bash core

Build `packages/safe-bash-core-durable` as a standalone alternative interpreter.
Do not connect it to existing Safe Bash consumers, root workspaces, or runtime
selection. Work on main, use failing tests before implementation, and deliver
atomic improvements after focused validation.

## Work window

The user requests 96 hours of implementation/testing. Started 2026-12-24 at
04:51:24 UTC; do not declare the goal complete before 2026-12-28 at 04:51:24 UTC.
Hourly T3 continuations are registered as
`scheduled-task:c220a79c-6248-4b87-bb39-cb018d4ce43c`; first run is 05:51:38 UTC.
Disable that schedule after the window and final validation. Scheduled wakeups
depend on runtime availability and are not evidence of uninterrupted work.

## Design investigation

Independent read-only brainstorms with Gemini Neon, Fable 5.2, and Astra 6.3
completed before implementation. Their conclusions are summarized below.

Current source observations:

- There is no existing `packages/safe-bash-core` directory. The current shell
  lives in `packages/safe-bash/src/shell`.
- Its session snapshots contain shell state, but pending control flow is held
  inside runtime calls. That is different from a durable execution checkpoint.
- Its parser retains some syntax provenance in WeakMaps. Serializing its AST
  naively would lose information.
- SafeJS explicitly represents interpreter jobs and provides dump/restore.
- Existing command handlers and filesystem capabilities must not be embedded in
  serialized checkpoints. Commands in flight need explicit semantics.

## Qualification plan

1. Synthesize the three brainstorms and select the smallest sound first slice.
2. Add package-local tests for pausing before effects and resuming serialized
   checkpoints in fresh instances without repeating completed commands.
3. Implement explicit control frames and boundary events, then shell syntax in
   incremental slices: sequencing, conditions, loops, functions, substitutions,
   pipelines, redirects, subshells and traps.
4. Test checkpoints at every supported boundary against uninterrupted results,
   including output bytes, statuses, variables, filesystem changes and budgets.
5. Reject unsupported syntax/resources explicitly; validate snapshot structure,
   version, program identity, frame references and host capability rebinding.
6. Exercise pause requests during async commands, cancellation, reentrancy,
   repeated recovery, resource exhaustion, and external effects whose completion
   cannot be inferred after a crash.
7. Build and inspect the standalone package; add owning CI according to repository
   conventions while preserving isolation from existing runtime consumers.

## Progress

All three requested model brainstorms completed. Gemini and Astra recommended
explicit AST frames; Fable recommended a bytecode VM. The user explicitly chose
AST frames. Use frames, not bytecode. The models agreed on no replay, cumulative
budgets, no live handles/promises in snapshots, and atomic opaque commands.

Important review decisions:

- A before-command boundary precedes expansions and redirects; before-dispatch
  separately exposes expanded arguments.
- Do not claim sequential buffered pipelines preserve streaming semantics.
- Do not reopen retained file descriptions by pathname and claim inode identity.
- Start with a small own parser. The existing pinned aggregate's unpacked size
  is about 477 MB; depending on it solely for parsing also obstructs a future
  replacement core. Unsupported syntax must fail before execution.
- Snapshot strings contain exact source text and require the caller's source on
  restore; compare exactly rather than adding a source hash with no new purpose.

Initial implementation now has 19 passing tests: restore every command boundary,
conditional lists/scalars, unsupported syntax preflight, active-command guards,
persisted limits, malformed snapshots, no retry after command rejection, live
pause/resume, cancellation while paused, closed command output, parser/expansion
cases, and sticky output-budget failure even when a command catches the error.
Contracts 0.0.32 pins SafeFS 1.0.148; the package test dependency matches it exactly.
Build, package lint/typechecks and repository workflow lint pass. A real packed
tarball was installed into an empty consumer and exercised for public imports,
fresh-instance restore, exact effect counts and binary output. That temporary
consumer and tarball have been removed.

The package owns a GitHub Packages CI workflow and is absent from root workspaces
and all existing consumers. No CLI visual behavior changes. Runtime is portable
TypeScript using the existing published Contracts registry and filesystem types.

Initial delivery: `44fc2e392e0f36a9ba81745a1e790e4e941ff229` was verified as remote
main. Owning CI and GitHub Packages publication succeeded in run `51514995749`.
Root Package CI run `51514995662` also completed successfully.

Nested brace groups were delivered as `734c549683f6c0351bd3e6db5c1a21703aa60c23`,
verified on remote main. Owning CI/publication succeeded in run `51515721598`.
The group slice added explicit script references, enter/leave events, frame
ownership validation, syntax-depth limits, and checkpoint format 2.

For loops were delivered as `e7d0cc3e031e177a6cf95a73d801d722b7621b8a`, verified
on remote main. Owning CI/publication passed in run `51516387619`. The loop slice
adds saved expanded iteration lists, a boundary before each iteration, and
cumulative iteration budgets. Checkpoint format is 3; earlier experimental
formats fail explicitly. A failing test caught a tightened budget bypass between
a loop boundary and the pending assignment; admission now happens immediately
before that assignment.

Conditional branches were delivered as `1cb7c43e1a4680052b659194f231ba8cf16bd700`,
verified on remote main. Owning CI/publication passed in run `51516890793`.
The conditional slice also accepts self-delimiting compound commands before
their enclosing terminator and validates parent kinds before child references.

While/until loops were delivered as `16f346f4b4439e396db0c928dfde8e5d6a7efdca`,
verified on remote main. Owning CI/publication run `51517392003` and root Package
CI run `51517392076` both succeeded. GitHub Packages version `0.0.5` was installed
into an empty consumer and passed public-import, nested loop/branch restoration,
filesystem side-effect, and binary output checks. This version is published and
verified, but the overall 96-hour task is not complete.

A further filesystem qualification test brought the suite to 43 cases. It uses
the memory SafeFS backend and confirms that destroying/restoring at every nested
event neither loses nor repeats file appends. Delivered as `56138e245ce`, verified
on remote main. Owning CI/publication run `51517993876` and root Package CI
`51517994046` passed. Published version `0.0.6` passed installed public-import,
restore, filesystem append and binary output checks.

Control transfers now use an explicit unwind frame. `break`, `continue`, and
`exit` have normal command boundaries, then `before-unwind` before each frame
removal/reset. Restore retains the pending transfer; it never re-runs a completed
intrinsic or command. Recorded shell cases cover nested loop levels, negated
compounds, invalid arguments, signed 64-bit statuses, and transfers from loop
conditions. While/until have a separate entry phase to avoid charging entry again
after a condition's continue. This changes checkpoint interpretation: format 4
rejects earlier snapshots. The expanded suite includes live pause during unwinding
and malformed-transfer validation. Delivered as `2f2ed3cd2f`, verified on remote
main. Owning CI/publication `51519934897` and root Package CI `51519935085` passed.
Published version `0.0.7` passed fresh installed-package checks for restoring every
boundary, exact filesystem effects, binary output, and all three control transfers.

Functions now have source-backed definitions and durable call frames. Function
entry/leave events bracket argument installation and scope cleanup; a frame keeps
its original body through redefinition. Local variables use saved values/export
flags with Bash's dynamic scope. Return unwinds to the nearest call while exit
cleans every active scope. Function calls isolate loop-control targets. Positional
arguments include quoted argument vectors, count, joined arguments, and multi-digit
indices. The call-depth ceiling survives restoration. Format 5 records function
tables, positional arguments, and scopes; earlier experimental formats reject.
Tests cover nested/recursive calls, return status, redefinition, live pause before
cleanup, exited scopes, malformed snapshots, and tightened entry limits. Delivered
as `0ad82e9b4f`, verified on remote main. Owning CI/publication `51521664528` and
root Package CI `51521664637` passed. Version `0.0.8` passed installed-package
checks for nested scopes, arguments, return status, exact filesystem effects,
binary output, and restoration at every boundary.

Positional controls add `shift [n]` and implicit for lists. Loops capture the
argument vector once; completed shifts persist and nested calls restore the
caller's already-shifted vector. Recorded reference cases cover invalid/overflow
counts and the fatal too-many-arguments path. The slice had 67 passing tests.
Delivered as `485781d976`, verified on remote main; owning CI/publication
`51522319895` and root Package CI `51522319888` passed. Published version `0.0.9`.

Command substitution uses explicit word-part cursors and child-scope frames, with
saved environment, output capture, and enter/leave boundaries. It restores without
repeating completed child commands, including midway through one word. Child scope
cleanup isolates variables/functions/arguments and local declarations; filesystem
effects are shared. Exit/return/inherited loop transfers stop at the child boundary.
Captured output is charged cumulatively even after incorporation. Format 6 adds
partial expansion fields and the total byte counter. Substitution text currently
requires valid UTF-8; it preserves BOMs, strips trailing LF, removes NUL with one
diagnostic, and rejects invalid UTF-8 rather than silently replacing bytes.
Tests include forged saved-environment fields attempting to overwrite limits,
live pause before the second substitution, strict frame/buffer ownership, nested
captures, and restoration with filesystem effects. Delivered as `8d72f909a1`,
verified on remote main. Owning CI/publication `51524047142` and root Package CI
`51524047097` passed. Published version `0.0.10` passed fresh installed checks
through nested function/substitution scopes, argument shifts, implicit loops,
and exact filesystem effects. This slice had 78 passing tests.

Redirections now have explicit target/apply/body/cleanup frames. JSON stores
descriptor references and offsets; live retained handles stay in a host-provided
`files` map. Restore validates every binding before transferring ownership, never
reopens by pathname, and rejects active owners. Thus rename/replacement retain
inode identity. Cross-process recovery requires a host able to rebind equivalent
resources; JSON alone cannot recover open handles. Format 7 records these scopes.

Events bracket redirect effects, outer-scope restoration, and each file release.
The suite restores after every boundary through reads, append, descriptor aliases,
nested substitutions, compound commands, and return cleanup. Per-description I/O
queues prevent aliased writes racing their cursor; pause and failure cleanup drain
admitted operations. Backend I/O failures are sticky, and ambiguous release errors
are never retried. Command admission precedes redirect effects and failed redirects
consume a slot. Closed stderr suppresses shell diagnostics without aborting control
flow. Released bindings cannot be reclaimed through a stale copied map, including
while release is pending. The slice had 98 passing tests, with lint/typechecks and
build passing. Delivered as `0fc7a5d8e9`, verified on remote main. Owning
CI/publication `51527902585` and root Package CI `51527902404` passed. Published
version `0.0.11` passed fresh installation, tarball integrity/contents checks,
and 70 checkpoint restores across nine host calls, with exact output, rename
identity, concurrent descriptor writes, and all file bindings released.

Parenthesized subshells add explicit enter/start/body/finish frames. Entry emits
before state copying; leave emits before parent restoration. Variables, functions,
locals and argument shifts are isolated; binary output and open-file positions
are shared. Parenthesized subshells reset inherited loop targets, unlike command
substitutions (confirmed manually against Bash and recorded in tests). Child exit
and inherited function return stop at the nearest child scope. Format 8 validates
saved scopes and child-frame ownership. All 104 tests, lint/typechecks and build
passed. Delivered as `d0b7150897`, verified on remote main. Owning CI/publication
`51528893144` and root Package CI `51528893151` passed. Published version `0.0.12`
passed fresh installation and 74 boundary restores through six host effects,
nested subshell/function/substitution scopes, binary output and retained files.

Dynamic source is stored once per distinct successfully parsed eval body and
reparsed into stable script identifiers on restore, without execution. Eval has
enter/body/finish frames; it shares the caller's state/control targets, saves
temporary prefix assignments, and unwinds those assignments on transfers.
Dynamic function definitions remain callable after restore. Invalid syntax runs
no partial body and returns status 2. Function/eval depth share maxCallDepth.
Events now include their owning source text alongside source-relative offsets.
Regression tests cover source ownership during unwinding and temporary local
declarations inside eval, including inheritance into subshells/substitutions.
Format 9 validates dynamic sources and frame references. All 113 tests,
lint/typechecks and build passed. Delivered as `e6bdf0c62d`, verified on remote
main. Owning CI/publication `51530423850` and root Package CI `51530423777` passed.
Published version `0.0.13` passed fresh installation and 83 boundary restores
through seven effects, dynamic functions, local/eval/subshell scopes and file
output. Matching tarball integrity was verified; temporary consumers were removed.

EXIT traps have explicit enter/body/finish frames and an at-most-once flag per
shell scope. An explicit exit suspends its unwind while the handler runs, keeping
function locals, eval prefix bindings and open redirections visible. Normal
completion also invokes the handler. The original status survives ordinary
handler commands; handler exit or inherited-function return can replace it.
Subshell/substitution scopes reset inherited traps and may install their own;
handlers reset inherited loop targets. Trap frames reuse saved dynamic sources.
Format 10 validates trap definitions, suspended exits, handler targets and the
active handler's fired flag across child scopes. All 122 tests, lint/typechecks
and build passed. Delivered as `c0dddc8679`, verified on remote main. Owning
CI/publication `51531825300` and root Package CI `51531825118` passed. Published
version `0.0.14` passed fresh installation and 72 checkpoint restores across six
effects, retained redirections, function locals, temporary eval bindings, child
handlers and an overridden exit status. Host abort/failure does not invoke shell
handlers.

Host-delivered signals now queue through `deliverSignal()`. HUP/INT/QUIT/USR1/
USR2/PIPE/ALRM/TERM have fixed numbers and default exit statuses. Duplicate pending
names coalesce; handlers and control transfers defer delivery. A delivery frame
records the chosen action before dispatch. Caught handlers preserve interrupted
status, may mutate shell state or transfer control, and never recompute prepared
arguments. Default termination uses the same resumable unwind and EXIT cleanup,
without charging a command. Child scopes preserve ignored signals and reset caught
ones. Format 11 validates queues, delivery frames, handlers and interrupted unwind
origins. All 131 tests, lint/typechecks and build passed. Delivered as `497989bf8a`,
verified on remote main. Owning CI/publication `51533755999` and root Package CI
`51533756111` passed. Published version `0.0.15` passed fresh installation and 50
checkpoint restores across four effects, signal coalescing, prepared arguments,
default TERM termination, EXIT cleanup and retained file release.
Package dependencies disappeared during this slice and were
restored with package-local `npm ci` using its exact lockfile; no shared symlink
was used. Temporary registry credentials were removed.

During pipeline scope review, a regression test exposed signals delivered before
child installation saving stale parent state and treating an uninstalled child as
an unwind target. Scope selection now includes only installed children; entry
recaptures current parent state after any signal handler, and interrupted pending
substitutions release their unused captures. All 132 tests and lint/typechecks
pass. Build also passed. Delivered as `ca0de4459c`, verified on remote main.
Owning CI/publication `51534664518` and root Package CI `51534664641` passed.
Published version `0.0.16` passed fresh installation, 55 checkpoint restores,
four effects, parent-state preservation and default termination before child
installation. Tarball integrity matched registry metadata.

Pipeline preference was requested asynchronously: bounded sequential stages first,
or keep pipelines unsupported until streaming can resume safely. No answer arrived
after several minutes. Proceeding with the stated assumption of bounded sequential
stages, with explicit streaming limitations and a finite buffer ceiling. The user
can still steer this choice.

Sequential pipelines now have explicit per-stage AST frames and enter/leave
boundaries. Stages isolate shell state, reset caught traps, inherit the original
incoming status, and retain byte input/output buffers and cursors. The last stage
sets pipeline status; negation applies once. Stage redirections override endpoints.
The shared maxPipelineBytes ceiling defaults to 1 MiB, counting all retained
buffers, including consumed input until stage completion. This is deliberately
non-streaming: unbounded producers fail the ceiling rather than receiving early
SIGPIPE. Format 12 validates pipe ownership, modes, positions and stage scopes.
Syntax-depth restore validation now traverses script references because pipeline
stage wrappers are appended after their nested bodies.

All 147 tests pass, including every-boundary restoration, binary data, nested
pipelines/substitutions, retained files, child handlers, entry signals, local and
loop isolation, partial input cursors, cumulative budgets and malformed snapshots.
A failing test exposed diagnostics on read-only pipe stderr aborting execution;
those now preserve shell status, matching existing read-only-file behavior.
Lint/typechecks and build passed. Delivered as `ef2de73960`, verified on remote
main. Owning CI/publication `51536726841` and root Package CI `51536727040`
passed. Published `0.0.17` passed a fresh installation and 84 checkpoint restores
through nested pipelines, substitution, entry signals, binary bytes and retained
files; a separate producer exceeded the buffer ceiling as expected. Integrity
matched metadata; temporary consumer and credentials were removed.

Environment builtins now support export operands, export -n, and unset with
optional -v/-f selection. Export assignment words suppress splitting. Temporary
prefix assignment behavior was checked manually against Bash and recorded in
tests without invoking native shells from tests. Attributes, unset names and
function deletion use existing snapshot fields. A failing test exposed unset of
an unassigned local deleting a same-named function; active local bindings now
prevent that fallback. Every-boundary tests cover locals, child isolation,
prototype-like names, invalid operands, prefix assignments, active function
deletion, unsupported forms and retained command budgets. All 156 tests pass;
lint/typechecks and build passed. Delivered as `beed714ca6`, verified on remote
main. Owning CI/publication `51537508131` and root Package CI `51537508081`
passed. Published `0.0.18` passed fresh installation, tarball integrity verification,
65 checkpoint restores and six environment observations through function locals,
substitution, pipelines, prefix assignments and function removal. Temporary
consumer, cache and credentials were removed.

Working-directory support now implements cd -L/-P, HOME, OLDPWD and CDPATH using
the existing Contracts filesystem runtime. It validates directory type and
traversal access, releases lookup references before completion, and preserves
the existing PWD/OLDPWD export attributes. Logical dotdot validates intermediate
directories before removing path components; physical traversal follows symlinks.
Directory state is path-based, not a retained inode; the README states the rename
limitation. Active cd pauses wait for authorization and release. Cleanup failures
are sticky and not retried. A closed output descriptor while printing cd's new
destination returns status 1 while preserving the successful directory change.
Constructor and snapshot validation now reject relative/NUL working directories.
Recorded Bash checks exposed relative HOME incorrectly consulting CDPATH; the
failing regression now excludes that lookup. All 166 tests, lint/typechecks and
build passed. Delivered as `25e9fcf4cd`, verified on remote main. Owning
CI/publication `51538651576` and root Package CI `51538651604` passed. Published
`0.0.19` passed fresh installation and 44 checkpoint restores across logical and
physical directories, substitution, subshells, relative redirections and retained
file cleanup. Tarball integrity matched metadata; temporary artifacts were removed.

The colon builtin now succeeds after normal argument expansion and redirection,
ignores its temporary prefix assignments, and uses normal command admission.
Three tests initially failed and now pass: expansion effects occur once, registry
overrides cannot replace it, redirections do not retruncate after restore, and
loop conditions cannot reset command limits. All 169 tests, lint/typechecks and
build pass. Delivered as `b8ac07cbeb`, verified on remote main. Owning
CI/publication `51539023029` and root CI `51539022941` passed. Published `0.0.20`
passed a fresh installation and 39 checkpoint restores through four effects,
substitution and retained-file cleanup. Tarball integrity matched metadata.

An environment audit found that host entries whose names are not shell identifiers
(for example vendor.option) execute successfully but made their own snapshots
unrestorable. A failing test now covers them at every boundary across subshells
and pipelines. Saved environment values and exported names retain the platform's
string maps; shell assignment and local-name validation remain strict. All 170
tests, lint/typechecks and build pass. Delivered as `ce850f439d`, verified on
remote main. Owning CI/publication `51539290216` and root CI `51539290275`
passed. Published `0.0.21` passed a fresh installation and 50 checkpoint restores,
with five environment observations across locals, subshells, pipelines and eval.
Tarball integrity matched metadata. Temporary consumers, credentials, caches
and test logs were removed after verification.

For this checkout, Node 26.15.0 is available under
`out/durable-tools/node_modules/node/bin`. Prefix PATH with that directory when
running the package's maintained test/lint/build scripts. The package has its own
installed dependencies; do not install through a shared node_modules symlink.

Sourced scripts now use read/enter/body/finish AST frames. before-source-read
precedes file acquisition; source-enter follows a complete UTF-8 read and closure;
source-leave precedes argument and prefix-assignment restoration. The frame keeps
read text before compilation and then references the shared dynamic source table.
Return chooses the nearest active source or function; source frames remain
transparent to caller loop transfers. Provided arguments restore on return; an
argument-free source shares positional changes. PATH lookup falls back to cwd.
Regular files only; invalid text/syntax executes no partial body. Input bytes,
command quotas and call depth carry through snapshots. Cleanup errors are sticky.
Format 13 validates source phases, arguments, body ownership and return targets.

Seven tests first failed, then passed after implementation; seven further tests
cover active-read pauses, source-entry signals, EXIT handlers, malformed snapshots,
UTF-8 across chunks, failed closure and nested function returns. All 184 tests,
lint/typechecks and build pass. Delivered as `d970fbfdbd`, verified on remote main.
Owning CI/publication `51541402570` and root CI `51541402680` passed. Published
`0.0.22` passed a fresh installation and 72 checkpoint restores through five
effects, nested source returns, entry signals, dynamic functions and retained
redirections. Both sourced files changed after reading; no completed input was
reread, and the exact input-byte count survived. Tarball integrity matched
metadata. Temporary consumer, credentials, cache and test log were removed.

Case selection now uses explicit subject/pattern/match/select/body/finish frames.
Words use the existing expansion frames with scalar semantics, retaining pattern
quoting through escaped text. Subject and pattern substitutions resume exactly
once; skipped alternatives are never expanded. Supports ;;, ;& and ;;&, nested
cases, optional opening parentheses, empty clauses and case redirections.
before-case-pattern precedes expansion/matching; case-selected precedes a body.
Signals cannot recompute a saved subject or chosen branch.

The matcher handles anchored *, ?, escapes, bracket lists/ranges/negation and
named ASCII character classes without regular expressions. Unicode code points
define character matching; locale collation and extended patterns remain
unsupported. maxPatternSteps defaults to 1,000,000 and counts input size, compilation,
scanning and backtracking cumulatively. Format 14 validates case frame ownership
and counters, and restore cannot raise the saved ceiling. Thirteen new tests
cover semantic matrices, lazy expansion, fallthrough, scopes, statuses, entry
signals, live pauses, malformed snapshots and budgets. All 197 tests, lint/
typechecks and build pass. Delivered as `3147c1a416`, verified on remote main.
Owning CI/publication `51543989811` and root CI `51543989871` passed. Published
`0.0.23` passed fresh installation and 75 checkpoint restores through seven
effects, nested sourced returns, entry signals, skipped patterns, fallthrough,
retesting and retained redirections. Matching work remained at 94 units; a
separate bounded match failed its ceiling before any command effect. All file
bindings were released. Tarball integrity matched metadata; temporary consumer,
credentials, cache and test log were removed.

Lazy parameter defaults and alternatives now use nested AST frames with explicit
enter/expand/finish phases and saved word paths. Supports -, :-, + and :+;
unselected words run no substitutions. parameter-enter precedes selection;
parameter-leave retains the expanded result before parent incorporation. Partial
fields preserve quoting and positional vectors without flattening/re-splitting.
Substitutions nested inside defaults retain their root command's prefix assignments
and last substitution status. Format 15 validates parameter paths, parent phases,
cursors and inherited expansion modes; syntax ceilings traverse nested words.

Ten new tests cover lazy effects, quoting matrices, empty positional vectors,
assignments, patterns, loops, redirects, signals, live cancellation, malformed
checkpoints, twenty nested defaults and cumulative command/output budgets.
Recorded Bash comparisons exposed nested quote escape rules and the zero-argument
${@:+word} case. Regressions also caught process substitutions hidden in fallback
words and eagerly joining an unused positional value; both are fixed. Unsupported
assignment/error forms, dollar quoting and process substitutions still reject.
All 207 tests, lint/typechecks and build pass. Delivered as 6166b002da, verified
on remote main. Owning CI/publication 51546914105 and root CI 51546914129 passed.
Published 0.0.24 passed fresh installation and 90 checkpoint restores through ten
effects and nine parameter entries, including local scopes, entry signals,
prefix assignments, lazy skipped substitutions, patterns and retained-file cleanup.
A separate output-limit check failed as expected. Tarball integrity matched
metadata; temporary consumer, credentials and cache were removed.

Arithmetic commands ((...)) now have a command frame owning the existing arithmetic
evaluator directly. No synthetic source or bytecode is used. Six tests first failed
on unsupported syntax and now pass, covering statuses, nested conditions/loops,
function locals, dynamic eval/traps, pipelines, redirection ordering, partial writes
on errors, pending signal effects and malformed command-owned snapshots. Recorded
Bash cases distinguish command arithmetic errors (status one, continuation allowed)
from expansion errors (shell-scope exit); nounset remains fatal in both. Format 26
validates direct arithmetic ownership and includes its words in syntax/unwind scans.
All 315 package tests, lint/typechecks and build pass. Source commit 5fac8aa75f is
verified on remote main. Owning CI/publication 51570789735 and root CI 51570789796
passed. Published 0.0.37 passed fresh installation and the 112-boundary expansion
scenario above, live mutation pause/limit checks and EXIT error recovery. An added
98-boundary command scenario exercised arithmetic while conditions, three loop
iterations, signal-delivered mutation before a selected increment, handled division
errors, failed redirections before effects, and retained diagnostic/output files.
It had six host effects, 200 arithmetic units and 20 commands. Command, iteration
and arithmetic ceilings survived restoration; every file binding released.
Tarball SHA-512 matched metadata and temporary consumer, credentials, cache and
local test evidence were removed. Documentation commit
325c2e7c8f also passed root CI 51569991480.

Arithmetic for loops are implemented locally. Native Bash stdin investigations establish:

- Initialization executes once; condition and increment expand/evaluate each time.
  Lexically empty conditions mean true; empty expanded strings mean false.
  continue executes increment; break skips it. Support
  do/done and brace bodies, with optional semicolon/newline before either body.
- Arithmetic errors in any header phase return one and end the loop, keeping
  earlier writes. These errors alone do not trigger errexit, even with set -e.
  Nounset and nested arithmetic expansion errors still exit their shell scope.
- The loop returns the last body status, or zero if no body ran. break/continue
  set their ordinary status. Header arithmetic does not overwrite shell status;
  command substitutions within it do. Example: false; for ((i=0;i<2;i++)); do
  record "$?"; false; done observes one at each body. Increment substitution
  returning seven makes the next body observe seven, but final loop status still
  comes from the final body. Preserve state.status and the saved body status
  separately; do not force a boolean arithmetic status into the shell state.
- Redirections precede initialization; a failed redirect leaves i unset.
  Empty do/done bodies are syntax errors.

An arithmetic-for AST node retains three expression words and a body script.
Direct arithmetic frames select the appropriate word and reuse saved assignments
and errors. Loop frames retain header phase, body status and iteration index.
loop-initialize/condition/increment and loop-body precede each phase and admission.
Nested break/continue targets preserve the increment on continue, plus cumulative
command/iteration/arithmetic limits. Header semicolons split only at the outer
arithmetic level, retaining nested substitutions and quoted text. Format 27
validates loop phases, indices and evaluator ownership.

Nine focused tests pass, including every-boundary restoration, live pause before
an increment, partial errors, child isolation, retained source and file bindings,
and signals that change variables or leave header phases. A failing signal test
showed that a valid continue before the first body was rejected on restore; the
validator now accepts that state without inventing an admitted iteration. Another
regression caught double negation when unwinding arithmetic frames beneath a
negated loop. Only command frames now apply negation during control transfer.
All 324 package tests, lint/typechecks and build pass. A final regression also
preserves omitted-condition semantics across backslash-newline continuation while
keeping quoted whitespace false. Delivered as 36d2bd5d0d, verified as an ancestor of
remote main. Owning CI/publication 51573002974 and root CI 51573003436 passed.
Published 0.0.38 passed fresh installation and 151 boundary restores across retained
source text, nested loop transfers, selected increments, pre-body continue signals,
binary pipes and output files. Seven effects, 18 commands, five admitted iterations,
345 arithmetic units, 202 input bytes and 21 output bytes were retained exactly.
All original ceilings survived larger restore requests and every file binding was
released. Separate checks passed partial header errors under errexit, negated loop
unwind from a signal, and a live pause before an increment with quota tightening.
Tarball SHA-512 matched metadata; temporary consumer, credentials and cache removed.

Pathname expansion now uses serializable traversal frames. Words retain quoted
pattern protection through splitting, parameters, positional vectors and nested
substitutions. Assignments and other scalar contexts remain literal. Contracts'
iterateFuseDirectory and statFusePath provide borrowed filesystem operations;
before/after boundaries surround directory reads and suffix checks. Handles close
before pause acknowledgment. Saved names survive namespace mutation, while future
directory reads observe the filesystem when resumed. Each traversal captures cwd.

Matching respects slash boundaries, literal leading dots, symlinks, trailing
slashes and original path spelling. Unmatched fields preserve their raw text;
matches sort by Unicode code point. Invalid UTF-8 fails explicitly. Directory
entries and retained names/paths have cumulative ceilings of 10,000 and 1 MiB;
traversal, matching and sorting also charge the existing pattern budget. Format 28
validates word/pattern ownership, traversal phases, path indices and counters.

Eleven new tests cover every-boundary restoration, quote protection, namespace
mutation, signals, redirects, live pauses during directory I/O, quota persistence,
invalid snapshots and error cleanup. Two former unsupported-glob expectations
now exercise supported pathname behavior and still-unsupported tilde expansion.
All 335 package tests, lint/typechecks and build pass. Native Bash observations
also confirm backslashes supplied by variables interact with following quoted
pattern parts; no separate quote-rewriting rule is needed. Delivered as
b38f6f960e, verified on remote main. Owning CI/publication 51576176003 and root
CI 51576176255 passed. Published 0.0.39 passed a fresh install and 48 boundary
restores while changing directory entries and delivering a cwd-changing signal.
Four effects, four directory reads/releases, seven commands, nine enumerated
entries, 82 glob bytes, 377 pattern units and 43 output bytes were retained.
Open output bindings released; larger restore requests preserved original limits.
A live pause preceded directory I/O, and a cumulative entry ceiling stopped the
second enumeration without repeating the first command. Tarball SHA-512 matched
metadata; temporary consumer, credentials and cache removed.

A post-delivery audit reproduced swallowed glob cleanup errors with two failing
tests: ENOENT from releasedir and EACCES from suffix lookup forget were treated as
ordinary no-match outcomes. Globbing now resolves the path first, retains that
inode during enumeration, and keeps cleanup outside the no-match catch. Directory
opening/reading/releasing failures after resolution fail execution, even for those
errno codes. Lookup paths that are missing, non-directory, inaccessible or cyclic
still contribute no matches. Both ownership releases are attempted once, and the
original read error survives secondary cleanup failures. Three regressions and
all 338 tests pass with lint/typechecks and build. Delivered as 337de8fc7b, verified
on remote main. Owning CI/publication 51577061449 and root CI 51577061536 passed.
Published 0.0.40 passed the fresh-install 48-boundary glob scenario above, plus
directory-release, suffix-forget and combined primary/cleanup failure checks.
Neither commands nor failed cleanup operations repeated. Tarball SHA-512 matched
metadata; temporary consumers, credentials and caches removed.

An additional recovery audit composed functions/locals, parameters, arithmetic
loops, case, source/eval, substitutions, globbing, here-document/read, pipelines
and retained redirections. It compared uninterrupted stepping with restoration at
every boundary, injecting one USR1 handler at each of 39 distinct boundary kinds.
All 80 runs and 5,677 restores had identical events, effects, output, filesystem
contents and counters; every file binding released. The executable audit is kept
in the session tool store as globRecoveryAudit, with no generated repository file.
The next slice should continue shell compatibility and recovery hardening; do not
mark the 96-hour goal complete after this delivery.

The parser audit then reproduced a pathname-expansion regression: a[0]=value was
accepted as a command name after unquoted brackets became legal. Prefix-position
lookahead now rejects unsupported array assignment before parsing/executing that
command, including scalar prefixes, redirections, quoted/dynamic/nested subscripts,
whitespace and line continuations. Bracket words after a command name or in a for
list remain pathname patterns; quoted assignment punctuation stays an ordinary
word. Recorded Bash comparisons established these distinctions. A failing parser
regression now passes; all 339 tests, lint/typechecks and build pass. Delivered as
727e54590d on remote main. Owning CI/publication 51578321376 and root CI
51578321377 passed. Published 0.0.41 passed fresh installation, ten rejected array
prefixes, and 36 boundary restores preserving ordinary argument/command globs and
an eval rejection with status two. The installed glob recovery and cleanup checks
also passed. Snapshot shape remains version 28.

The same audit reproduced continued names being misclassified: x followed by a
backslash-newline and =value ran x=value as a command; continued for-variable and
function names rejected. Assignment recognition now uses the first unquoted text
part, and plain spelling uses parsed text with continuations removed. Quoted or
escaped assignment punctuation still does not make an assignment. The failing
every-boundary regression now preserves substitutions exactly once, temporary
prefixes, export scalars, loop names and function names. All 340 tests,
lint/typechecks and build pass. Delivered as 7954bed584, verified as an ancestor of
remote main. Owning CI/publication 51578798639 and root CI 51578798716 passed.
Published 0.0.42 passed a fresh installation and 48 boundary restores with one
substitution, 13 commands, 29 output bytes and all output bindings released.
Quoted assignment punctuation retained ordinary command semantics. Tarball SHA-512
matched metadata; temporary consumer, credentials, caches and test logs removed.

Continued compound keywords now match without rewriting source. keyword() returns
the consumed source width, skipping backslash-newline, and callers use that width
to advance. This covers conditional/loop/case/function keywords, brace bodies and
negation. Matching still requires a token boundary, so continued keyword prefixes
and quoted words remain ordinary names. Recorded Bash checks confirmed continued
braces and negation, including negation adjacent to a subshell.

Five new tests include every-boundary restoration with exact command offsets,
quoted here-document contents, source matching, retained source after filesystem
mutation, eval, signals and output bindings. Two initial keyword tests and the
brace test failed before their corresponding fixes. All 345 tests,
lint/typechecks and build pass. Snapshot shape stays version 28. Delivered as
3eed04d5af, verified on remote main. Owning CI/publication 51580135249 and root CI
51580135369 passed. Published 0.0.43 passed fresh installation and 147 boundary
restores: ten host effects, 29 commands, five iterations, 494 input bytes and 65
output bytes, with seven exact original command offsets. Source-file mutation
after reading, nested eval, a signal handler and literal here-document contents
all survived. All file bindings released. A live pause before a continued while
body kept its selected condition and cumulative ceiling. Tarball SHA-512 matched
metadata; temporary consumer, credentials and cache removed.

The token audit reproduced continuations inside operators and expansion openers. Recorded Bash
cases accept split &&, || and case ;;, while this parser currently rejects them.
More seriously, an opening (( split by backslash-newline is accepted as nested
subshells and returns 127 with "1: command not found" for expression 1 (Bash: zero).
A quoted $(emit) with the dollar and opening parenthesis split is returned as the
literal $(emit), with zero emit calls (Bash executes emit). A backslash at the end
of a comment does not continue that comment in Bash; global source stripping
would change its meaning.

Token matching now skips continuations between operator characters and reports
consumed raw source width. Expansion names, parameter operators, arithmetic
openers/closers, descriptor numbers and redirection operators use the same lexical
rule. Substitution-shaped document delimiters retain literal spelling after
continuation removal and never execute. Single-quoted text and quoted document
bodies remain unchanged. Continued array append syntax rejects before effects;
the audit also caught $$ silently becoming literal text, so process parameters
now reject explicitly with or without a continuation.

Six new regressions first failed on the corresponding defects, including old
snapshot admission. All 351 tests, lint/typechecks and build pass. Format 29 rejects
format 28 because previously accepted continued tokens could now produce different
AST kinds. Every-boundary tests retain exact substitution offsets, selected case
branches, argument values, command counts and file ownership. Delivered as
fa0b086fd6, verified on remote main. Owning CI/publication 51582272467 and root CI
51582272706 passed. Published 0.0.44 passed fresh installation and 104 boundary
restores with 12 host effects, 19 commands, 414 input bytes, 109 output bytes and
two exact substitution offsets. Source mutation after reading, a signal during
parameter matching, descriptor aliasing, literal delimiters and live arithmetic
pause all passed. Format 28 rejected; original ceilings survived larger restore
requests and all file bindings released. Tarball SHA-512 matched metadata;
temporary consumer, credentials and cache removed.

A further insertion audit placed a backslash-newline at every source position in
two representative scripts with functions, local variables, parameters, arithmetic,
loops, case, command lists, redirected groups, descriptor aliases and pipelines.
All 267 variants and 16,338 boundary restores preserved event kinds, effect order,
results and counters. The audit lives in the session tool store as
continuedTokenAudit; it created no repository files.

Parameter assignment and error forms now use explicit pending-effect phases.
Supports =, :=, ? and :?. Selected assignment words expand as exact scalars;
parameter-leave precedes applying the assignment and expanding that scalar using
the outer quoting. Export attributes, locals and previous prefix bindings persist
correctly. Special parameters reject assignment before evaluating the fallback.

Error words have independent quoting and message-field semantics. They preserve
literal/quoted whitespace, split unquoted expansion results, and do not perform
pathname expansion. parameter-leave precedes the single diagnostic and shell-scope
exit. Unwind frames now distinguish parameter failures from command/signal origins,
including for/case/redirection words. EXIT handlers see active locals and file
bindings before cleanup, may override status, and do not replay. Child errors stop
at the installed substitution/subshell/pipeline scope. Format 16 stores explicit
expansion modes and validates pending assignment/error phases and unwind origins.

Twelve new tests cover exact scalars, nested effects, quoting/messages, prefix and
local/export behavior, case patterns, every expansion owner, signals, live pauses
before assignment/diagnostics, malformed modes, dynamic eval, EXIT overrides,
special parameters and persistent quotas. All 219 tests, lint/typechecks and build
pass. Delivered as 73ee431f65, verified on remote main. Owning CI/publication
51548918360 and root CI 51548918560 passed. Published 0.0.25 passed fresh installation
and 71 checkpoint restores through four effects and two pending parameter effects.
The installed check changed a sourced file after reading, delivered a signal before
assignment, preserved locals through the error, emitted one diagnostic, applied
EXIT status 9 and released all retained files. A separate diagnostic output ceiling
failed as expected. Tarball integrity matched metadata. Temporary consumer,
credentials and cache were removed.

Here-documents now use deferred parser queues, including independent queues for
command substitutions. Quoted/escaped delimiters retain literal bodies; unquoted
bodies expand through the existing durable word/parameter/substitution frames.
<<- strips leading tabs after joining continued lines. Normalization maps offsets
back to original source, including diagnostics at the body's end. Delimiters are
never evaluated, including substitution-shaped delimiter tokens. Missing closing
delimiters reject before execution; here-strings remain unsupported.

before-here-document precedes expansion and includes fd/delimiter. The prepared
body reaches before-redirection before installation. Document descriptors store
UTF-8 bytes and a shared input cursor directly in snapshots; no file bindings or
temporary host files are needed. Redirection frames own document and file resource
IDs, and before-close precedes their release during ordinary completion and unwind.
maxHereDocumentBytes defaults to 1 MiB across installed buffers, including consumed
bytes until scope cleanup. Input reads and captured substitution output keep their
existing cumulative counters. Format 17 validates buffer bytes/cursors/ownership,
expansion modes and saved ceilings.

Thirteen new tests cover queued and nested documents, quoting, tab stripping,
continuations, skipped branches, left-to-right effects, original offsets, UTF-8,
positional arguments, partial reads and descriptor aliases, live pauses/signals,
malformed snapshots, resource/input/command limits, return and EXIT cleanup.
An extra failing regression fixed normalized EOF error offsets. All 232 tests,
lint/typechecks and build pass. Delivered as 2450b8f535, verified on remote main.
Owning CI/publication 51551305825 and root CI 51551306034 passed. Published 0.0.26
passed fresh installation and 60 checkpoint restores through three effects.
The installed check read 65,536 bytes from an aliased document descriptor, restored
its cursor, and let EXIT consume the remaining bytes into a retained output file.
It changed a sourced file after reading, preserved 131,214 total input bytes and
the buffer ceiling, and released all files/document descriptors. A separate buffer
limit check failed as expected. Tarball integrity matched metadata; temporary
consumer, credentials and cache were removed.

Read now uses explicit input/assign AST frames. before-read precedes each bounded
input step; before-read-assignment precedes variable changes. Supports -r, -u,
-d, -n and -N, named IFS fields and REPLY, EOF/partial lines, escaped separators,
Unicode character counts and dynamic local/export bindings. Prefix targets remain
temporary. Arrays, timeouts and terminal options reject explicitly.

Shared input now keeps file read-ahead with a cursor on the descriptor; documents
and pipes advance their existing cursor. Aliases, child scopes, signal/EXIT handlers
and registered commands consume the same remaining bytes. File cache consumption
avoids copying the whole remaining chunk for each short line. maxInputBytes counts
consumed bytes; maxReadBytes defaults to 1 MiB across active read buffers. Snapshot
format 18 validates read progress, UTF-8 prefixes, cache lengths/cursors and limits.

Fourteen new tests cover every-boundary recovery, line loops, IFS/escape matrices,
NUL and character delimiters, partial UTF-8 across chunks, file mutations, locals,
signals, EXIT cleanup, live backend pauses, malformed snapshots, budgets and failures.
Recorded Bash checks corrected a trailing escaped-space remainder expectation.
Failing regressions caught file cursors ahead of saved positions and invalid UTF-8
reaching a boundary; both are fixed. All 246 tests, lint/typechecks and build pass.
Delivered as 3729fa9e54, verified on remote main. Owning CI/publication
51554848983 and root CI 51554849184 passed. Published 0.0.27 passed a fresh
installation and 100 checkpoint restores through five effects, a signal handler
sharing the read descriptor, sourced-file and input-file mutations after reading,
IFS loops, local targets and EXIT cleanup. The installed check preserved exactly
310 input bytes and the original buffer ceiling. A second check restored a UTF-8
character across the 65,536-byte boundary; another exceeded the read buffer ceiling.
All file bindings were released. Tarball integrity matched registry metadata;
temporary consumer, credentials and cache were removed.

Custom IFS now splits unquoted variables, substitutions and selected parameter
words, preserving non-whitespace empty fields and whitespace grouping. Word frames
retain whether whitespace just ended a field so adjacent expansion parts combine
their separators correctly across pauses. Quoted and scalar modes stay distinct;
positional joining uses the first Unicode IFS character, while scalar @ joins with
spaces. Snapshot format 19 validates the added pending-separator state.

Seven new tests replace the previous unsupported-IFS test and cover boundary
restoration, Unicode/empty IFS, adjacent substitutions and defaults, quoted empty
strings, positional vectors, assignments, loops, patterns, redirects, documents,
error messages, signals, malformed snapshots and cumulative quotas. Recorded Bash
checks exposed different colon-selection behavior for unquoted versus quoted/scalar
* with empty IFS and multiple empty arguments. A further failing regression ensures
wildcard characters consumed as IFS delimiters do not trigger pathname expansion.
All 252 tests, lint/typechecks and build pass. Package dependencies disappeared
externally during testing and were restored from its exact lockfile, without a
shared node_modules symlink; temporary credentials were removed. Delivered as
3c0a60ed00, verified on remote main. Owning CI/publication 51556266856 and root CI
51556266976 passed. Published 0.0.28 passed a fresh installation and 78 checkpoint
restores through seven effects, local IFS changes, interrupted word expansion,
custom/empty positional joins, lazy defaults, for lists and retained output.
A sourced file changed after reading without being reread; input remained exactly
267 bytes and 20 commands preserved the original limit of 30. A separate captured
output check exceeded its ceiling as expected. All file bindings were released.
Tarball integrity matched metadata; temporary consumer, credentials and cache
were removed.

Set now supports -- argument replacement/clearing and plain operands. It uses
existing command dispatch/completion boundaries and positional snapshot state;
there is no new frame or format change. Listing and option forms reject explicitly.
Five tests first failed, then passed, covering empty and leading-dash arguments,
shift, function restoration, subshell/substitution/pipeline isolation, eval/source
sharing, signals after expansion, temporary prefixes, registry overrides and
cumulative command admission. All 257 tests, lint/typechecks and build pass.
Delivered as 57eb569263, verified on remote main. Owning CI/publication 51556892341
and root CI 51556892376 passed. Published 0.0.29 passed a fresh installation and
106 checkpoint restores through eleven observations, function/eval argument edits,
provided and argument-free source calls, child isolation, argument clearing and
caller restoration. A sourced file changed after reading without being reread;
input stayed at 329 bytes and 28 commands retained the ceiling of 40. A separate
set command exceeded its command limit as expected. All file bindings released;
tarball integrity matched metadata. Temporary consumer, credentials and cache
were removed.

Errexit now supports set -e/+e and set -o/+o errexit, with option-only calls
preserving positional arguments. The option is part of each shell environment;
subshells and pipeline stages inherit it, substitutions clear it, and child scope
cleanup restores the parent value. Conditional suppression is derived from the
serialized AST stack rather than duplicated flags. Conditions, negation and
non-final and/or commands suppress failures throughout invoked functions/eval.
Groups/loops/branches do not retrigger ignored failures; calls, source/eval,
subshells and pipelines evaluate their returned status. Signal handlers reset
interrupted conditional suppression while retaining their own conditions.

Command completion records a pending errexit unwind before after-command returns.
EXIT runs once with active locals/descriptors and can override status, including
zero. Host errors, cancellation and quota exhaustion remain failures without shell
handlers. Format 20 validates options in saved environments and the new unwind
origin. Twelve new tests cover reference matrices, every-boundary restoration,
option forms, nested transfers, pipelines, substitutions, sources, redirection
failures, live pauses, signal timing, malformed snapshots and budgets. Failing
regressions fixed signal handlers inheriting outer condition suppression and
validation rejecting an EXIT handler's successful status override. All 269 tests,
lint/typechecks and build pass. Delivered as 3ade523ddb, verified on remote main.
Owning CI/publication 51558851662 and root CI 51558851638 passed. Published 0.0.30
passed a fresh installation and 92 checkpoint restores through four expected
command failures, one emission and two observations. It exercised condition
suppression, substitution reset, non-final pipeline-stage failure, active locals
and retained output in EXIT, successful status override, and a signal deferred
through the pending exit. The sourced file changed after reading without replay;
input remained exactly 246 bytes and 20 commands retained the ceiling of 40.
A separate command-limit failure did not run EXIT. All file bindings released;
tarball integrity matched metadata. Temporary consumer, credentials and cache
were removed.

Pipefail now lives in saved shell environments and is selected once per pipeline
before its first stage-enter boundary. Pipeline frames retain the rightmost
nonzero result separately from the incoming status supplied to every stage.
Signals can change the parent's option for later pipelines without changing an
active pipeline's selected rule. Child EXIT and redirection statuses participate;
negation applies once, then existing conditional/errexit handling sees the result.
Substitutions inherit pipefail while still clearing errexit. Set accepts -o/+o
pipefail and combined option forms such as -eo pipefail. Format 21 validates the
selected option, saved environment and accumulated pipeline result.

Seven tests first covered missing support and now verify every-boundary restores,
rightmost ordering, incoming status, child/nested scope isolation, signals before
and between stages, condition/negation/errexit handling, EXIT and redirect failures,
malformed snapshots and quotas. A live pause retains binary bytes and an already
failed producer, then resumes the remaining stages exactly once. All 276 tests pass.
Lint/typechecks and build pass. Delivered as cfeb6ed4f7, verified on remote main.
Owning CI/publication 51560201023 and root CI 51560201164 passed. Published 0.0.31
passed a fresh installation and 94 checkpoint restores through ten host effects,
binary pipeline bytes, signal-driven option changes, rightmost failure selection,
subsequent pipelines using the new setting, and pipefail/errexit EXIT cleanup.
A sourced file changed after reading without replay. Accounting retained exactly
207 input bytes, 27 output bytes, 20 commands and a six-byte pipeline ceiling.
All file bindings and pipe buffers released. Tarball integrity matched metadata;
temporary consumer, credentials and cache were removed.

Nounset supports set -u/+u, set -o/+o nounset and combined -euo pipefail. It is
saved in each shell environment and inherited by all children. An explicit
unbound frame emits before-unbound-variable before diagnosing and installing an
exit unwind. Signals may change variables/options without changing the selected
error. The pending name is validated against its parent's current AST word part.
Checkpoint format 22 adds the option and frame; earlier formats reject.

Ten tests cover missing/empty scalars and arguments, lazy parameter operators,
local shadowing, prefix lookup, conditions, child scope isolation, dynamic source,
signals, live pauses, quotas, malformed snapshots, retained files and exact-once
effects. Native Bash reference investigations use stdin scripts: their error
status is 1; Bash -c's invocation-specific top-level 127 is not copied here.
All 286 tests, lint/typechecks and build passed. Delivered as 2cfbfabb80, verified
on remote main. Owning CI/publication 51562149569 and root CI 51562149592 passed.
Published 0.0.32 passed a fresh installation and 107 checkpoint restores through
five host effects, two selected errors, signal mutation, source mutation after
reading, binary pipes, EXIT cleanup and retained redirects. Input was exactly
273 bytes, output 80 bytes, and 20 commands retained the ceiling of 40. The
three-byte pipeline ceiling and two-byte failure check survived restore. All file
bindings released; tarball integrity matched metadata and temporary data was removed.

Reference investigation also found that expansion errors inside EXIT preserve
the status that entered the handler. Nounset handles this, and a separate failing
regression corrected existing parameter-error and invalid-assignment behavior.
Delivered as 7ab8e59948, verified on remote main. Owning CI/publication 51562448754
and root CI 51562448885 passed. Published 0.0.33 passed the same installed recovery
scenario plus zero/nonzero EXIT statuses for both parameter-error kinds, restoring
every boundary. Temporary consumer, credentials, cache and tarball were removed.

Parameter length expansion uses existing word frames:
Unicode code-point lengths for scalar/positional values, argument counts for @/*,
and digit counts for #/?. It preserves IFS/scalar distinctions, lazy branches,
prefix lookup and values already expanded before substitution boundaries. Missing
length operands use existing nounset frames. Five tests first failed on unsupported
syntax and now pass; all 291 package tests, lint/typechecks and build pass.
Snapshot format advances to 23: parsing now correctly distinguishes the length
form ${#?} from the parameter operator ${#?word}. The option-flags length ${#-}
is explicitly unsupported; ${#+} and ${#=} reject as invalid rather than being
misread as operators on # with empty words. Further recorded Bash comparisons
and failing regressions established those distinctions.

Delivered as 220cedb11f, verified on remote main. Owning CI/publication
51563577622 and root CI 51563577609 passed. Published 0.0.34 passed a fresh install:
the 107-boundary recovery scenario above, four EXIT-error status combinations,
and a 46-boundary length scenario with a signal changing a scalar midway through
a word. The completed length remained fixed, the subsequent length used the new
value, positional counts were preserved, and a missing length operand stopped
the EXIT handler without changing its entering status. The added scenario had
exactly two host effects and 43 output bytes. Tarball SHA-512 matched metadata;
temporary consumer, credentials, cache and test logs were removed.

Prefix/suffix removal (${name#pattern}, ##, %, %%) now uses durable parameter
frames. Recorded native Bash stdin cases establish:

- Shortest/longest removal uses shell patterns; outer expression quotes protect
  the result but do not quote the pattern. Explicit inner quotes/backslash do.
- Empty/unset scalars skip pattern expansion entirely. Nounset diagnoses a missing
  operand before any pattern effects. Zero positional arguments also skip effects;
  a vector containing one or more empty arguments expands the pattern once.
- Quoted @ preserves argument fields; quoted * removes from each argument then
  joins with the first IFS character. Unquoted results use ordinary IFS splitting.
- Unicode ? removes one code point. Empty patterns preserve the original value.
- ${##} is the length of #, while ${##word} is prefix removal from #; ${#%word}
  is suffix removal from #. Parser disambiguation needs regression coverage.

Parameter frames retain selected operands, pattern progress and results across
nested substitutions/signals. before-parameter-match precedes matching;
parameter-leave retains results before incorporation. Pattern expansion uses its
own scalar pattern mode, then applies results to the parent's normal expansion
mode. A vector value part preserves @/* joining without synthetic variables.
Bounded matching charges every candidate and buffer allocation; case and removal
share one cumulative counter. Format 24 validates operands/phases and explicit
parameter-owned unbound errors. A failing malformed-snapshot test caught a missing
error continuation; restore now rejects it. Syntax regressions distinguish ${##}
from ${##word} and reject ${#%} while accepting explicitly empty suffix patterns.

All 298 tests, lint/typechecks and build pass. Delivered as 9fc42d0648, verified
on remote main. Owning CI/publication 51565918619 and root CI 51565918838 passed.
Published 0.0.35 passed a fresh installation and 121 boundary restores, six host
effects, source mutation after reading, scalar and positional changes after
selection, three signals, skipped pattern effects, nounset cleanup, binary pipes
and retained output files. Counters remained exactly 322 input bytes, 60 output
bytes, 59 pattern units and 23 commands. Original pattern/command/output ceilings
survived larger restore requests; a separate one-unit pattern ceiling failed as
expected. All file bindings released; tarball integrity matched metadata and
temporary consumer, credentials, cache and test logs were removed.

Arithmetic expansion $((...)) is implemented locally with explicit AST evaluation
frames, saved decimal int64 values, recursive variable source text and pending
assignments/errors. Eleven focused tests and all 309 package tests pass, along
with lint/typechecks and build.
Existing
safe-bash/src/shell/arithmetic.ts provides useful parser/operator references but
depends on aggregate types/diagnostics and stores evaluation in a generator;
the durable package does not import the aggregate.

Recorded native Bash stdin cases establish int64 wrapping, right-associative
power (2**3**2 = 512), unary precedence (-2**2 = 4), shift masking (1<<64 = 1),
octal/hex/base#digits, recursive expression values in variables, lazy &&/||/?:
name lookup and nounset errors. Shell substitutions expand before arithmetic
short-circuiting, so 0 && $(command) still executes the command. Both division
by zero and a later syntax error preserve earlier assignments: a=1, 2+ leaves
a=1 for EXIT to observe. Empty expressions yield zero; double quotes are removed.
Self-referential variable expressions require bounded recursion diagnostics.

Format 25 validates arithmetic source ownership, AST paths, phases, canonical
integer strings, pending writes/errors and cumulative work. A failing malformed
snapshot regression caught an unbound-variable error paired with an impossible
variable phase; restore now rejects it. Error-scope tests retain EXIT entering
statuses, conditional expansion failures, child status isolation and pipefail.
Host quota failures remain execution failures without EXIT. Two existing syntax
rejection tests now exercise still-unsupported commands and an unclosed expression.
Lexing handles nested substitutions, parameters, arithmetic and grouped parentheses.
Arithmetic work defaults to 1,000,000 and depth to 128; ceilings survive restore.
Arrays remain explicitly unsupported. Detailed reference observations are in the
tool-store arithmeticInvestigation. Arithmetic commands and arithmetic for loops
were subsequently delivered using this evaluator, as recorded above.

Delivered as 3542b012e9, verified on remote main. Owning CI/publication
51569604374 and root CI 51569604458 passed. Published 0.0.36 passed a fresh
installation and 112 boundary restores, six host effects, source mutation after
reading, two selected writes across a signal, nounset cleanup, binary pipes and
retained output files. Counters were 264 input bytes, 48 output bytes, 175
arithmetic units and 20 commands; all file bindings released. Original arithmetic,
command, pipeline and output ceilings survived larger restore requests. A separate
live pause saved an unapplied increment, a tightened quota rejected continuation,
and restoring the original checkpoint applied the increment once. EXIT arithmetic
errors preserved both zero and nonzero entering statuses. Tarball integrity matched
metadata; temporary consumer, credentials and cache were removed.

Keep the 96-hour goal active. Current implementation is an initial slice, not a
complete alternative shell. Do not treat the initial passing suite as completion.

Argument expansion now precedes prefix assignments, which then expand left to
right before redirects. Simple AST frames retain separate argument/assignment
phases and cursors; format 30 rejects the old source-order continuation. Four
regressions cover late RHS mutations, substitution ordering, disappearing command
words, signals, live pause and invalid cursors. All 355 tests, lint/typechecks and
build passed. Delivered as `807409d144f3516078f03206c656f46c10886dfa`, verified on
remote main. Owning CI/publication `51584819925` and root CI `51584820085` succeeded.
Published `0.0.45` passed fresh installation and 148 restored boundaries, retaining
source after mutation, output/descriptor ownership, live arithmetic pause and
argument-prefix-redirect ordering. SHA-512 matched registry metadata; temporary
consumer and credentials were removed.

Scalar append now uses the existing AST word frames and raw assignment lhs.
Ordinary assignments and declaration operands remain scalar; ordinary arguments
such as `record x+=*.txt` still glob. Appends read the current value after RHS
expansion. An initially unset command-prefix target instead keeps an empty base,
even when its RHS creates the variable; a word-frame marker retains that decision.
Fresh locals start empty, existing locals retain their values, and temporary
prefix bindings participate in local declarations and their exported status.
Export append preserves Bash's different rules for same-name prefixes and `-n`.
Format 31 validates the marker and assignment names and rejects format 30.

Eight new tests cover scalar/prototype-like names, nounset, declaration quoting,
dynamic eval and child scopes, errors/EXIT, signals before incorporation and
dispatch, live pause, tightened command budgets and malformed snapshots. All
363 tests, lint/typechecks and build pass on Node 26.15.0. A separate native Bash
comparison (not part of tests/CI) matched 270 combinations of initial values,
RHS effects and declaration/prefix contexts through 5,950 fresh boundary restores.
Delivered as `b1abaf037276ce10482247440b6c015ba9a1a84b`, verified on remote main.
Owning CI/publication `51586031903` and root CI `51586032040` succeeded. Published
`0.0.46` passed a fresh installation and 249 boundary restores across the retained
source/token scenario, expansion ordering and append scenarios. It also passed
live arithmetic and unset-prefix append recovery, retaining command ceilings and
completed captures. The append scenario had exactly 11 host effects, 25 commands,
237 input bytes and 84 output bytes, with two signals and all file bindings freed.
Tarball integrity was
`sha512-frBz0xOuVGzHMgKOGBi75O9erKwtBf6sRfji7GA+94HW5uxne9zsDcQphOeMF1TYXAqlCjsQ2mThUkyzF6H0MQ==`.
Temporary consumers, credentials and caches were removed. An additional signal
sweep matched uninterrupted execution in 222 runs and 6,792 boundary restores.
Verifier/audit tool-store entries are `verifyAppend`, `appendInstalledCheck`,
`scalarAppendAudit` and `appendSignalAudit`.

Scalar substring expansion `${name:offset[:length]}` now selects the operand before
index evaluation. The parser represents its implicit arithmetic indices beneath
the existing parameter AST, including ternaries, nested substitutions and continued
delimiters. Existing arithmetic frames evaluate each reachable index. The parameter
frame retains the scalar and start position, then emits `before-parameter-slice`
and `parameter-leave`. Unicode scanning/copying shares the arithmetic work budget.
Negative offsets/end positions and large int64 bounds match recorded Bash behavior.
Unset scalars skip both indices; invalid offsets skip length effects. Nounset and
negative-length errors use existing EXIT/unwind behavior. Individual positional
arguments work; positional-vector slices remain explicitly unsupported.

Format 32 validates the new index/slice phases and bounds, and rejects format 31.
Eight focused tests cover every-boundary recovery, live pause, selected operands
and writes across signals, prefix/local/eval/child scopes, quoting/globbing, lazy
effects, syntax depth, malformed snapshots, tightened budgets and error cleanup.
All 371 tests, lint/typechecks and build pass. A separate native Bash comparison
matched 528 cases across 10,393 fresh restores (`substringBoundsAudit` in tool
store). The previous syntax-rejection fixtures now use still-unsupported forms;
`${x:#word}`/`${x:%word}` are valid lazy substring expressions whose arithmetic
errors occur only when the variable is set.

Delivered as `f367ec78418b8be997df3d6d6c211a33a5eadef6`, verified on remote main.
Owning CI/publication `51588303413` and root CI `51588303387` succeeded. Published
`0.0.47` passed fresh installation and 388 boundary restores, plus live arithmetic,
append and substring pauses. The substring scenario retained mutated source,
selected text, pending writes, skipped effects, nounset and EXIT cleanup through
139 boundaries: exactly seven host effects, 21 commands, 290 input bytes,
60 output bytes and 148 arithmetic work units. All file bindings were released;
larger restore requests preserved ceilings and a tightened slice quota failed.
Tarball integrity matched
`sha512-MQWGHyioXFHbUuzDCngt9Bh2ewPsryuUjW9r5QmoeG3xkFtbkKpY081/7LI5VOoT6OyYAgQL580rm9oQ62QUwA==`.
Temporary consumer, credentials and cache were removed. Additional sweeps passed
260 signal-timing runs / 9,145 restores and 68 line-continuation variants / 2,622
restores. Tool-store entries: `verifySubstring`, `substringInstalledCheck`,
`substringBoundsAudit`, `substringSignalAudit`, `substringContinuationAudit`.

The 96-hour window remains active; keep this package disconnected from consumers.

ANSI-C quoting now decodes standard/control/octal/hex/Unicode escapes into the
existing quoted-text AST. Unknown escapes and backslash-newline behavior match
recorded Bash cases; NUL truncates ordinary literals. Each literal must be valid
UTF-8, consistent with existing shell strings. Undecodable bytes and non-Unicode
escapes fail explicitly, without replacement characters. Quoted here-document
delimiters use the same decoder; bodies and their parameter fallbacks stay literal.

Native investigation found that double-quoted parameter defaults parse decoded
ANSI-C text again, including variable/command substitutions and quote removal.
The parser now tracks that lexical context, retains original character offsets
while inserting decoded text, and preserves lazy expansion of the resulting AST.
Pattern words retain their separate quoting behavior. Decoded NUL in a quoted
parameter word is malformed in Bash and rejects during preflight here. Format 33
rejects earlier snapshots because the source grammar has changed.

Nine tests cover escapes/Unicode/BOMs, concatenation, source offsets including
encoded command names, quote provenance, here-documents, invalid input, retained
source mutation, signals, decoded EXIT handlers, live pause and original budgets.
An initially failing test fixed an unknown escape splitting an astral character.
The native comparison matched 280 executable cases through 1,696 fresh restores;
two malformed quoted-NUL cases rejected explicitly. Tool-store `ansiQuoteAudit`
retains that comparison. All 380 tests, lint/typechecks and build pass on Node 26.
Delivered as `accb0afc59c9f1aefdee59a8fd79f377be211b06`, verified on remote main.
Owning CI/publication `51591052596` and root CI `51591052416` succeeded. Published
`0.0.48` passed fresh installation and 469 restored boundaries, plus live
arithmetic, append, substring and ANSI-word pauses. The ANSI scenario preserved
source mutation, original offsets, here-documents, signal delivery and EXIT
cleanup across 81 boundaries, 11 host effects, 16 commands, 294 input bytes and
95 output bytes; all file bindings were released. Integrity matched
`sha512-0miiTxCaH3rvx0mNH7CyEPw1EeeSnzADfka/0AhoeSVS2l9ik5wfsgx3Of0bLND3F5smkNA7WeORwKOkp+5lAA==`.
A signal sweep passed 156 runs / 3,732 restores. Temporary installation data was
removed. Tool-store entries: `verifyAnsi`, `ansiSignalAudit`.

A continuation-position audit subsequently reproduced two ANSI parsing defects:
a decoded backslash-newline after a dollar sign incorrectly joined variable and
command-substitution tokens. Recorded Bash behavior instead leaves those dollar
signs literal. Decoded continuations within variable names also end the name;
inside braced names they cause a syntax error. Nested command and arithmetic
bodies still apply normal lexical continuation rules.

The parser now retains decoded continuation origins for each word and its nested
parameter words. Nested command/arithmetic parsers start with fresh provenance.
A broader comparison found that splitting the closing arithmetic parentheses in
decoded text selects subshell command substitution instead. The parser restores
its source offsets and script table before trying that interpretation; completed
host commands are never replayed. A regression includes a nested substitution in
that fallback to verify script ownership and exactly one execution per call.
Format 34 rejects old checkpoints because source parsing has changed.

All 381 tests, lint/typechecks and build pass. Separate native comparisons passed
68 source-continuation variants / 1,151 restores and 202 decoded-continuation
cases / 3,422 restores; 36 malformed cases rejected explicitly. The existing
280-case ANSI audit also passed. Tool-store entries: `ansiContinuationAudit`,
`ansiDecodedContinuationAudit`. Delivered as `647425fc9228d87ae2509ecf797d420d8f117e40`, verified on remote main.
Owning CI/publication `51592494339` and root CI `51592494428` succeeded. Published
`0.0.49` passed fresh installation and 506 restored boundaries, plus the four live
pause scenarios. The new decoded-continuation scenario preserved literal dollars,
selected substitutions, a signal and original offsets through 37 boundaries with
exactly two host effects. Integrity matched
`sha512-QSV+vtlVBxWfZ9UgF/KoQVB29tiLOcJqeq7j6HMAZwAroFtVelRiz0g/PCJxj8Kj1CHaiZhTzxsD6BdMnbRp6w==`.
Temporary consumers, credentials and caches were removed. The verifier is retained
in tool store as `verifyAnsiContinuation`. Keep the 96-hour window active.


Function-definition redirections and subshell bodies are being implemented with
existing AST group/subshell/redirect frames. Plain brace bodies keep their prior
layout; redirected brace bodies and subshell bodies retain a one-command script
as their callable body. Registration never expands targets or opens files. Calls
install arguments/prefix assignments before entering that body, so targets and
here-documents see the invocation's values. Active calls keep their original body
through redefinition. The body scope consumes its ordinary command slot.

A failing subshell-function regression exposed an existing omission: inherited
return from a child shell skipped its EXIT handler. Native probes confirmed that
subshells, command substitutions and pipeline stages run that handler on return.
Unwind now starts EXIT for return targeting a child scope; validation permits only
that combination and still rejects a forged return targeting a caller. Ordinary
break/continue behavior is unchanged. Checkpoint format 35 rejects prior formats.

Ten focused tests pass for lazy targets/documents, active redefinition, return
and exit cleanup, live pause, cumulative command ceilings, forged snapshots,
retained source mutation, selected targets across signals, recursion and child
returns. A separate native Bash audit matched 288 combinations through 10,161
fresh restores (`functionBodyAudit` in tool store). Function-keyword definitions
also accept subshell bodies with or without empty header parentheses; malformed
parameter lists remain preflight errors. A signal sweep matched 232 runs across
7,319 restores (`functionBodySignalAudit`). All 391 package tests, lint/typechecks
and build pass. Delivered as `dc9cb61aee01b74556fc3080dbbd37cdc271f938`, verified
on remote main. Owning CI/publication `51593972357` and root CI `51593972423`
succeeded. Published `0.0.50` passed fresh installation and 638 restored boundaries,
plus five live-pause scenarios. The function scenario retained mutated source,
selected targets across a signal, local/argument scopes, EXIT status and all file
bindings through 132 boundaries: eight host effects, 28 commands, 239 input bytes
and 55 output bytes. Integrity matched
`sha512-VtE4YtodN5GXrgdPFGZPZSIqJ23hcGstpi4ZGFyd5LWosikxpbcovKdkrboVZfNlo/eJhRCav6KugQPPKRMK/w==`.
Temporary consumer, credentials and caches were removed. An additional native
continuation sweep passed 122 variants / 5,124 restores. Tool-store entries are
`verifyFunctionBody`, `functionBodyInstalledExtension` and
`functionBodyContinuationAudit`. The 96-hour window remains active.


Here-strings (`<<<word`) now reuse scalar word frames and bounded document
buffers. The parser appends exactly one quoted newline part to the prepared word;
there is no replay or special live resource. `before-here-string` precedes word
expansion, and the existing `before-redirection` event exposes the completed input.
Descriptor aliases, child scopes, functions and pipelines share the normal saved
input cursors. Here-strings and here-documents share maxHereDocumentBytes; appended
newlines count toward that ceiling. Format 36 validates scalar redirect expansion
and rejects earlier checkpoints.

Six focused tests cover empty/unset/positional/ANSI words, no splitting/globbing,
continued operators, per-call inputs, skipped effects, selected text across signals,
shared cursors, cumulative input and retained-byte limits, live pause, malformed
snapshots, retained source mutation and nounset/EXIT cleanup. Existing unsupported
syntax fixtures now exercise malformed four-angle redirects or still-unsupported
read/write redirections. A separate native comparison matched 378 cases through
9,246 restores (`hereStringAudit` in tool store). All 397 package tests pass;
lint/typechecks and build also pass. Delivered as
`e8b9b031affaebad5693627f0bbe7b2fb6a25245`, verified on remote main. Owning
CI/publication `51595041070` and root CI `51595041170` succeeded. Published
`0.0.51` passed fresh installation and 705 restored boundaries, plus six live-pause
scenarios. The here-string scenario retained mutated source, nested captures,
pipeline input, nounset/EXIT status and released all buffers through 67 boundaries:
11 commands, 143 input bytes and 47 output bytes. Its live test rejected a
three-byte buffer ceiling for four-byte input, then restored the original ceiling
and consumed the saved capture once. Integrity matched
`sha512-gRLF70eEjXtqXCXpxAvp95ZFHOmgQYanlkVF3+EHhbafJrISuzBhlbPFFBNYhaFr1F1NQfCB8kXoa1TAj8SAvQ==`.
A signal sweep passed 172 runs / 4,090 restores; a continuation sweep matched
97 variants / 3,395 restores. Temporary consumers, credentials, caches and test
logs were removed. Tool-store entries: `verifyHereString`,
`hereStringInstalledExtension`, `hereStringSignalAudit`,
`hereStringContinuationAudit`.

Backtick command substitution now compiles normalized bodies into the existing
substitution AST and uses the existing capture/scope frames. The parser removes
backslashes before dollars, backticks and backslashes, removes continued newlines,
and removes escaped double quotes only in direct double-quoted word contexts.
Recorded Bash probes showed that quoted parameter defaults retain those quote
escapes; explicit pattern/error-word quotes follow their own context. Empty and
comment-only bodies are valid substitutions. Inner here-document queues stay
independent; original source offsets survive every normalization and nested parse.
Format 37 rejects prior source grammars; no new runtime frame kind was added.

Six tests were written failing before implementation. They cover quote contexts,
nested substitutions, original offsets, lazy branches, documents/delimiters,
retained source mutation, signal delivery, child return/EXIT, live pause, budgets,
malformed snapshot ownership and syntax/depth failures before effects. All 403
package tests, lint/typechecks and build pass. A native comparison matched 207
executable cases / 3,124 restores and rejected one malformed case. Signal timing
matched 216 runs / 6,084 restores. A continuation sweep matched 73 variants /
2,117 restores with two malformed variants rejected. Tool-store entries:
`backtickInvestigation`, `backtickContextInvestigation`, `backtickAudit`,
`backtickSignalAudit`, `backtickContinuationAudit`.

The Node 26 tool directory was removed externally during this slice. Its exact
lockfile was reinstalled before running the successful checks; .nvmrc remains
26.15.0. The package and consumers remain independently installed and disconnected.
Delivered as `425864f3c42d1e23f6ae00320d8ea5b47f66f20e`, verified on remote main.
Owning CI/publication `51597000915` and root CI `51597001046` succeeded. Published
`0.0.52` passed fresh installation and 793 restored boundaries, plus seven live
pauses. The backtick scenario retained source mutation, child EXIT status, a signal,
nested captures and five original offsets through 88 boundaries: ten host effects,
20 commands, 184 input bytes and 70 output bytes. All file bindings were released.
Integrity matched
`sha512-BEncJQs471NLliBdTedLRYhldqhQ3qhR+iw38mZXFRzfUNjgHnEs4juUhgLqSpKHZaacrxLB2bdwAny4nAWq1g==`.
Temporary consumer, credentials, caches and test logs were removed. Tool-store
entries: `verifyBacktick`, `backtickInstalledExtension`.

Stderr pipelines (`|&`) now append the implicit `2>&1` redirect to the preceding
stage's AST. It applies after explicit stage redirections and before dispatch,
using ordinary before/after-redirection boundaries and all existing descriptor,
quota and cleanup logic. A called function's own body redirections can override
that inherited merge. Failed merges skip the command and contribute status 1 to
pipefail. No new runtime frame or concurrent scheduler was added. Format 38 rejects
prior grammar snapshots.

Five tests failed on unsupported syntax before implementation; six now pass for
binary order, explicit/implicit ordering, function bodies, compound/nested pipes,
negation and pipefail, failed duplication, live pause, original quotas, saved source
and EXIT/resource cleanup. Existing unsupported fixtures now use malformed pipe
chains and unsupported clobber-override redirection. All 409 tests, lint/typechecks
and build pass. A native audit matched 88 combinations of pipefail, errexit,
negation and redirection through 3,533 restores (`stderrPipelineAudit`). Package
dependencies disappeared externally; the exact package lock was independently
reinstalled before running the failing and passing checks. Signal timing matched
154 runs / 3,256 restores, and 71 continuation variants matched through 2,130
restores (`stderrPipelineSignalAudit`, `stderrPipelineContinuationAudit`). Delivered
as `ed08571088b175a718d15153f44dd0cb1409b0a9`, verified on remote main. Owning
CI/publication `51598405882` and root CI `51598405616` succeeded. Published
`0.0.53` passed fresh installation and 839 restored boundaries, plus eight live
pauses. The stderr-pipeline scenario retained source mutation, original offsets,
errexit/EXIT status and all file bindings through 46 boundaries: seven commands,
85 input bytes and 19 output bytes. The live merge pause preceded producer effects;
restoring preserved command/output/pipeline ceilings, and a closed-stdout merge
failed without invoking the producer. Integrity matched
`sha512-K7PBuxwPQo36sJqYi53qLP2BtSvx0lqHsGjvt9mO5qZiq8NHxh9BBqBc7AbQbhzWFCLdzEvCT732p5Ry73Z91w==`.
Temporary consumers, credentials, caches and test logs were removed. Tool-store
entries: `verifyStderrPipeline`, `stderrPipelineInstalledExtension`. Root workspaces
still exclude this package; its only runtime dependency is published Contracts
0.0.32, and no existing consumer references the new package.

Combined output redirections now normalize `&>` and `&>>` into an ordinary file
open followed by `2>&1`; `>|` uses ordinary truncation. Existing redirect frames
provide boundaries before both effects, retain shared offsets, and survive a live
pause followed by rename and path replacement. Five focused tests failed before
implementation; six pass for binary ordering, lazy function targets, retained
source, malformed syntax, limits and cleanup. Delivered as `5fc7dc1126d` on remote
main, followed by the cleanup fix `0f01864c3155bcea4ca9038fa3f8e043f36dd263`.

The native audit exposed a separate errexit/EXIT mismatch. A failing command's
redirections and function locals were still active inside EXIT. Unwind now saves
the handler's descriptor and positional environment, restores locals, and retains
file descriptions until the handler completes. Simple-command failures restore
enclosing simple-command redirects; arithmetic/pipeline failures preserve their
compound context. Subshell completion restores its own redirects. Explicit exit
keeps its existing behavior. Cleanup progress, descriptor ownership and quotas are
serialized and validated. A new failing regression and a malformed early-handler
checkpoint test preceded their fixes. Current format is 40; all 417 tests,
lint/typechecks and build pass. Native comparison matched 202 executable cases
through 7,497 restores and rejected six malformed compounds; 89 continuation
variants matched through 3,827 restores. Signal equivalence matched 208 runs /
5,623 restores. Tool-store audits: `combinedRedirectionAudit`,
`combinedRedirectionContinuationAudit`, `errexitCleanupNativeAudit`,
`errexitCleanupSignalAudit`. Owning CI/publication `51602073494` and root CI
`51602073846` passed. Published `0.0.54` passed a fresh installation and 945 boundary
restores plus nine live pauses. The new combined-redirection scenario exercised
106 boundaries, eight host effects, retained source and binary file ordering; the
live EXIT pause retained compound output and original quotas after restoring
caller locals. Downloaded integrity matched
`sha512-/aBR8Z7Iuw6xICzaJkSpWvYmLLTilEacclDRp+4OmQQnff+CQmCfb98fwyvrAgo/G4a6DaxS7GYU3SmXH8xfkA==`.
Tool-store verifier: `verifyCombinedCleanup`; extension:
`combinedCleanupInstalledExtension`. Temporary consumer and credentials cleaned.

Latest user steering explicitly requires the full package without shortcuts,
including streaming pipelines. Sequential bounded stages are not an acceptable
final implementation. Next work must implement scheduled AST stage frames and
bounded streaming pipes, including `yes | head -1`, backpressure, early consumer
exit, pipefail, nested stages, cancellation, and pause/restore while reads or writes
are blocked. Resolve in-flight command continuation explicitly: opaque JavaScript
promise stacks cannot be called durable snapshots. Do not claim full behavior or
completion from the current subset. Keep existing consumers disconnected.

Streaming work has started in uncommitted `src/pipe.ts` and `src/pipe.test.ts`.
Four tests first failed on the missing module, then passed for bounded unread
bytes across a longer stream, atomic small writes and partial large writes,
backpressure, independent endpoint ownership, EOF, broken pipe, and hostile pipe
state validation. This state machine is not yet connected to the interpreter.
Do not ship it as completed pipeline support. Command continuations and stage
scheduling still need implementation and end-to-end qualification.

There is now an intentionally failing acceptance test in
`src/streaming-pipeline.test.ts`: bounded `yes | head -1` must stop its producer
with EPIPE, return 0 normally / 141 with pipefail, and keep only one output line.
It currently fails with the sequential engine's pipeline-byte-limit error.
Do not remove, skip, or weaken this test to deliver the scheduler.

Uncommitted stage preparation in `machine.ts` separates `TaskState` (environment,
frames, status and signals) from shared snapshot accounting, descriptions, source
table and output. `#task` currently points at the root snapshot; there is no stage
scheduler yet. Existing behavior tests continued to pass after this mechanical
AST-based edit. The snapshot format remains 40 until the actual scheduler schema
lands.

Uncommitted `invocation.ts` and `invocation.test.ts` implement the live host-command
IO boundary. A command queues read/write requests with copied bytes and explicit
write offsets. The scheduler must settle them; completion waits for accepted IO.
Receipts track issued/completed requests and reject stale partial writes. EPIPE
is delivered to the handler; cancellation and byte admission remain fatal even
when caught. Five tests failed before the module existed and now pass. This is a
live capability, not a serialization of a JavaScript promise stack. It is not yet
connected to the engine and must not be called full command recovery.

Next integration should keep all stage AST state and pipe data in the shared
snapshot, fork isolated shell environments, and schedule runnable stages fairly.
Pending opaque host calls need explicit identity and ownership transfer (like
retained files) plus genuine fresh-process continuation/reconciliation support.
Never implement restoration by silently rerunning an in-flight host command.
SafeJS's `CHECKPOINT_REPLAY.md` confirms this same external-host-call boundary.
Preserve early EOF after redirections, duplicated endpoint lifetimes, nested
pipeline scopes, shared file offsets, global quotas, and signal/EXIT cleanup;
`yes | head` alone is not the full qualification gate.

The requested 96-hour window still ends at 2026-12-28 04:51:24 UTC; do not mark the
goal complete.


Streaming scheduler integration now passes 437 package tests, package lint,
both TypeScript checks and build (2026-12-24 14:57 UTC). Format 41 records
scheduled AST tasks, shared bounded pipes, endpoint ownership, stage results,
queued shell writes and live host-command IO receipts. Host stage commands
suspend on explicit read/write requests; partial writes keep offsets and
cumulative accounting. Round-robin scheduling supports bounded `yes | head -1`,
normal/uncaught EPIPE (status 141), nested pipelines, pipefail, shell diagnostics
under backpressure, task cancellation, and endpoint close boundaries. A simple
external stage closes endpoints replaced by redirection before invocation;
the failing `wait >/file | drain` EOF deadlock now passes. Deferred shell output
retains its own dynamic source through restore and interleaving.

Each pipe has the maxPipelineBytes ceiling (1 MiB default), and maxTasks bounds
active stages (128 default). Pending IO has shared byte and operation ceilings
(16 MiB / 4096). These are a changed streaming interpretation of the previous
sequential aggregate buffer ceiling, documented explicitly. Zero pipe capacity
and insufficient stage capacity reject before commands launch. Existing pipeline
tests now transfer invocation capabilities and assert concurrent ordering and
bounded unread buffers instead of requiring sequential overflow.

Live invocation restoration validates receipts/registry/filesystem identity before
transferring ownership. Missing or stale handles fail closed, and a transferred
execution cannot continue. Aborting an old paused run cannot cancel calls owned
by the restored execution. Snapshot tests cover forged task limits, queued byte
and operation totals, malformed writes and fake completion boundaries. All
existing consumers remain disconnected.

This is an intermediate scheduler delivery, NOT completion of the full task.
Active opaque host commands still require the retained invocations map in the
same process. The README explicitly says fresh-process command continuation is
not implemented and host work outside queued IO can continue during a pause.
Next work must implement genuine command continuation/reconciliation, qualify
pipe ownership across more compound/redirect/trap lifetimes, and continue full
syntax and behavior coverage. In particular, early endpoint release is currently
proved only for a single external stage; investigate compound tail execution.
The requested 96-hour window still ends 2026-12-28 04:51:24 UTC.


Scheduler commit `8630c7b72b2fd8043c08f14764b1d804b275af19` was verified on remote
main. Owning CI/publication `51609724194` succeeded. Root CI `51609724337` is
still being monitored. A follow-up failing test found numeric invocation IDs
colliding when two executions share a host binding map. IDs now use UUIDs;
format 42 rejects the prior numeric-ID schema. Both executions restore/run
without overwriting or canceling each other's commands. All 438 tests, lint,
typechecks and build pass with the repository's Node 26.15.0. Installed-artifact
verification and publication monitoring remain pending for this follow-up.


Invocation isolation fix `194f8720ef041703c93048d85d89d94eeecf514e` was verified
on remote main; owning CI/publication `51610117292` passed. Published `0.0.56`
was freshly installed from its exact GitHub tarball and passed all 12 streaming
public-API scenarios. Registry/download integrity matched
`sha512-ga51VaYBPOCu41rnq28Wy+wQOEAkWv/qPJpWbObxOIdrTmxvx4IfLG3blNusTmkeu4wzj/2dBML2lBYjVZNrWQ==`.
Tool-store verifier: `verifyStreamingScheduler`. Consumer, cache and temporary
credentials were removed automatically.

A new signal regression showed child scopes inheriting the parent's active-handler
suppression. Signal deferral now looks inside the current installed child scope.
Subshells and substitutions save parent pending-signal queues and install separate
queues, so a signal queued during a parent handler cannot migrate into a later
child. Pipeline scopes remain installed during endpoint-close boundaries, which
fixes both EXIT snapshot validation and default termination targets during cleanup.
Format 43 includes saved child signal queues. Three new failing-first tests cover
parent pending signals, child catches inside EXIT (substitution/subshell/pipeline),
and termination at endpoint close with every-boundary restore. All 441 tests,
lint, typechecks and build pass on Node 26.15.0.

Root CI `51609724337` is still running but its `validate / checks` job failed in
`scripts/smoke-test.ts:72`: `npm pack` of the staged CLI exited 1 with no diagnostic
because `--silent` suppressed output. This is not a package CI pass. The package
is absent from the root workspace graph. The log was inspected; do not attribute
a cause without reproducing it or inspecting better diagnostics. Newer queued
root runs were superseded by concurrent main pushes. Keep tracking root CI and
investigate the smoke packing failure while continuing the core work.

Signal cleanup commit `8fcbbf249fd145ca24ba2292a1de42fd3d0809e8` was verified
on remote main. Owning CI/publication `51611274107` succeeded. Published `0.0.57`
passed 15 public streaming/signal scenarios in a fresh installed consumer;
download integrity was
`sha512-2a29FsT009DO5O3FykJqnRLs7O4oaZ1NX9HFL24Qk1MyK+UOkBBN558vjEi2CgfkgM5ll50Yep4AQJ3CYZjPyA==`.

The root smoke failure was reproduced: staging normalized an npm tarball direct
dependency to an exact version while retaining its matching tarball override,
causing npm EOVERRIDE during pack. A narrow fix updates only overrides matching
the old direct pin. Both changed tests failed first, then all 13 staging tests
passed. Full isolated build, installed npm/Bun smoke and repository lint passed.
Full npm test is still running after correcting two verification-environment
problems: concurrently running test/lint builds raced over generated Rust payload,
and the ignore-scripts install initially lacked node-pty's native addon. The
addon was rebuilt and its import verified. Do not claim the full root gate yet.

Invocation recovery now has failing-first unit/integration coverage and 447
passing durable-core tests, lint/typechecks and build. Format 44 saves launch
state and original command environment/cwd/descriptors. `before-invocation`
exposes the UUID before initial host effects. Restoring an active pipeline
command can supply an explicit `recoveries` entry instead of a live binding.
The continuation receives the saved pending request descriptions and fresh result
promises; partial writes resume from their offsets without charging output twice,
and pending reads deliver their bytes. No original handler is implicitly rerun.
Prepared invocations also accept reconciliation for effects whose outcome was
not checkpointed. Validation runs before continuations, which start only when
their AST frames are scheduled. Deferred recovery can itself be snapshotted;
subsequent live continuation transfers preserve ownership.

The new termination test found live stage calls leaking pending accounting when
signal unwind removed their frames. Both live and deferred calls now release
requests during stage/parent termination, without starting a deferred callback.
Tests cover rejected ambiguous binding/recovery input and malformed saved contexts.
An additional ad hoc check exited the producer Node process after a partial write,
passed JSON through the parent, and restored in a separate Node process with new
filesystem/registry capabilities. It finished the exact output and quotas with
zero calls to the original producer. The verifier is temporarily retained in
`out/durable-recovery-process.mjs` for the installed-artifact check.

This is explicit host continuation/reconciliation, not serialization of arbitrary
JavaScript locals or external work. Hosts still own consistent command-specific
state, fencing obsolete workers and recovering open file capabilities. Root-task
commands still use the atomic execution path. Full syntax coverage and compound
pipeline endpoint lifetimes remain work. The requested window ends at
2026-12-28 04:51:24 UTC and the goal remains active.

Recovery commit `df3e69a37415dcedbc0ab290038868a4b92f4c4f` was verified on
remote main. Owning run `51615731294` succeeded; published `0.0.60` passed five
public recovery tests plus the separate-process partial-write recovery check.
Registry and downloaded integrity matched
`sha512-ml0aIdKvUbMMwJptLtw9G4c49iIUiMutEZ0QoMmPad9tcgACYtPhKQrQiHEUTERthSC7+Ng/d+g9RajfTQ+VFw==`.
Consumer, credentials and cache were removed. Tool-store verifier:
`verifyInvocationRecovery`.

A native Bash probe validated a concrete pipeline mismatch: a redirect on an
entire group/subshell/function-call/loop/branch closes the replaced pipe before
its body, while a temporary inner redirect or function-definition redirect
retains the pipe. Native EXIT also sees whole-stage redirections and direct-stage
function locals/arguments. Six new tests cover this behavior; the regression cases
failed first, then passed with every-boundary JSON restoration. They cover early EOF,
retained aliases/temporary redirections, EXIT routing and locals, nested pipelines
inside EXIT, and termination interrupting an announced close. The termination
case exposed a stale close marker; unwind now cancels it before resource release.

Format 45 moves early-close progress onto the owning whole-stage redirection
frame, replacing the limited single-external-command check. EXIT runs before
that stage's redirect cleanup and direct function-local restoration. All 453
package tests plus lint/typechecks and build passed. Delivery is pending at this
note. Existing consumers remain disconnected. Root packaging checks are still
running; the isolated root run has passed all 3256 native shell tests and is
continuing the remaining declared workspace routes. The 96-hour goal remains
active through 2026-12-28 04:51:24 UTC.

Stage redirection commit `b421f875551e469af4e4ac64bef23282dc979288` was verified
on remote main. Owning CI/publication `51617029787` succeeded; published `0.0.62`
passed all six stage-lifetime public API tests and the separate-process pipeline
recovery check. Downloaded integrity matched
`sha512-M+LqQYHKBfOv/ZLwNwm8ugnpDivjhWcA3vp6W87Ak4NVxAdza2pS0fSbxAQJYKC+ciyGhaY5/dClAfHYUv4Msg==`.
Tool-store verifier: `verifyStageRedirections`.

All registered commands now use the same invocation scheduler, including root
commands and calls inside non-pipeline substitutions/functions. The duplicate
atomic handler path was removed. Two new tests failed first for root launch and
pause behavior, then passed. Existing every-boundary fixtures now explicitly
transfer their invocation capabilities, preserving the original semantic checks.
Format 46 records this changed boundary contract. Stable IDs, queued IO and
explicit continuation/reconciliation now apply to every registered command.

The broader tests exposed real common-path defects: synchronous handler errors
lost their original identity, and command failure during an accepted backend
write discarded its waiter before the write completed. Invocations now protect
an in-flight request until its backend outcome settles; queued requests are
rejected, accepted writes drain before handle release, and original errors remain
observable. Caught signal handlers wait for the host command's completed status;
default termination can still unwind an active invocation. A new failing-first
dynamic-source test found completed calls could report the outer source after
restore; invocation events now select their owning source explicitly.

All 456 package tests, lint, both typechecks and build pass. Ad hoc producer and
recovery Node processes passed both plain-command and partial-pipeline recovery
using JSON only plus explicit new continuations/host capabilities. Delivery is
pending. Existing consumers remain disconnected; this does not claim complete
Bash coverage or completion of the requested multiday work.

The root full test run reached a stale jq diagnostic fixture in the isolated
checkout. Main had already corrected it in `b9bdb00cb1`; that exact committed
fixture was copied into the verification checkout, and npm test is rerunning.
The two staging-fix source files remain uncommitted pending the full gate.
Continue the 96-hour goal through 2026-12-28 04:51:24 UTC.

Unified scheduler commit rebased to `d4e4e7e6c450919b0ee0ce8aab9bb027a379b61c`
and was verified on remote main. Owning CI/publication `51618384644` succeeded.
Published `0.0.63` passed all eight recovery public API tests plus separate-process
plain-command and partial-pipeline recovery. Downloaded integrity matched
`sha512-e9cLgr7LXNVHORzuCPuG0uLIOUJ4phMYQwkeehQcqXCeTCOPjvOWWMEhSjaLlXvOIIW/5KkV+Ypo8drc5Fd06w==`.
Tool-store verifier: `verifyAllInvocations`.

A follow-up adds the stable UUID to the existing Contracts extension field
`context.capabilities.invocationId` for both original handlers and explicit
recovery continuations. This gives the command an external correlation or
idempotency key before its own effects without a new registry wrapper. The
identity test failed first and all 457 tests, lint/typechecks and build passed.
A separate new signal regression is now being investigated: an unhandled TERM
can be blocked behind a caught signal deferred for a pending host command.
That failing test is intentionally excluded from the identity commit.

Identity commit `09a86a0046e7314097d4b757b3d59f40067bd262` was pushed and
verified on remote main. Its owning run `51618818199` is being monitored.

The deferred-signal regression is now fixed: while a host command is pending,
ignored/default signals bypass caught signals waiting for completion. A default
TERM terminates the execution without waiting for unrelated external work or
starting the deferred handler. The failing-first test now passes with all 458
package tests, lint/typechecks and build. The checkpoint format stays 46.
Root packaging validation continues through the declared native test targets.

Identity publication `0.0.64` (commit `09a86a0046e7314097d4b757b3d59f40067bd262`)
passed nine installed recovery/identity tests and both separate-process recovery
checks; owning run `51618818199` succeeded. Downloaded integrity matched
`sha512-1Y8hjKer/Xo1/1etrIEIAp/MAqqmjiGWMJnmG9lUOaiIzxdxGhVnte4F10DlnKOxKeVipgkuDEhMEf0psJT6KQ==`.
The signal-priority commit `e67bd3100090ce194b09f7f1f07c2ad19035df66` is verified
on remote main and its owning run `51619073932` succeeded. Installed verification
is running after fixing the verifier's single-versus-double-quoted import rewrite.

Tilde expansion now has three failing-first tests and all 461 package tests,
lint/typechecks and build passing. The parser records lexical tilde parts;
ordinary AST word progress retains expanded values across snapshots. Prefixes
use HOME/PWD/OLDPWD, including zero directory-stack references, assignment colons,
redirections, here-strings, unquoted alternatives, and literal pattern quoting.
Quoted/adjacent expansion prefixes and here-document bodies stay literal. Native
Bash probes verified quoting, zero-reference spellings and parameter-assignment
order. As in the existing sandboxed engine, no host account database is read;
unresolved usernames/HOME and unavailable nonzero stack entries remain literal.
No snapshot shape changed, so format 46 remains compatible. Delivery is pending.

The root verification has passed the corrected native jq target and progressed
into installed TypeScript/Rust integration coverage. It has reported a QDF
reference/length assertion failure; collect the detailed diagnostic and validate
against current main before fixing or rerunning. The staging fix remains pending.


Signal-priority publication `0.0.66` passed 14 installed signal tests and both
separate-process recovery checks. Integrity:
`sha512-bkvYWuiW9Yhsesf70Do2lAuEVJq9mJklab9SCRgAqGJxBiL0oEuYAHbHjEpGckZzNqMMRsda89B2w2Y+THB2xw==`.
Tilde commit `f79a2ff08ccbb5e54223d566821dc5ba223e1c3f` is verified on remote
main; owning CI `51620497797` succeeded. Published `0.0.67` passed its three
installed tilde tests plus both separate-process recovery checks. Integrity:
`sha512-oQpO2W95h8lJYxXQVgHjP9/RVvufjDxrL6/6/49sCfM7FiHF/8hszSxfsIex/aOB1npomCl9Gb7ZmPuEH4Td5w==`.
Verifier is stored as `verifyTilde`.

The broader root gate completed its Rust/WASM comparison stage with 6310 passes
and 139 failures (6450 tests, one skipped). This is not a successful root gate.
Examples: QDF bytes differ from installed TypeScript output; pdftotext invalid
remove-hyphens diagnostics differ; bunzip2 corruption diagnostics differ. The
comparison suite imports pinned public Safe Bash `1.0.674`; validate current leaf
and aggregate versions before editing expectations. The two root staging changes
remain pending. Other concurrent dependency updates are preserved, including the
new office-package pin and upstream wkhtmltopdf pin after autostash resolution.

Directory-stack implementation has six focused tests, including failing-first
rotation, isolation, formatting, errors and option-order cases. Native Bash
probes established rotation mutation before failed cd, popd preservation on failed
cd, `-n` rotation, positional-option precedence and large-number statuses.
`before-directory-stack` precedes effects; serializable stack frames and shell
stack state use format 47. Numbered tilde references consult the current stack.
All 467 tests, lint, both typechecks and build pass, as do separate-process root
and streaming recovery checks. A 93-case native Bash comparison found the empty
popd operand case; a failing regression now covers the fix and all 93 cases
match. Delivery is pending. The package remains standalone and the 96-hour goal
remains active through 2026-12-28 04:51:24 UTC.

Directory-stack commit rebased to `485936ac8ccf24edda6021a7d1330a63ad155f3e`
and is verified on remote main. Owning run `51622226458` succeeded; installed
artifact verification is running. Next implementation adds parameter case
operators using the published byte-codec engine's existing simple Unicode case
mapping, with pattern work charged and quoted empty patterns retained explicitly.


Directory-stack publication `0.0.68` passed all six installed public API tests
and separate-process root/streaming recovery. Integrity:
`sha512-JrRnAgrCl6+N1PIis6dumidfRd9YXTfI8SNQ5DgtqywdFpQwtHkeIaEL1JNAJmjHZ8hedNOT+rl3rbJ53JzdcQ==`.
Verifier is stored as `verifyDirectoryStack`.

Case operators now pass four failing-first tests and all 471 package tests,
lint, both typechecks and build. A 144-case ad hoc native Bash comparison of
operators, patterns and nested empty quoting matches. Simple Unicode mappings
reuse published byte-codec engine 0.0.32 through its existing case export. Pattern
matching retains the current core's ASCII named classes. Format 48 adds the
quoted-empty marker to partial expansions; nounset unwind validation includes
case operations. Remaining full-language work (including Unicode pattern classes,
arrays and background jobs) is still open; this is an atomic feature delivery,
not completion of the package or 96-hour goal. Delivery is pending.


Case-conversion commit `019d27d64d2bc0e152af7c48fb0bb6dc889aa169` is verified on
remote main. Owning CI `51623377697` succeeded. Published `0.0.69` passed its four
installed tests and both separate-process recovery tests. Integrity:
`sha512-b9Q5TFhxP0Ph87wkB9Wspjh1FerDNtX4IYpAKmdf4zM3f25Fo4sR6eYHmBtP589ghgLL+JLsApw+fW2NnN3msA==`.
Verifier is stored as `verifyCaseModification`.

Parameter replacement now uses the same AST parameter frame with a lexical
operand boundary and saved search string; format 49 preserves replacement
quoting. Seven tests cover first/global/anchored forms, Unicode literals,
backslashes/ampersands, empty/unset values, nested effects, positional vectors,
signals, validation and quotas. A failing ordinary-text budget test led to a
bounded active-state search rather than repeated candidate substring scans.
A failing nested-star-default test now covers joining with empty IFS.

An ad hoc 2688-case Bash comparison produced 2682 equal results and six differences:
all are Unicode `[:lower:]` matching under UTF-8, against the core's current ASCII
named-class profile. The observed example is `${v//[[:lower:]]/X}` for `v=a🙂éaz`:
Bash replaces é, the current core does not. This validates the next pattern-class
implementation task; do not report this comparison as fully passed. All 478 package tests, lint, both typechecks, build and separate-process
root/streaming recovery pass. Replacement delivery is pending. The 96-hour goal remains
active through 2026-12-28 04:51:24 UTC.

Replacement commit `ab8b64c12da8a688c238f0c729181c883c833008` is verified on
remote main. Owning CI `51625397425` succeeded. Publication `0.0.70` passed all
seven installed replacement tests and separate-process root/streaming recovery.
Integrity: `sha512-0+HbuOAX62loxwjRIfaClkwhdfxrtdRO9P222oXuXGrhWDXLThE3I4BiuRGvHEEZHJPBlPMHOzc/Pq3/E9YPSQ==`.

Unicode named classes now reuse the published regex engine's classification
implementation, with ASCII classes for C/POSIX and LC_ALL/LC_CTYPE/LANG precedence.
The glob frame retains its selected locale across filesystem events and signals;
format 50 validates that flag. Three failing-first tests cover operators, twenty
recorded C.UTF-8 classifications, signal changes and corrupt snapshots. All 481
package tests, lint, both typechecks, build and separate-process recovery checks
pass. The repeated 2688-case native replacement comparison now has zero
differences. Delivery is pending. C/POSIX byte matching, arrays, jobs and other
remaining language coverage are still open. The 96-hour goal remains active.

Unicode-class commit `63e8ac2597fafdf3185a4eef8e3ad1af1b00577c` is verified on
remote main. Owning run `51626689387` succeeded. Publication `0.0.72` passed its
three installed tests and both separate-process recovery checks. Integrity:
`sha512-qzBQYY8Iwf1GVh5dMxbqe2yIySY8+Vljr/08ytDJ3CX3ZkkQ8ifnPKBjgXtrRXupdwYFptgMBtngVfNTiM7cXQ==`.
Verifier is stored as `verifyUnicode`.

Positional substring support reuses the explicit parameter/arithmetic frames.
`argv0` supplies a persisted zeroth shell identity; offset zero includes it.
Seven failing-first tests cover vector quoting, empty selections, signed bounds,
index effects, signals, source/function/pipeline scopes, snapshots and budgets.
A 4320-case native comparison found 144 large-length differences; native probes
confirmed signed 64-bit end overflow selects the first reachable argument. A
failing regression captured this, and the corrected comparison has zero
differences. All 488 tests, lint, both typechecks, build and separate-process
root/streaming recovery pass with format 51. Delivery is pending. The package
remains standalone; the 96-hour goal remains active through 2026-12-28 04:51:24 UTC.

Positional-slice commit `e34880c81ed2bf9255baec51aa6e1f174e7dfdbc` is verified on
remote main. Owning CI `51627806484` succeeded. Publication `0.0.73` passed all
seven installed tests and root/streaming separate-process recovery. Integrity:
`sha512-l4ilsIMZNVc+CndmSmog4zViykXAE7mTuo5UT+S9faPjGXsoNTOnUdZw7ZLuNifbhDT42wpdEJUJPygjQlF5uw==`.
Verifier is stored as `verifyPositionalSlice`.

Variable-name expansion now supports `${!prefix@}` and `${!prefix*}` through the
existing parameter frame, retaining the sorted selected names in format 52.
Four failing-first tests cover IFS/quoting, locals and prefix bindings, signals,
validation and cumulative work limits. A 126-case native comparison revealed the
unquoted star/empty-IFS join distinction; its failing regression now passes and
the comparison has zero differences. All 492 package tests, lint, both typechecks,
build and separate-process root/streaming recovery pass. Delivery is pending.

Scalar indirection is still pending. Native probes showed that indirect targets
`@`/`*` have additional quoting distinctions for substring/removal versus direct
positional expansions, so do not blindly substitute a target name and claim full
compatibility. Direct `${!ref}` can also address positional and special parameters;
missing reference and missing target have different diagnostics/nounset behavior.
The full-language and 96-hour goals remain active.

Latest autostash `16ea49a909` conflicted in the dot manifest and aggregate JSON.
Structured merge retained independent local changes and newer upstream dot pins
and query-engine `0.0.57` entries/closure over local `0.0.54`. Conflicts are resolved;
other staged source changes remain untouched. Do not drop other workers' stashes.

Variable-name delivery used a clean sparse checkout on main because repeated
shared-checkout autostashes were being overtaken by concurrent pushes. Remote
commit `1edc57b8313954f5e822e3755e58de75bcb3a643` is verified on remote main and its
package tree matches the checked local tree. Owning CI `51629282490` succeeded.
Publication `0.0.74` passed all four installed tests and both process checks.
Integrity: `sha512-P9o8lNu3+0OAwGDp0kHGZeFA4PgcfQZEs0grCuPRG73gpkpm99SATOUB7yBiEJ+YDuUMoZf0FXhyXdGIdh59rg==`.
Verifier is stored as `verifyParameterNames`. The delivery checkout was purged.
Shared main still contains the equivalent local variable-name commit; a later
rebase should skip that patch. Subsequent stash conflicts were structural JSON
merges without semantic conflicts; stashes `bef4859550` and `6700be586b` were kept.

Noglob now supports `set -f/+f` and `set -o/+o noglob`. Format 53 retains the
option in root, child and scheduled task environments. Four failing-first tests
cover splitting versus pathname expansion, unaffected parameter/case matching,
function/source sharing, child isolation, redirection targets and signals during
selected traversal. The tests caught the scheduled-task field allowlist missing
noglob; it is now validated there as well as in saved environments. All 496 tests,
lint, both typechecks, build and separate-process root/streaming recovery pass.
Delivery is pending. No consumer integration was added; full-language work and
the 96-hour work window remain active.

Noglob was delivered through a clean main checkout. Remote commit
`42535a7ecc8ed934079e6b0fb077aa672c1a1f97` is an ancestor of remote main and its
package tree matches the checked local tree. CI `51629796423` succeeded.
Publication `0.0.75` passed four installed tests and both process checks.
Integrity: `sha512-UAe8Dx2V+UJNqolFz/hgKoTHuo/PwTB1/NiMMYaOOk1vrErVJ/e3OAhzCx/DccGBsuXKEKeIi487cKG6R9BNCg==`.
Verifier is stored as `verifyNoglob`; the delivery checkout was purged.

Indirect references now retain a resolved target in the parameter AST frame and
emit `parameter-reference` before reading its value. Format 54 validates the new
phase, target, errors and nounset unwind. Nine failing-first tests cover scalar,
positional and special targets, all existing operators, nested effects, signals,
empty/unset references, prototype-shaped variable names, budgets and snapshots.
Native comparison qualified 4464 scalar cases, 1920 positional-target cases and
3840 control-character/IFS cases. The latter uses NUL-delimited argument records,
so embedded newlines cannot shift case indexes. All comparisons now match.

A separate 1920-case assignment comparison found the existing modified-vector
join distinction: quoted modified at vectors join with IFS in assignments and
here-strings, while ordinary at and other scalar contexts join with spaces.
Two failing-first tests cover direct/indirect operators, name lists, nested
assignment defaults, here-strings, documents, case subjects and invalid mode
snapshots. The retained expansion mode now distinguishes assignments. That
comparison also matches fully. All 507 tests, lint, both typechecks, build and
separate-process root/streaming recovery pass. Delivery is pending.

Native quirks captured in tests: indirect empty positional sources differ from
unset scalar references; indirect positional edge/slice results use space joins;
quoted star words can retain DEL empty-argument markers; with empty IFS, unquoted
indirect positional joins split on space and interpret SOH/DEL quoting markers.
The first giant one-line scalar audit overflowed native Bash's parser stack;
separating independent cases with newlines avoided that and completed the audit.

The package is still not connected to consumers. Arrays, background jobs, brace
expansion, conditional commands, more builtins/options/transforms and byte-locale
semantics remain. The goal remains active through 2026-12-28 04:51:24 UTC.

Indirection and assignment joins were delivered as remote commit
`56a687cf7dedcfc1cabfa419bd26f78648494bfd` (local `0f947417fd`). The owning
workflow `51633703533` succeeded; remote ancestry and the tested package tree
were verified. Publication `0.0.76` passed its eleven installed tests and both
fresh-process root/streaming recovery checks at checkpoint format 54.
Integrity: `sha512-g3RvhMZbfLwZc8f1pIk0s4FgLjYnGYcqVtgwqp2FWtzNik+S8K6avXZ8kVztEbn0HKsb50R/WrFtpDl9eisH+Q==`.
The delivery and consumer checkouts were purged. Parameter transform work is now
in progress with failing-first tests; no completion of the overall goal is claimed.

Parameter transforms `@Q`, `@E`, `@U`, `@u`, and `@L` now use a saved transform
phase and `before-parameter-transform` boundary. Format 55 validates the selected
operands and restores nounset cleanup. Seven failing-first tests cover scalar and
positional values, indirect references, assignment joins, control markers,
Unicode/BOM/chunk boundaries, signal changes, malformed frames and cumulative
budgets. Conversion reuses the pinned byte-codec engine and printf's Bash quoter.
All 514 tests, lint, both typechecks, build and both fresh-process recovery checks
pass locally. Delivery is pending.

The 5160-case transform comparison is NOT fully passing: 5144 match and 16
remain different. They all involve quoted positional at transforms with a
multibyte IFS also present in the result. Native Bash 5.2.21 splits inside the
UTF-8 encoding. Independent reproduction:
`set -- é x; IFS=é; printf '%s\0' "${@@U}" "${@@L}"`
emits hex `c389005800c300007800` (the lowercase first argument ends in a lone
C3 byte, followed by an empty argument). The core currently retains Unicode
strings and cannot represent this result. Preserve `out/durable-transform-audit.sh`
and its failing log until arbitrary-byte value work resolves the difference.
Do not turn this comparison into a passing qualification claim. Invalid bytes
from `@E` reject rather than silently becoming replacement characters.

Transform delivery: local `b39eabd02cb` was rebased in a clean sparse main
checkout and pushed as `18deabe42a3fc6c2a5cf236ff005e5ef690f3b86`.
Remote ancestry and package tree `49c53b454a7ecb6973cb16ccfc3e7163af0155f1`
match the tested source. Owning workflow `51635759350` succeeded. The delivery
checkout was purged. Exact installed-artifact verification is running.
An additional six-script native/checkpoint sweep passed 242 event restores,
covering nested alternatives, arithmetic, functions, substitutions, concurrent
pipelines, here-documents, here-strings and transformed file targets. Invocation
counts matched uninterrupted runs. This does not resolve the 16 byte differences.

The next byte-value work must use Contracts' `ShellValue`, owned
`shellValueFromBytes`, `concatShellValues`, `createCommandArguments`, and
`setEnvironmentValue`/`getEnvironmentValue` at host boundaries. Existing Contracts
0.0.32 already has these. ByteShellValue has private WeakMap payloads and serializes
as `{}`, so snapshots must explicitly encode owned byte payloads and restore them
before execution. Do not infer original bytes from `shellValueText`, which is a
lossy display API. The aggregate's session-state format uses numeric byte arrays.
Byte migration must cover word fields, patterns/values, variables, prefix bindings,
positionals, function locals, source/eval/trap contexts, invocation contexts,
substitution/read results, parameter operands and all snapshot validation paths.
A surrogate-escape string scheme or a display-string-keyed side map would violate
value identity and must not be used as a shortcut. Existing invalid-byte rejection
tests in substitution and ANSI-C quoting will need replacement with exact-byte,
every-boundary recovery assertions as those paths become supported.

Publication `0.0.77` was downloaded by exact source commit and its SHA-512 matched
the registry. All seven installed transform tests and both fresh-process
root/streaming recovery checks passed (format 55).
Integrity: `sha512-a7XifIZgCEdEj/9EXNXpy4gdJUQmpMlEceVGe/Y1Hb1JqbwG6GhbLZb00S+QdV3HfCHHmrUwseCAV5yRb6+N1w==`.
Verifier is stored as `verifyTransforms`. Its temporary consumer/cache/auth files
were purged. No consumer integration was added. The 96-hour goal remains active.

Byte-valued shell data is implemented locally at checkpoint format 56. AST frames
use canonical strings or octet arrays; host commands receive owned Contracts
arguments and environment values. No bytes are reconstructed from display text.
The migration covers substitution results, ordinary ANSI-C literals, parameter
operands/results, field splitting, positional/local/prefix/exported values, read
progress, patterns, glob names and redirection targets. C/POSIX lengths, slices
and patterns count bytes. Quoted braced positional expansions now reproduce the
native multibyte-IFS splitting, including suppression of a final empty field.
Read accepts raw attached/separate delimiters and preserves malformed/partial
multibyte progress and selected locale. Boundary objects are detached copies.
Validation rejects malformed/noncanonical byte arrays, including nested task and
invocation state. Raw diagnostic operands retain bytes. Unquoted splitting
accumulates pieces rather than repeatedly copying an expanding byte array.

TDD caught additional defects: split surrogate pairs during mixed-value joins,
raw read option decoding, numeric/error diagnostic coercion, raw glob ordering,
and an invalid pending command name escaping snapshot validation. All 532 tests,
lint, production/test typechecks and build pass. The exact-byte transform audit
now matches all 5160 native cases (including the previous 16 differences).
Fresh-process root and streaming recovery pass at format 56, as do additional
raw-argument/environment recovery checks with checkpoint restoration after every
subsequent event. The native filesystem audit passed 50 restored events, retained
distinct raw FF and Unicode replacement-character names, sorted in byte order,
and invoked both writes and the read exactly once.

The pinned SafeFS memory backend explicitly rejects non-UTF-8 names. The unit
fixture exposes raw names at its FUSE boundary while retaining memory files;
separate native-backend qualification verifies actual byte-named files. No
production workaround or backend change was made. SafeFS 1.0.148 moves from dev
to runtime dependencies for its public BytePath contract; its exact pin is unchanged.

Delivery/publication remains pending. This is a byte-data milestone, not complete
Bash compatibility. Raw eval/source/trap text, raw working-directory APIs,
raw ANSI-C bytes in expanded double-quoted parameter syntax and raw here-document
delimiters remain explicit follow-up work. Arithmetic raw invalid operands still
need shell-style error/unwind handling. Arrays, jobs, brace expansion, conditional
commands and remaining builtins/options/transforms also remain. Continue the
96-hour goal through 2026-12-28 04:51:24 UTC. Consumers remain untouched.

Byte-data delivery: local commit `4d39380499c199700bfaf4d0b2dd630a1915dcb2`
was pushed as `d4f95623b577e7467ad8446474a89b3e432f3578`. Remote ancestry
and package tree `fd457982895ede4917828493fff159a51a52f372` were verified.
Owning workflow `51640777690` succeeded and published `0.0.78`.
The exact downloaded archive matched SHA-512 and passed fourteen installed byte
tests, seven transform tests, and four fresh-process root/streaming recovery
checks (ordinary and raw args/env). Integrity:
`sha512-pkVbms6SfASNejBCgE/phBfuTWGlgsWqJaYNsaSvb/ikOxFscFUoHGgKebHe1L4cqLa9QjVIrinTx0Syh7VROg==`.
Delivery and consumer checkouts were purged. Verifier is stored as `verifyBytes`.

A broader 1280-case raw-parameter audit found 60 remaining differences (1220
match), recorded in `out/durable-byte-parameter-audit.mjs` and its log. It does
not invalidate the distinct passing 5160-case transform audit, but does rule out
claiming full arbitrary-byte Bash parity. Native Bash 5.2.21 falls back to byte
matching for an entire malformed pattern operand, accepts glibc's extended
4/5/6-byte UTF-8 characters above U+10FFFF for lengths/slices/matching, and doubles
bytes during case conversion of a trailing incomplete character. Examples:
`v=$'\xc3\xa9\xff'; "${v#?}"` returns A9 FF;
`v=$'\xf4\x90\x80\x80'; "${#v}"` returns 1;
`v=$'\xe1\x80'; "${v@U}"` returns E1 E1 80 80.
These are the next validated fixes. One earlier byte test assumed per-character
pattern decoding and needs its recorded expectation corrected to the native result.

The malformed-byte follow-up now passes locally at format 57. Character traversal
recognizes libc's extended UTF-8 forms while retaining them as byte values.
Malformed operands select byte matching; global replacement reselects multibyte
matching when its remaining suffix becomes valid. Bracket endpoints compare full
extended code points. Read progress and its validator retain up to five pending
continuation bytes. Unquoted splitting recognizes raw bytes belonging to a
multibyte IFS. Case conversion models Bash's shared partial decoder state for
conversion and cursor advancement, including the distinct explicit-pattern path.
This was checked against Bash 5.2's casemod.c and ADVANCE_CHAR behavior; temporary
upstream source downloads were purged.

Failing-first coverage includes the original malformed pattern mismatch,
extended lengths/slices/patterns, partial case decoding, streamed extended reads,
bracket identity and global replacement/IFS fallback. An earlier test's assumed
pattern result was corrected to the independently observed native result. The
expanded audit initially found six more differences, all now fixed. Both native
audits pass: 4928 byte-parameter cases and 5160 transform cases. All 537 tests,
lint, both typechecks, build and ordinary/raw fresh-process root/streaming recovery
pass. Format 57 rejects earlier counting semantics instead of resuming a saved
slice offset under a different character model. Delivery remains pending.

The byte-data release's remaining raw-source and working-directory work still
applies. Additional malformed-IFS combinations warrant isolated reproduction;
no full Bash parity is claimed. Keep the 96-hour goal active.

Malformed-byte delivery: local `4692311791fbec7e7d7bd06a6a43e38e2f0cc7a8`
was pushed as `4b06489535326ddc826749a2913b1d418f7a3a37`. Remote ancestry
and package tree `1c5c58ef4d61e65311a8b797b037e08c695ede0f` were verified.
Owning workflow `51642754525` succeeded and published `0.0.79`.
The exact downloaded archive passed eighteen installed byte tests, seven
transform tests and four fresh-process root/streaming recovery checks at format
57, and matched registry integrity:
`sha512-GyjkeEd9aaibHqwGzTlXN284xTZdmjPoQ49OOOrDsFfoc5XQuzWaDxCTqzwT21nikMta2TSI5thqP3df5mfdFA==`.
Verifier is stored as `verifyMalformed`; delivery and consumer checkouts were
purged. A separate 25-case malformed-IFS comparison, with each native case in a
fresh Bash process, matched completely. The earlier interactive sequence was
not evidence for another change.

Raw source work is now started with three uncommitted failing tests in
`src/byte-source.test.ts`: eval/source/trap text, decoded raw ANSI-C syntax inside
a double-quoted parameter default (including a command substitution), and sourced
raw here-document delimiters/body bytes. The failures reproduce strict UTF-8
rejection in eval/trap/source and the temporary parser rejection. Native Bash
independently confirmed the nested-default expected bytes FF 6F 6B and FF FE.
Keep `out/durable-byte-source-tests.log` until those failures are resolved.
The released 537-test suite passed; the working tree now additionally contains
these intentionally failing TDD cases. Do not describe the current whole suite
as passing until raw-source implementation is finished.

Next implementation should keep source as canonical Value data and parse real
byte units alongside text, preserving source offsets and existing AST shapes.
Do not encode bytes as surrogate placeholders or reconstruct them from display
strings. Dynamic sources, trap definitions, event source fields, source lookup
and snapshot validation all need byte identity. Here-document delimiter/body and
ANSI-C decoded source splicing must follow the same parser path. Maintain every-
boundary recovery and no-repeat invocation assertions. Raw working-directory
APIs and the remaining full-shell features are still outstanding. The 96-hour
goal remains active through 2026-12-28 04:51:24 UTC.

Raw-source implementation now passes locally at format 58. Constructor and
restore accept strings or owned Uint8Array input. The parser consumes actual text
or byte units, keeps original UTF-16/byte offsets, and retains raw bytes through
ANSI-C decoded syntax, backticks, dynamic eval/source/trap frames and here-documents.
Canonical Value identities are checked in dynamic source maps, trap frames,
scheduler boundaries and queued output. No placeholder encoding or replay was
introduced. Sourced bytes are joined before decoding, preserving characters split
across the 65536-byte read boundary; captured contents survive later file changes.

All 546 package tests passed, alongside lint, production/test type checks and
build. Nine raw-source tests cover ownership, offsets, dynamic deduplication,
forged identities, signal traps, nested functions/backticks, bounded streaming
and split reads. Additional trap tampering/input-budget assertions passed focused
verification. An ad hoc 160-case native Bash comparison passed with every-boundary
restoration. Fresh-process recovery passed for ordinary and raw data, plus raw
root/pipeline source at format 58. Documentation reflects the public input and
event shapes. Delivery and installed-archive verification are next.

The full-shell goal remains active. Source-file path operands and directory APIs
still require UTF-8; arrays, jobs, brace expansion, conditional commands and the
remaining builtins/options/transforms are outstanding. Keep implementing/testing
through 2026-12-28 04:51:24 UTC.

Raw-source delivery: local `8be6193ebdfa825f8309e3177e1f3f16bbce02a3`
was pushed as `1da2ba094b5afcf3e221847941d8583fb884fa45`; remote ancestry
and package tree `885387862cacc7e6fba64924b9c50378d25923a4` were verified.
Owning workflow `51645529599` succeeded and published `0.0.80`. Its exact archive
passed 18 byte-value tests, nine raw-source tests and six fresh-process recovery
checks at format 58. Integrity matched:
`sha512-mOlbDw6t9x2gEi+qhNAAlA1o4ERET+x51jtkaM50GGKjkCxKxeXOkVANZ+5cHW2Wup2Uqp7z3KlkmYgSL6D+hw==`.
Verifier is stored as `verifyRawSource`; the delivery and consumer checkouts were
purged.

Raw source-file paths are now implemented locally at format 59. Two failing-first
tests reproduced UTF-8 exceptions for source operands and missing-file diagnostics.
Source frames now retain Value paths, split PATH entries without decoding bytes,
and pass BytePath to the borrowed filesystem. Missing-file diagnostics retain
original bytes and status one. Restore validates canonical and absolute retained
paths; boundary copies cannot mutate them. All 548 tests, lint, both typechecks
and build passed. A native filesystem audit sourced FF and replacement-character
filenames separately and searched an FE directory, matched native Bash output,
and restored all 46 boundaries with exactly three command invocations. Ordinary
and raw-source root/streaming fresh-process recovery passed at format 59.
Delivery/installed verification of this follow-up remain pending. Raw working-
directory APIs and full-shell features listed above remain open.

Raw source-path delivery: local `0bd0759a3a4` was pushed as
`98b4a786229827aa22b8b1640ce28955e8af0f66`. Remote ancestry and tree
`22aeb2258f8ac70dac0842102f2903a3c828f74e` matched. Owning workflow
`51646172693` succeeded and published `0.0.81`. The exact installed archive passed
nine source-byte tests, two source-path tests and six fresh-process recovery
checks at format 59. Registry integrity matched:
`sha512-KhEzksikRL1hglSd/Y3qMvdxsRR9uZBPw1ppESS21Goj25kQWjnudY5g9fpNYnnU4jfGHwK6DmDBXOPDZdjS1Q==`.
Verifier is stored as `verifyRawSourcePath`; delivery/consumer checkouts are purged.

Raw arithmetic operands previously threw UTF-8 decoding exceptions before a
shell error boundary. Failing-first coverage and native Bash independently
confirmed that ((a=3,x)) with x=FF must retain a=3, diagnose the raw operand and
return status one; expansion form instead exits and invokes EXIT cleanup. This
is fixed locally at format 60. Arithmetic tokens and diagnostic operands retain
Value data directly; grammar tokens remain text. Recursive variable sources,
error events and snapshots keep their exact bytes. Lazy variable reads still
short circuit; raw syntax in a selected expression produces an ordinary shell
error. No surrogate markers or display-text reconstruction were added.

All 551 package tests, lint, both TypeScript checks and build passed. Three new
tests cover command/expansion/for error semantics, lazy reads, pipeline isolation,
event ownership and malformed saved arithmetic identities. An ad hoc 216-case
native comparison matched output, status and diagnostic suffix bytes with every-
boundary restoration. Ordinary and raw-source root/streaming fresh-process
recovery passed at format 60. Delivery and installed verification are pending.
Full-shell work remains active through 2026-12-28 04:51:24 UTC.

Raw arithmetic delivery: local `c4f12f8a543` was pushed as
`9a2d7d4505088f73e2a9e4bb7cb9fe0574bc7413`. Remote ancestry and package
tree `5a7ae1c0f861838e1eefc341a971e80aedf7551a` matched. Owning workflow
`51647011939` succeeded and published `0.0.82`. Its exact installed archive
passed all 29 arithmetic tests and six fresh-process recovery checks at format
60, matching registry integrity:
`sha512-Q2ul7fYmbuQmIbIO06t9X0zz7LkxryLUIjS5JvPqcDAQwyrXZzCMZpjBVieroIdJkf6N9QjFXGRTB37Vwxau5Q==`.
Verifier is stored as `verifyRawArithmetic`; delivery/consumer checkouts are purged.

The next validated fix handles invalid trap signal operands. Previously the
whole operand list was decoded before installation; an FF operand threw a host
exception and prevented valid handlers from being installed. Native Bash installs
valid operands on either side and returns status one. The runtime now does that,
retains raw diagnostic bytes, and processes the result through errexit/EXIT.
Two failing-first tests cover mixed operands and two-byte streaming pipes; a
third verifies EXIT installed by the failing trap itself. The 553-test suite,
lint, type checks and build passed before that last test; all three focused
trap-operand tests pass. No snapshot shape change was needed (format 60).
Delivery and exact installed verification are next.

Additional confirmed gaps: ANSI-C Unicode escapes depend on the active locale.
Native C locale renders non-ASCII Unicode escapes as literal uppercase escape
spellings; C.UTF-8 permits surrogate and extended libc code points, and values
at/above 80000000 produce an empty value. Current ANSI decoding is static and
rejects non-Unicode points. A complete fix must preserve execution-time locale
selection, including decoded parameter syntax, rather than merely removing the
range check. Raw working directories also need compatible Contracts cwd byte
authority; its pinned CommandContext.cwd and pathOf API currently accept only
strings. Full conditional commands, arrays, jobs and other remaining shell
features still need implementation. Goal remains active for the full 96 hours.

Trap-operand delivery: final local verification passed all 554 tests and lint/type
checks. Local `fc3b443a8f5` was delivered as
`2fa1a65b3d957c4d1468fcbc524294826f98acf6`; remote ancestry and package
tree `941d1e1677a207c1afb729e1716abd6dc1a4cd34` matched. Owning workflow
`51647564368` succeeded and published `0.0.83`. Exact installed trap/EXIT/signal
tests and six fresh-process recovery checks passed at format 60. Integrity:
`sha512-ZsBoEDe8OlEVLVCVKlwDkqg/QTasMFwD0n5HuoAtcmMsQahxHKQVn3Y5UBFNc3Sa9fe/ECoHmGtETHERnZhBRQ==`.
Verifier is stored as `verifyTrapOperands`; delivery and consumer checkouts were
purged. Successful scratch logs from the four completed releases can be purged.

Conditional commands now use flat AST nodes and serializable branch frames at
format 61. String/pattern comparisons, lazy boolean groups, numeric evaluation,
and filesystem predicates are implemented. Every selected operand, pending
arithmetic assignment and completed predicate result survives restoration.
Identity tests borrow explicit caller UID/GID from the host; missing metadata
fails as ENOTSUP. Filesystem lookups are released before completed boundaries,
including cancellation and combined operation/cleanup failures.

Failing-first tests exposed and fixed unreachable saved phases, inconsistent
arithmetic phases, and saved syntax ceilings bypassed by conditional grouping.
Restore uses the parser's depth checks instead of maintaining a second partial
AST depth walker. Byte operands, filenames and diagnostics remain exact, and
returned events cannot mutate saved values. Cumulative limits remain enforced
when later restores request larger ceilings.

All 571 package tests, lint, production/test type checks and build pass. A
149-case native Bash comparison matched output and status. Fresh-process tests
resume before arithmetic assignment, after command-substitution expansion and
after a completed numeric test without replay. Root and streaming invocation
recovery, including raw-byte source, also pass at format 61. Conditional delivery
and exact installed verification are pending.

Next: conditional extglob grammar and bounded matching; regex RHS grammar and
BASH_REMATCH capture arrays; array-subscript tests; descriptor pseudo-paths;
locale collation. Full arrays, jobs and remaining shell behavior are still
required. Each increment is verified separately; this is not a scope reduction
or full compatibility claim. Preserve the independent package, AST frames and
concurrent streaming pipelines. Keep the 96-hour goal active through
2026-12-28 04:51:24 UTC.

Conditional delivery: local e12b31b9a8ed0ba16326b99b166b769078f07d9b was pushed
as 0e3171cf7d07905ae988a14288e028035e852579. Remote main ancestry and exact
package tree bf27a34059cb55b3e7ca6ea80020ae9a083dcb47 were verified. Owning CI
51651106077 succeeded and published 0.0.84. The exact downloaded archive passed
all 17 conditional tests plus nine fresh-process invocation/conditional recovery
checks at format 61. Integrity:
sha512-2PSXKWBhtUGwKe8YMiV/f8CIZ8b/IGdARiS8M2p4kBjLOaqp5FupJLMZZOvAeZ7RipAHjQACUrBboip0+Erwbg==
Verifier is stored as verifyConditional; delivery and consumer checkouts purged.

Extended conditional patterns are now in progress: failing-first tests cover
all five operators, quoted fragments, nested substitutions and lazy branches.
The matcher uses an explicit stack with memoized endpoint sets and cumulative
work charging; empty repetitions cannot revisit the same endpoint. Production
code and the first three tests pass locally; native comparison, malformed
syntax, byte/locale and budget coverage are still pending. Not yet delivered.

Extended-pattern verification now passes all 577 package tests, lint, both type
checks and build. Six new tests cover operators, nesting, quoting, substitutions,
empty repetitions, raw bytes, locale selection, grammar limits and cumulative
work. A 10,000-character simple match and 2,000 nested groups stay within tested
budgets without recursive matcher calls. Native audits matched 6,765 value/
pattern pairs, 169 direct-syntax cases and 360 byte/locale cases. Format remains
61: no serialized state shape changed. Delivery is next.

Extended patterns delivered: local 789918de54d was pushed as
2ad64267931c36ce7043861ae4e450437d094fd5. Remote main ancestry and package
tree acacf926a705f3e46d4511d4ce341fe61665e7f3 matched. Owning workflow
51652225790 succeeded and published 0.0.85. Exact installed archive verification
passed all 23 conditional tests and nine fresh-process recovery checks. Integrity:
sha512-xFP7pJ/rSLgavWlcYtk5qctkhKF3uRTnRrBjlzejcRkCkby2TUOSFQKytfpBgGoNDChAJ+EGzQbE6D+wVCWqVA==
Verifier is stored as verifyExtglob; delivery and consumer checkouts are purged.

Next implementation is arrays and subscript frames, prerequisite for full
BASH_REMATCH. Preserve string/octet scalar values directly. Array values need
indexed/associative identity plus sparse elements; avoid a second mutable mirror
of element zero. Every subscript arithmetic mutation, command substitution,
selected key and selected value must be independently resumable. Local scopes,
subshells, pipeline tasks, export/unset/read and every parameter operator need
array-aware handling before calling arrays complete. Use the native fixture
outputs and explicit snapshots, never replay previously expanded elements.

Six new array TDD tests are uncommitted in src/arrays.test.ts and currently fail
at the existing parser rejection. Native Bash confirmed their indexed/sparse/
append/negative-index vectors, unset behavior, local/subshell isolation,
associative keys and raw-byte values. Scalar subscript assignment expands the
value before evaluating the index: a[i++]=$((i+=10)) with i=1 selects index 11
and leaves i=12. Compound array assignment expands all values before applying
indices: a=([i++]=$((i+=10)) $((i+=100))) leaves i=112 and fills indices 111/112
with values 11/111. Preserve this order with explicit frames; do not interleave
index application with value expansion.

Native nounset reference caution: this machine's Bash 5.2.21 exits 127 under
-c and 1 under -s for an unbound parameter. Durable core uses script-style status
1. This was investigated and is not justification to change existing nounset
behavior based only on a -c comparison. Use -s for script error reference checks.

No array production implementation is present yet. Published 0.0.85 passes
577 tests; the new six intentionally failing array tests must not be counted as
passes. Continue implementation, not another scope discussion. Keep the goal
active through the original 96-hour deadline.

Uncommitted array-storage implementation is now present at format 62. Scalars
retain Value directly; array variables are {kind: indexed|associative, elements:
[Value, Value][]}. Exact raw keys are stored directly, with no display decoding,
key encoding or mutable element-zero mirror. Element updates replace the array
and its entry list; saved child/local scopes retain their old object. Scans and
copies charge cumulative pattern work before mutations.

variable.ts provides readVariable/writeVariable and readElement/writeElement.
All current scalar reads/writes in expansion, arithmetic, for/read, export, cwd,
source lookup and conditional presence now respect element zero. Host command
environments omit arrays. Local state and snapshot environments can store full
array variables. Snapshot validation rejects bad indexed ranges, duplicate keys,
unknown kinds and noncanonical values. Missing element zero follows scalar
unset/nounset/indirection semantics. Generic arithmetic avoids duplicating the
same write against one shared variable map.

Nine passing storage/recovery tests cover sparse values, raw keys, prototype
names, copy-on-write scope isolation, failure-before-mutation budgets, forged
snapshots, scalar presence, arithmetic/export/read behavior and environment lookup.
All 577 previously published tests still pass. Current complete local run is
594 tests: 586 pass and the eight array-language tests fail at the still-unsupported
parser. Lint, both type checks and build pass. No array implementation changes
have been committed or published; latest verified publication remains 0.0.85.

Additional native-verified prefix fixtures: a=($(effect) $((i++))) command
expands once into the temporary scalar string `(x 0)` and leaves i=1, while
preserving any outer array. Indexed command prefixes a[i++]=$((i+=10)) report
`not a valid identifier`, skip BOTH index and value arithmetic, and still run
the command. These are the seventh/eighth failing array language tests.

Next action is parser and explicit array/subscript frames, then declarations,
parameter vector/element expansion, indices, unset, attributes and array-aware
arithmetic. Keep assignment value expansion ahead of subscript installation,
including compound-list expansion before any explicit indexed key runs. Snapshot
addressing must identify nested subscript/value words and survive substitutions,
traps and streaming pipeline scheduling. Do not call storage work full arrays.

Format-62 fresh-process validation passed: one new array-state checkpoint before
an arithmetic write preserved sparse element seven and parent/subshell isolation,
plus six existing root/streaming/raw-byte recovery checks. Script is
out/durable-array-state-recovery.mjs. Retain current array test/lint/build logs
until the implementation is delivered. No live tool sessions at this checkpoint.

Array syntax and continuation frames are now implemented locally at format 62.
Compound values and expanded subscript text are collected before indexed keys
are evaluated, matching native Bash's distinct expansion/application order.
Scalar updates preserve other elements in pending array assignments. Indexed
and associative element reads, vectors, key/count expansions, lazy defaults,
element assignment, transforms and sparse indexed slices survive boundary
restoration. Scalar variables retain their different slice/subscript behavior.
Local/declare/typeset array declarations have ordered operand frames, and unset
retains parsed reference source, expansion progress and pending arithmetic.
Raw keys/values remain byte-exact. Before-array-assignment, before-declaration
and before-unset-element events precede their mutations.

Failing-first tests caught lost staged elements, replay-sensitive expansion
ordering, missing nounset errors, bad scalar slice behavior and incompatible
array conversion. A timeout reproduction caught the parser looping on
`a=(one; two)`; malformed compound separators now fail immediately. Malformed
cursor, source-reference, array-mode and declaration metadata snapshots reject.
The manual 92-case native Bash audit matches; five separate-process recovery
checks pass, including function locals, unset subscript mutation and streaming
pipeline tasks. Audit/recovery scripts are in out/durable-array-audit.mjs and
out/durable-array-recovery.mjs pending delivery cleanup.

The work remains incomplete: arithmetic array operands, read -a and subscript
destinations, other declaration attributes/listings, indirect array references,
associative hash-table ordering and broader malformed-state/limit qualification
still need implementation and tests. Keep the 96-hour goal active. This increment
must not be described as complete Bash or complete array compatibility.

Final local qualification for this increment: all 606 package tests pass,
including malformed-state rejection; lint, both type checks and build pass.
The native comparison matches all 92 cases and all five separate-process
array/pipeline recovery cases pass. Delivery has not yet happened.

Array increment delivered: local 734e911d2b was pushed as
094b7cdf2b654235a7168e1c2c768ebd214873cb. Remote main and package tree
aa33ae72876109d91f122c560370843eac806d04 were verified. Owning workflow
51659887088 succeeded and published 0.0.86. The exact downloaded archive passed
the array implementation tests and eleven fresh-process recovery checks.
Integrity: sha512-rdHWKwUxnhwAZxGVS/xvnCpJ0vZtoleiqFr4E9jBqguEkhLee88Nz+PfaLsW/4zwzG8aNDjObwxvbV6ZtUtXbw==
Verifier is stored as verifyArrays. Delivery and consumer checkouts are purged.
Root Package CI 51659887257 was still running at the last check.

The next uncommitted increment adds read -a at format 63: parsed array names,
all-field splitting, an explicit clear phase and one boundary before each indexed
write. Initial failing-first tests now pass, including empty input, read -n 0,
raw bytes and invalid/associative destinations. Full regression and native audit
are still in progress. Do not mark this increment delivered or the goal complete.

read -a qualification now passes all 610 package tests, lint, both type checks,
build and six separate-process array/read/pipeline recovery cases. A 188-case
native audit (the previous 92 plus 96 read/IFS/count combinations) matches.
Additional failing-first coverage caught signal handlers changing an array to
associative between read boundaries; the next mutation now rechecks the type.
Forged saved fields/cursors and format-62 restores reject. Tightened cumulative
work limits stop before the next write. This increment is ready for delivery.

read -a delivered: local aad58a3a33 was pushed as
01d3a2cf974e4c0c3a470b0835e0ccc6c64e5b65. Remote main and package tree
5e7a29b85c16a5590845379b0dc1ce369711305f were verified. Owning workflow
51660841420 completed successfully; fresh installed verification is running.
Root Package CI for the earlier array commit (51659887257) has passed build,
checks and all completed package groups, with the root task still running. The
new root run is 51660841421. Delivery checkout was removed after push.

Next failing-first fixtures are in arithmetic-array.test.ts: scalar arithmetic
currently rejects array operands, so these two tests fail intentionally and
are not part of the published 610-test result. Native Bash confirmed that plain
arithmetic assignment evaluates its RHS before selecting an array lvalue:
with i=0, a[i++]=i+=10 selects key 10 and leaves i=11. Compound assignment selects
the lvalue and reads it before its RHS, retaining that same key for the write:
a=(4 5); a[i++]+=i+=10 writes 15 to key 0 and leaves i=11. Post-increment selects
the index only once. Associative keys also need shell subscript expansion.

Implementation direction: retain a source-backed element node in arithmetic AST,
then yield a reference-selection event to an explicit machine frame. Reuse the
validated dynamic subscript-word mechanism introduced for unset, including nested
substitutions. The arithmetic frame must retain the selected name/key separately
from the computed value and pending write; never reevaluate an already selected
lvalue. Plain assignment needs a separate selection phase after its RHS, whereas
compound/postfix operations retain the reference returned by their LHS. Recursion
guards and snapshot validation must include element identity. Cover every
advanceArithmetic caller (ordinary expansion, commands/for, conditionals, array
indices and unset) and raw associative keys. No arithmetic production edits yet.

read -a publication verified as 0.0.87. The exact archive passed 38 installed
implementation tests plus twelve fresh-process invocation/byte/array/read checks.
Integrity: sha512-2pU5UB01j0WgsTWVeHSsCwaQLJCtvuyc5EpDDXNdUmrgpBTineCvRuOTznVuyWG35S+gvqyXrW2Tm+utoJMH9Q==
Verifier is stored as verifyReadArrays; consumer checkout was purged. The next
arithmetic fixtures also cover nested indexed references, repeated recursive
scalar expressions, noncyclic references between different elements of one array,
and lazy branches. Their native outputs were confirmed manually.

Root Package CI 51659887257 has now failed; its failed log is being inspected.
The next root run 51660841421 remains active. Do not report root CI success.


Repository CI regression reproduced against current remote source and the locked
Safe Bash 1.0.43 dependency: the publication smoke expected only the current
trash-list format, while retained published releases include the item id. The
verifier now accepts the two exact released formats and rejects a wrong pathname.
Seven focused tests (including both formats, ordinary removal and trash side
effects) and repository ESLint passed. Commit 72d150a63bdd81bc2cf9d5df9ca5b3c2097ee7c3
was pushed and verified as an ancestor of remote main. Package CI 51663690064 is
still running. No release was requested. The delivery clone was purged.

Arithmetic array operands are implemented locally at checkpoint format 64.
Explicit arithmetic-reference frames retain name, key and selected array type;
plain assignment selects after RHS evaluation, while compound/postfix writes
retain the original reference. Arithmetic subscript expansion frames protect
expanded key data from reinterpretation as syntax, including punctuation and raw
bytes. All arithmetic callers use these continuations: command/for, conditional,
array assignment, parameter subscript, and unset. Sparse reads under nounset,
negative scalar subscript diagnostics, recursive element expressions, scoped
variables and prefix assignment overlays are covered. Diagnostics retain
nonfatal arithmetic results where Bash does. Nested evaluators share the depth
ceiling instead of resetting it at each subscript.

Validation reproduced and fixed a forged numeric array key being accepted.
Malformed reference parents, dynamic sources, cursors, prefixes, missing children,
pending writes and format-63 snapshots reject. Cumulative work can be tightened
before the pending write. All 617 package tests, lint, both typechecks and build
pass. The 84-case native Bash audit matches. Six separate-process arithmetic array
recovery cases pass, including pipeline tasks, raw keys and nonfatal diagnostics.
Audit/recovery scripts are out/durable-arithmetic-array-audit.mjs and
out/durable-arithmetic-array-recovery.mjs. This increment is not yet delivered.

Still remaining: read subscript destinations, declaration attributes/listings,
indirect array references, associative hash iteration order and broader shell
compatibility/qualification. Keep the 96-hour goal active; this increment does
not establish full Bash compatibility or completion of the package.

Arithmetic increment delivered: local 443e61e72a1 was pushed as
12fc7e1b83b9f898bdff56f08a6c124a1966bbae. Remote main ancestry and package tree
6573d83d0a00b2dee99cd726306359168b70e5d0 were verified. A concurrent upstream
security update changed only tsx and its lockfile; the delivery checkout retained
that update and reran all 617 tests, lint, typechecks and build with its exact
installed dependencies before push. Owning CI/publication 51664760461 succeeded.
The downloaded archive verification is in progress. Delivery checkout is purged.
Root CI 51663690064 (publication smoke fix) is still running; arithmetic root run
51664760370 was queued at the last check.

Next failing-first fixtures: src/read-subscript.test.ts currently has two failing
tests. No read production edits have been made. Native Bash confirmed ordered
assignment of read 'a[i++]' 'a[i++]' (i=2; last field retains the remainder), negative
indices, associative key expansion, and nested arithmetic references in a later
destination. Invalid destinations preserve earlier writes and stop before later
ones. These failures are not part of the delivered 617-test passing baseline.

Arithmetic publication verified as 0.0.89 (0.0.88 was the upstream dependency
security update). The exact downloaded archive passed the selected arithmetic,
array and loop tests and twelve fresh-process recovery checks.
Integrity: sha512-OI5aFfY+ixEpXuKw3ztR08ZOIFnpgdOgfhpKV0i/vchwuHf6ev4HXErKU+yDMQKcRWl9uES2LYBeAAqSdC7eJA==
Verifier is stored as verifyArithmeticArrays; consumer checkout is purged.
Repository CI 51663690064 for the smoke fix completed successfully. Arithmetic's
root CI 51664760370 is still running.

Native read-subscript follow-up confirmed builtin temporary environment semantics:
i=7; i=0 read 'a[i++]' writes index 0 but preserves caller i=7. Conversely,
a=temporary read 'a[i++]' discards the destination write but still increments an
unprefixed i. Subscript expansion sees prefixed variables; arithmetic errors and
nounset in a read subscript exit the shell scope. Implement those cases along with
per-destination assignment boundaries, saved split fields and a saved cursor.


Arithmetic root CI 51664760370 completed successfully. Its exact installed
artifact verification ran 41 implementation tests plus twelve process recovery
checks. Read-subscript implementation is now local at checkpoint format 65.
Read frames retain split fields and a destination cursor; read-target frames
retain dynamic source, expanded subscript, evaluation state, array type and key.
Every named destination has a before-read-assignment boundary; subscript expansion
and the selected element write have their own boundaries. Temporary prefix
bindings affect subsequent destinations without leaking to the caller, and
substitutions receive the builtin's temporary exports. A signal cannot redirect
an already selected key. Invalid destinations preserve earlier writes and stop;
subscript arithmetic/nounset errors exit through a source-bound unwind, including
snapshots taken after the original read-target frame has been removed.

New failing-first cases caught nonfatal indexed @/* destination errors, temporary
scalar writes failing to affect a later index, missing temporary exports in
substitutions, and malformed saved numeric keys. All fixes are covered. Malformed
saved fields, cursors, source ownership, prefix mode, keys, missing targets and
format-64 snapshots reject; tightened work limits stop before the element write.
All 624 tests, lint, both typechecks and build pass. The 55-case native read audit
matches, and six separate-process read recovery cases pass, including pipeline
tasks, temporary variables, byte-valued keys and fatal error cleanup. This read
increment is not yet delivered. Scripts: out/durable-read-subscript-audit.mjs and
out/durable-read-subscript-recovery.mjs.

Read-subscript increment delivered: local 8080454268d was pushed as
d06f3895260fe84b904b76340087ae0d30ee7aca. Remote main ancestry and package tree
e9a7fd63e567c9e0bf796fd2fd6cc4f3e46f641d were verified. All 624 tests, lint,
both typechecks and build were rerun successfully with the delivery checkout's
exact current-main dependencies, including the upstream tsx security update.
The delivery checkout is purged. Publication monitoring remains in progress.
Verifier for the exact archive is stored as verifyReadSubscripts.

Next failing-first fixtures are src/declaration-list.test.ts: two tests currently
fail on unsupported declare/local -p. No declaration production edits yet. Native
Bash confirms double-quoted printable values, ANSI-C raw-byte values, requested
name order, exported/array flags, local-only selection and missing-name status.
Declared-but-unassigned variables must be distinct from explicitly assigned empty
values: declare -a a prints `declare -a a`, while a=() prints `declare -a a=()`.
Current storage loses this distinction, so it needs explicit state before listing
implementation. Existing local scopes save prior values, exports and absent
bindings; preserve those semantics when introducing unassigned declarations.
These two intentional failures are not part of the delivered 624-test baseline.

Read owning CI/publication 51667240204 completed successfully; exact archive
verification is now running. Its root CI is 51667240322.
Additional native declaration checks: removing a nonexistent element from a
never-assigned declared array preserves the unassigned state; removing the last
assigned element yields an assigned empty array. An empty append initializes an
unassigned scalar or array. Under nounset, arithmetic reads of declared-but-unset
scalar/indexed/associative variables fail, whereas explicitly initialized empty
arrays read as zero. Preserve this distinction rather than only changing listing
formatting. No declaration production edits have been made.

Read-subscript publication verified as 0.0.90. The exact archive passed 32
installed implementation tests and twelve fresh-process recovery checks.
Integrity: sha512-l9pHmtn+8x4Mf02ClJVOxmTfFINiuPMVWu5WyxyuQ4lokkTxULTWvY1U0z9rDWZq0G4ix7VgBmKXLjzW4tXK7w==
Consumer checkout is purged. Owning run 51667240204 succeeded; root CI
51667240322 remains running and must still be monitored. The older arithmetic
root run 51664760370 and smoke-fix root run 51663690064 succeeded.

The declaration-list.test.ts file now contains three failing-first tests, including
unassigned array arithmetic under nounset. No declaration production edits have
been made; retain the distinction between this working state and the published
624-test baseline. Continue implementing/testing within the original 96-hour
window; do not mark the goal complete.

Delivery note: the local source checkout's dev manifests still predate upstream
1fb555bccd1 (tsx security update); remote runtime/test source matches the delivered
changes. Use a clean delivery clone and retain remote manifests. Install with an
explicit temporary mode-0600 npm userconfig containing GitHub Packages scope/auth,
remove it in finally, and never print the token. Merely setting NODE_AUTH_TOKEN
is insufficient when the checked-in npm config lacks an auth interpolation.

Declaration implementation now retains unassigned scalar bindings and arrays,
including empty append initialization, element removal, local scope restoration,
export state, arithmetic nounset and variable-name enumeration. Format 66 adds
listing names/cursors and distinguishes actual local declarations from temporary
function/eval bindings. declare/typeset/local -p use the published quoting engine;
listing events precede each declaration read/output. Existing pipe writes carry
partial output through bounded queues. Named requests preserve order and missing
names return status 1; all-name listings sort and local listings select only the
current scope. Bare declare listing and remaining attributes are still pending.

Failing-first tests exposed local-array redeclarations losing type, failed local
array declarations installing globals, mutation of inherited local markers,
unset locals losing declaration identity, stale export flags after scalar element
removal, and unassigned names leaking into prefix enumeration. These now have
regression coverage. Malformed list names/cursors, flags, phases, unset bindings,
array initialization markers, local markers and old versions reject before
output. Three-byte pipes, closed descriptors and retained redirected files are
covered with restore at every boundary. Fresh full qualification is running.

Ad-hoc native audit out/durable-declaration-audit.mjs: 102 cases, six remaining
mismatches after the declaration scope fixes. These identify the next array work:
associative alternating-key/value compound assignment (three cases), associative
iteration order (two cases), and nonfatal empty-key compound assignment (one).
Do not count those cases as passes or claim complete Bash compatibility. Read
release root CI 51667240322 has now succeeded.

Declaration qualification: all 633 tests pass, ESLint/both typechecks and build
pass, and six fresh-process declaration recovery checks pass against the built
package. Recovery covers a saved second listing operand (no repeated first
output), unassigned locals, byte-valued associative data, partially queued pipe
output, nounset EXIT cleanup, and temporary eval declarations. The recovery
script is out/durable-declaration-recovery.mjs. The broad native audit remains
96/102 matching, with its six explicit array gaps recorded above. This increment
is ready for isolated delivery; publication has not happened yet.

Declaration increment delivered: local 067aba20af was pushed as
337e75f3150cc4c7b672bfb4527b96dac3f92a66. Remote ancestry and package tree
72b7d0ea60cf0dbb151067f31dfe77827e7b100f were verified. The isolated delivery
checkout retained current-main dev dependency updates, passed all 633 tests,
lint/both typechecks and build, and has been purged. Owning publication run:
51669772164; root CI: 51669772212. Publication is still in progress.
Exact-archive verification is prepared in tool store as verifyDeclarations.

Owning declaration run 51669772164 succeeded; downloaded archive verification is
running. Root CI 51669772212 remains running.

Next failing-first tests are src/associative-compound.test.ts (two intentional
failures, outside the delivered 633-test baseline). They cover alternating keys
and values, unsplit expansions, repeated keys, append, mixed literal [key]=value
words, and nonfatal invalid entries. Native Bash confirms associative compound
words use scalar expansion: "$@" and $@ join with spaces even with IFS=:, while
"$*" and $* join with the first IFS character. Quoted "$@" does NOT expand into
multiple entries here; the fixture was corrected against native evidence before
implementation. No associative-compound production changes have been made yet.

Declaration publication verified as 0.0.91, gitHead
337e75f3150cc4c7b672bfb4527b96dac3f92a66. The downloaded tarball's SHA-512 matches
its registry receipt; its installed implementation tests and twelve fresh-process
recovery checks passed. Integrity:
sha512-2K1+KYFV1JcvmmL+TVhLE177zVF7dZZvB1SIbHwqonCds890fAe7Y9+Cyq39NZkXjO1dWPjBfWt+Dv5tx/ywfw==
Installed log: out/durable-declaration-installed.log. The consumer checkout and
ephemeral delivery/check logs are purged. Root CI 51669772212 still needs monitoring.
Continue within the original 96-hour window; the overall goal is not complete.

The declaration release's root CI 51669772212 succeeded. Its downloaded archive
passed 42 installed implementation tests and twelve fresh-process recovery checks.

Associative compound implementation now captures the selected array kind in its
AST frame (format 67), expands compound words as scalars, and supports alternating
key/value pairs, unmatched final keys and literal [key]=value words in pair mode.
The first entry selects explicit-subscript versus alternating mode. Invalid
empty keys or unkeyed entries in explicit mode produce resumable warnings and
continue with valid entries. before-array-error precedes diagnostics, including
when stderr streams through bounded pipes. Fresh local arrays no longer inherit
caller elements on append, and restored pair cursors/keys must match saved inputs.

Native comparisons revealed a necessary ordering distinction: standalone
associative += applies each entry before expanding the next, whereas declarations
pre-expand all operands. The frame now advances partial expansion cursors and
commits standalone append entries as it goes; earlier entries remain visible to
EXIT after a later nounset failure. This is covered by failing-first tests.

All 164 targeted native associative comparisons match. All 639 current tests pass.
Six fresh-process associative recovery checks pass, including partial append,
raw bytes, entry warnings, nounset EXIT cleanup, and bounded pipe diagnostic
output. Lint/typecheck and build found a TypeScript optional narrowing issue in
snapshot validation; it is corrected and those checks are rerunning. The broader
102-case declaration audit now has only three associative iteration-order
mismatches remaining. Scripts: out/durable-associative-compound-audit.mjs and
out/durable-associative-compound-recovery.mjs. No current increment is delivered yet.

Associative compound qualification is complete: ESLint, both typechecks and
build now pass alongside 639 tests and the native/fresh-process checks above.
Ready for isolated delivery; no Safe Bash consumer integration is being added.

Associative compound increment delivered: local f1f9edf5bf was pushed as
7b7030502ac504db457715460815aa6993ee2a35, package tree
c421f1f4855295d2a0f2cfccf68a91db3355ca92. The delivery checkout preserved current-main
dev dependency changes and reran all 639 tests, lint/both typechecks and build.
A concurrent-main push required fetch/rebase/retry; the package tree remained
identical, and remote ancestry was verified. Delivery checkout is purged.
Publication is pending; exact archive verifier is stored as verifyAssociativeCompound.

Next: associative iteration order. Read-only upstream algorithm investigation
(gnu-mirror-unofficial/bash, hashlib.c, assoc.h, arrayfunc.c, variables.c) confirms:
FNV-1 with offset 2166136261 and prime 16777619; raw C char bytes enter XOR (signed
on the native x86 target); iterate buckets ascending, prepend new collisions,
preserve positions on overwrite. Grow by four when entry count is at least twice
bucket count before a new insertion; rehash by iterating old bucket order and
prepending to new buckets. Removal does not shrink. New global/local associative
arrays start at 1024 buckets; scalar-to-associative conversion uses 128. Compound
replacement keeps the existing bucket count. These require native validation,
including raw bytes, collisions, deletions, growth and scope restoration, before
implementation. No iteration-order production edits yet.

Associative compound owning run: 51671531702; root CI: 51671531626. Both still
need monitoring. Next failing-first file: src/associative-order.test.ts (three
intentional failures, outside the delivered 639-test baseline). Native fixtures
cover ascending buckets, collision prepend/overwrite/delete/reinsert, raw-byte
key identity, and SHA-256 of key iteration across the 2048→2049 growth boundary.
No associative ordering production changes have been made.

Native ordering probes also confirmed differing initial bucket counts: a fresh
`declare -A a` and local arrays yield keys [0,k237,k0,key,other], whereas converting
an existing scalar or `declare a` binding yields [key,k237,k0,0,other]. A local
scalar subsequently declared associative uses 1024, unlike global conversion.
Replacement preserves existing capacity; this still needs a retained-growth
fixture before implementation. Upstream source is reference evidence only;
implement the behavior independently and qualify against native Bash.

Associative compound publication verified as 0.0.92 with gitHead
7b7030502ac504db457715460815aa6993ee2a35. Owning run 51671531702 succeeded. The
downloaded archive passed 35 installed implementation tests and twelve
fresh-process recovery checks; SHA-512 matches the registry receipt:
sha512-mPB62lzkX1Iryl/zkEEHCcGIQLfVe6DuwdGlJbmdEo3z7eljja5kKE1kXLrt3pOOCAwxhI5lQ6uPkqn6i+s1+Q==
Consumer checkout is purged. Installed log: out/durable-associative-compound-installed.log.
Root CI 51671531626 still needs monitoring; do not infer success from publication.

A discriminating native retained-capacity probe is now confirmed: after creating
2049 k0…k2048 entries, replacing the array with ([z0]=v [z10]=v) yields keys
[z10,z0], whereas a fresh associative array with those two entries yields
[z0,z10]. FNV low buckets: z0→463/1487 and z10→890/890 for 1024/4096 buckets.
Use this to test retained capacity after replacement, not the earlier probe whose
chosen keys had the same order at both capacities. No ordering implementation yet.
The original 96-hour window remains active and the full package is not complete.

Associative compound release root CI 51671531626 succeeded.

Associative iteration implementation is now qualified locally. Elements retain
native ascending hash-bucket order, collision prepend order, stable overwrite
position and fourfold rehash ordering. Capacity survives deletion, replacement,
function return and restore. Global scalar conversion uses 128 buckets; fresh
and local arrays use 1024. Work-budget failure during rehash leaves the original
array and saved scope intact. Format 68 validates capacity, entry count and
bucket order, rejecting indexed capacity and earlier formats.

Failing-first local conversion fixtures exposed two additional requirements:
local scalar-to-array conversion discards scalar contents (including before +=),
and a fresh inner local may use a different array kind from its caller. The
compatibility check now examines the nearest local scope. Temporary assignment
exports and assigned/unassigned distinctions survive recovery.

All 646 tests, ESLint, both typechecks and build pass. Native comparisons:
54 ordering + 102 declaration + 164 compound cases, zero mismatches. Seven
fresh-process ordering recovery checks pass, including retained grown capacity,
raw-byte keys, collision reinsertion, global conversion and nested local scopes.
Audit/recovery scripts remain temporarily under out/ until archive verification.
README reflects format 68 and bucket order. Ready for scoped delivery.

Confirmed next gap, not fixed in this increment: command-prefix assignments
before a declaration builtin prevent compound-array argument parsing, e.g.
`a=temp local -A a=([key]=next)`. Native behavior also has nontrivial conversion
and diagnostic ordering when an existing indexed local is present. Add focused
failing-first tests and native probes before changing the parser/runtime.
Full language scope remains unfinished; continue the original 96-hour window.

Associative ordering delivered: local 0df9e821dc1, remote
1b864bbe6b36e21cd79cb7919dde011aa6467ba2, package tree
d79549fe9ab720a331b8a1d802021f273923d362. Isolated current-main delivery reran
646 tests, lint/both typechecks and build with exact dependencies. Remote main
identity verified, delivery checkout purged. CI/publication pending; verifier
stored as verifyAssociativeOrder. Prefix declaration native audit confirms
180 rejected cases; this is the next scoped failing-first increment.

Ordering publication verified as 0.0.93, gitHead
1b864bbe6b36e21cd79cb7919dde011aa6467ba2. Owning run 51673668410 succeeded.
Downloaded archive passed its installed ordering/array/declaration tests and
nineteen fresh-process recovery checks. SHA-512:
sha512-SikiQm4fwQeA1BVwIscXVzP2gcbznPLBFAWNG7Tq/GIHhBXiLlutnOE5l6JZb6FnIeMrLLH0rGR2Y2jfGEsDnA==
Consumer checkout purged. Root CI 51673668499 remains under monitoring.

Prefix compound declarations now use an early AST array-assignment frame.
Native probes established the required order: expand/apply each compound
argument, expand later arguments, expand command-prefix assignments, dispatch.
Completed compounds become variable-name arguments, so builtin shadowing,
local -p, and prefix-local rebinding do not repeat their writes. Explicit local
conversion errors diagnose after operand expansion and continue to the builtin;
global conversion errors unwind before prefix effects. Local appends now pause
before creating/converting a binding as well as before each element write.

Parser recognizes declaration builtins after assignment prefixes. Format 69
captures early declaration scope and selected kind, validates scope/phase/cursor
relationships, and rejects earlier formats. Existing deferred element-operand
validation remains covered by its own fixture. Same-name scalar temporary local
bindings replace the previous local type when no array attribute was requested.

All 652 tests, lint, both typechecks and build pass. Native audits match all
228 prefix/ordering cases, 164 associative compounds, 102 declaration cases and
54 hash-order cases. Eight fresh-process prefix recovery fixtures pass, including
global fatal cleanup, local nonfatal diagnostics, temporary binding replacement,
raw bytes, append binding creation and bounded streaming diagnostics. This
increment is ready for delivery; full language scope is still unfinished.

Ordering root CI 51673668499 succeeded.
Prefix declaration increment delivered: local afad9a8022c, remote
b02036e70d9efd90cf93613a9a086079b099d7ce, package tree
f6e7d0626d922b4777c9b19eb1c4a279d22cf8aa. Isolated delivery reran all 652 tests,
lint/both typechecks and build, preserving upstream dev dependency updates.
Remote-main ancestry and package tree verified after a concurrent push. Delivery
checkout purged. Owning CI/publication pending; verifier verifyPrefixDeclarations.

Next validated gap: declare -g writes the visible local binding rather than a
shadowed global. Native `a=global; f() { local a=local; declare -g a=changed;
declare -p a; }; f; declare -p a` prints local then changed; the existing core
writes changed into the local and restores global. Extend failing-first coverage
to nested locals, temporary function/eval/source bindings, compound arrays,
subshells/substitutions and streaming pipeline isolation. Listings with -gp still
read the visible binding in native Bash. No production fix yet.

Prefix declaration publication verified as 0.0.94 (gitHead
b02036e70d9efd90cf93613a9a086079b099d7ce), owning run 51675193958 succeeded.
Downloaded archive passed 42 installed tests and 27 fresh-process recovery checks.
SHA-512: sha512-NC+5UIWjZow1G/j33rGn0Y+/+54qWVQ5o6XJrcMRuWRQs5JPrhHHvs1LMbm+FKhAiVuMCDgeKMu4qrAEAvO5GQ==
Consumer checkout purged. Root CI 51675194148 remains under monitoring.

Prefix declaration root CI 51675194148 succeeded.

Global declaration fix qualified locally. Each shell environment now retains
pending hidden global writes as plain variable data. Global reads combine the
outermost saved binding with those writes; the last shadowing call/source/eval
scope exposes the updated global on return. Child environments copy and discard
their own hidden writes, including streaming pipeline tasks. Format 70 validates
the environment map, rejects orphan writes, and binds declaration/global scope
to parsed options. Signal and return-unwind recovery tests preserve these writes.

Native evidence requires two less obvious cases: global subscript declarations
apply attributes to the global but resolve the element assignment through the
visible binding; early compound -g assignments outside a function use the visible
temporary eval/source binding, while the builtin still applies global attributes.
Both are covered without changing ordinary local visibility or -gp listings.

All 657 tests, lint/both typechecks and build passed. Native comparisons match
37 global cases plus the existing 228 prefix and 102 declaration cases. Eight
fresh-process global recovery fixtures pass, including hidden compound appends,
raw bytes, nested locals, temporary eval scopes, child isolation, return unwinding
and three-byte pipeline output. README reflects format 70. Global increment is
ready for delivery; overall language scope and 96-hour work remain active.

Global declaration increment delivered: local f72bbce64ca, remote
7cd20b0369591644a24aa4882e80c0ad1d46f6dd, package tree
dcd1e45f47a54f1d3873a45aff2a7e719cced641. Isolated current-main delivery reran
657 tests, lint/both typechecks and build with exact dependencies. Remote-main
identity verified, delivery checkout purged. Publication pending; verifier is
stored as verifyGlobalDeclarations.

Next validated gap: non-compound declaration element operands expand too late.
Native `a=outer; a=temp declare -a b[0]="$a"` stores outer in b, while the core
stores temp. `declare -a a[0]=new b[0]="$a"` must pre-expand both operands before
writing either element. Key substitutions precede value substitutions, and both
precede command-prefix substitutions. The current deferred element frame runs
prefix → value → key. Failing-first tests in untracked
src/declaration-element-expansion.test.ts reproduce both errors, with restore at
every boundary. Audit: out/durable-declaration-element-audit.mjs; no production
fix yet. Keep compound operands' already-correct early writes distinct from
non-compound elements' early expansion and later assignment.

Global declaration publication verified as 0.0.95, gitHead
7cd20b0369591644a24aa4882e80c0ad1d46f6dd. Owning CI 51676941991 and root CI
51676942107 both succeeded. Downloaded archive passed 47 installed tests and
35 fresh-process recovery checks. SHA-512:
sha512-nzPvBZYT7fhL/LQJ4mw/+ijyuAax0arWNV0YLhVlWIivgc6slk+XlYxJoyHulAe8Gci7OpzQvSasdkZNX8C01Q==
Consumer checkout purged. Current element-declaration increment remains local.

Element operand frames now expand key then value during argument preparation,
retain both in declaration metadata and pass real expanded assignment arguments
to shadowing functions. The builtin applies cached values after all arguments and
prefixes have expanded. Scalar prefix declarations remain temporary unless -g
selects the global. Indexed element declarations preserve the visible array's
other entries; associative prefixed operands remain temporary. Local prefixed
operands preserve native indexed binding behavior. Format 71 validates partial
operand frames and binds prepared argument text to cached key/value data.

A native reference limitation was observed: repeated runs of prefixed indexed
conversion of an existing associative array emit differing raw bytes in element
zero (e.g. declare -A a=([key]=old); a=temp declare -a a[2]=new). Those byte values
are not a usable deterministic contract. The durable core explicitly rejects
that conversion with status 1 and preserves the associative array, covered by a
regression test and documented in README. Local prefixed associative declarations
also showed nondeterministic native element-zero content when writing a nonzero
index; this core retains only explicit values in its initialized storage.

Element declaration qualification complete: all 662 tests, ESLint, both
typechecks and build pass. Native comparisons match all 42 element cases plus
228 prefix, 37 global and 102 declaration cases. Eight fresh-process element
recovery checks pass: cached operands before dispatch, partial arithmetic
expansion, byte-valued arguments, temporary local bindings, forced globals,
streaming output and functions shadowing builtins. Signal tests retain selected
key/value data, malformed prepared snapshots reject before effects, and the
safe type-conversion guard preserves the original associative array. Ready for
scoped delivery; full language work and the original 96-hour window remain active.

Element declarations delivered: local 25d92c729a, remote
fb5d84f4cdb6fd22d24a284e632581c5a16aca71, package tree
1a05de596b9672a9e7adbf1f400459c7a13581b9. Isolated current-main delivery reran
all 662 tests, lint/both typechecks and build; only upstream dev manifests differ
from the local tested tree. Remote-main identity verified and delivery checkout
purged. CI/publication pending; verifier stored as verifyDeclarationElements.
Completed order/prefix/global check logs and superseded red logs were purged;
reusable native audit/recovery scripts and archive receipts remain temporarily.

Next declaration-attribute investigation (no edits/tests yet): -x/+x must update
exports in visible, local, temporary and forced-global scopes. Hidden global
export changes need to survive local return alongside hidden values. -xp/+xp
with explicit names only lists and does not change exports. local +x a removes
the local export while retaining type/value; caller export is restored. Compound
argument expansion applies array values before export attributes, so later
argument substitutions see the new array without -x until builtin dispatch.
Early option scanning must accept +x before -A (declare +x -A a=(key value)).
Bare declare/+x listings also need the ordinary variable-list format; native
internal Bash variables should not be synthesized in this host-owned environment.
Other documented gaps remain, including readonly/integer/case/nameref attributes,
extended patterns, brace expansion, noclobber and additional builtins.

Element declaration publication verified as 0.0.96, gitHead
fb5d84f4cdb6fd22d24a284e632581c5a16aca71. Owning run 51678656024 succeeded.
Downloaded archive passed 52 installed tests and 43 fresh-process recovery checks.
SHA-512: sha512-QZJ29ZL3BHVbsl+179globc3OIT4yh3HJrtr9katxFx1GFOY0x/1RTxBq2a3tutS5oT3OiDSiWC2H/wRjvLrSg==
Consumer checkout is purged. Root CI 51678656042 is still in progress (last seen
in validate/build); keep monitoring. Package source tree is clean at format 71,
662 passing unit tests. Only these delivery notes remain uncommitted in scope.
The original 96-hour window remains active; do not mark the full goal complete.

Declaration export increment: -x/+x are now selected in declaration frames and
applied only during builtin dispatch. Hidden global writes retain both value and
export flag; later global writes preserve that flag and final scope return
restores it. Both add/remove options are retained because native temporary
bindings distinguish promotion from export removal. Listings accept -x filters,
-xp/+xp retain explicit operands' actual attributes, and local no-operand listings
ignore filters. Early compound scans accept +x before array/global options.

Native comparison also validated an indexed global scalar-assignment case:
when a local hides an indexed global, `declare -g a=value` writes element zero
through the visible binding while attributes apply to the hidden global. Added
checkpoint regressions for this, prefixed combined -x/+x and failed conversions.
Format 72 validates selected export options and hidden binding records. Signal,
return-unwind, host environment and three-byte pipeline recovery tests pass.

All 667 unit tests, lint/both typechecks pass. Existing native audits match
42 element +37 global +228 prefix +102 declaration cases. The new 480-case export
matrix matches 468 cases. Four remaining cases are the documented native
uninitialized associative-to-indexed prefix conversion. Eight expose another
validated existing gap: untyped `declare -g a=(...)` with an associative global
hidden by a scalar local uses native indexed reconstruction with quoted operand
text. This remains next work; do not claim full parity. Bare declare/+x listings
and remaining attributes are still explicitly unsupported. Native prefixed
`a=temp declare -ax a` also segfaults; native failures are not a target behavior.
Root CI 51678656042 for the preceding 0.0.96 release has now succeeded.
Build and eight fresh-process export recovery cases passed: hidden add/remove,
return unwind, child isolation, streaming output, temporary eval bindings, raw
bytes, compound timing and indexed visible writes. Ready for scoped delivery.

Export increment delivered: local dcb7fb9a8a, remote
3d8a0623f3cf1d48dc4c18a67c7ec5bf941f8fd1, package tree
4530e80a4fec99e048306ab1ce71129445d04f80. Isolated delivery reran 667 tests,
lint/both typechecks and build. Remote-main identity verified; checkout purged.
Publication pending; archive verifier stored as verifyDeclarationExports.

Export publication verified as 0.0.97, gitHead
3d8a0623f3cf1d48dc4c18a67c7ec5bf941f8fd1. Owning CI 51680479834 succeeded;
root CI 51680480003 remains pending. Downloaded archive passed 57 installed tests
and 51 fresh-process recovery checks. SHA-512:
sha512-TyTjg8jV5571Or2sFxGBFHeKwwvwAhvFZkO3sVlPVpN0ac5gen69Jg66re5IDho4t6jRRiezwhbBa/puFBxx4A==
Consumer checkout purged.

Next increment implemented after failing-first tests: untyped -g associative
compound declarations within functions rebuild indexed storage from quoted
operands, even when no local hides the global. A retype AST phase pauses before
replacing the binding, preserves byte operands, and never repeats substitutions.
Explicit -gA and top-level -g keep associative semantics. Quoted reconstructed
keys use the ordinary arithmetic diagnostic path. Signals can change the global
between preparation and replacement without changing cached operands.

Repeated native implicit += conversion probes expose differing raw bytes in
index zero. The core therefore rejects this unsafe append conversion before
changing the binding, with a regression and README documentation. Replacement
conversions are deterministic and match native results. Format 73 validates
retype scope, selected kind and complete operands. New 144-case native comparison
has zero mismatches. The 480-case export matrix now matches 476, with only the
four previously documented native uninitialized prefix-conversion cases left.
Global reconstruction qualification: 672 tests, lint/both typechecks and build
pass. Six fresh-process cases pass for replacement boundaries, single quotes,
raw bytes, quoted arithmetic diagnostics, streaming output and safe append
rejection. The existing 37 global comparisons remain exact. Ready for delivery.

Global reconstruction delivered: local af50df5440e, remote
19ba93a0469d725823777068f44db54c10ce1094, package tree
0a597dd2448d8cd2ac339f5506dc7e17e26f9215. Isolated current-main delivery reran
672 tests, lint/both typechecks and build. Rebased concurrent unrelated main
changes, verified remote-main identity and purged delivery checkout. Owning
CI/publication pending; archive verifier stored as verifyGlobalRetype. The
existing 164 associative compound comparisons also matched. Goal remains active
with the original 96-hour deadline, 2026-12-28 04:51:24 UTC.

Next investigation, no implementation yet: bare `declare`/`declare +x` must print
initialized variables in assignment format and then function definitions. Empty
scalars print `name=`; plain scalars stay unquoted, metacharacters use single
quoting, and nonprintable bytes use ANSI quoting. RustQuoter('single') always
quotes even safe values, so bare listings need explicit safe-value selection.
Native function listings normalize command layout but retain ordinary word quote
syntax; ANSI-C words become decoded single-quoted words. The current AST loses
original word spellings and function body wrappers. A printer needs retained
lexical data or equivalent complete AST rendering, including here-documents and
redirects; do not implement bare listings that silently omit functions.
Root CI 51680480003 was cancelled by the newer main request. Track latest root
run 51681347886 instead; owning reconstruction run is 51681347946.

Global reconstruction publication verified as 0.0.98, gitHead
19ba93a0469d725823777068f44db54c10ce1094. Owning CI 51681347946 succeeded.
Downloaded archive passed 62 installed tests and 57 fresh-process recovery checks.
SHA-512: sha512-Z1XQSk+FbeFWVsvoDg2/XFglIO57jA7tKD+MwsQdtR4DuBFyXZ1ze8tGA+xT6/Ui6LWPvwZw5q4ZliLCOP6GSA==
Consumer checkout purged. Root run 51681347886 was cancelled by newer main work;
do not report it as passed. Package source is clean at format 73 / 672 tests.
Only these delivery/investigation notes remain uncommitted in task scope.
Completed check and comparison logs were purged; current installed receipts and
reusable audit/recovery scripts remain for the ongoing 96-hour qualification.
Latest root CI to monitor: 51681605353 on newer main
862cf5eda7d6a04329c15df46fafb84cb938d69d, currently pending.

Declaration/function listing increment implemented with failing-first tests.
Bare declare/+x prints initialized variables then functions; -f/-F supports
ordered selection, missing-function status, body/name/declaration forms. Each
entry retains its name and selected format in the declaration frame; format 74
validates these against parsed options and rejects malformed entries or cursors.
No function body or definition redirect runs while listing. Signal tests can
redefine a selected function before output; bounded streaming output survives
restoration and printed definitions can be evaluated and called again.

The parser retains printing metadata only inside function definitions: literal
spellings, decoded ANSI-C quotes, nested substitution script references, list
separators, conditional parentheses, definition wrappers and redirect spellings.
The formatter covers all currently supported compound kinds and keeps each
substitution's here-documents separate from outer pending documents. Definitions
loaded through source/eval recompile the same metadata on restore. Shared literal
quoting now also serves the existing global reconstruction phase.

Native comparisons match 71 supported definition cases, all 28 function-list
selection cases and all 48 variable-list cases. One additional native probe
exposes an existing deferred-error gap: f() { echo "${x:-$'a\\"b'}"; } can be
stored and listed by Bash, then fails with bad substitution only when called.
The core currently rejects this malformed expanded parameter word while parsing,
consistent with existing ANSI-quote tests. Deferred expansion-error timing remains
unfinished language work; it was not silently counted as a comparison pass.
Function export/readonly attributes and other variable attributes remain pending.

All 680 unit tests, ESLint, both typechecks and build passed. Parser spelling
retention was restricted to function bodies so ordinary command/array parsing
does not pay for unused printing data. Latest root CI 51681605353 succeeded for
the preceding delivered main revision. This increment is still local pending
fresh-process qualification and scoped delivery.

Fresh-process qualification now passed all eight function-listing fixtures,
including raw source bytes, partial streaming output, dynamic definitions and
nested substitution printing. Scoped commit and publication verification follow.

Function listing delivery: local a8ec581ea4, remote
48b36f897554965dc472a88b1af7063b176f66aa, package tree
859736cee0cabe71dad51d1a9496ca109069ae6e. All 680 tests, lint/typechecks and build
passed in the delivery checkout using remote's updated tsx dependencies.
Owning CI/publication 51685093283 succeeded; published version 0.0.99 matched
gitHead and SHA-512. Downloaded archive passed 68 installed tests and 65
fresh-process recovery fixtures. Integrity:
sha512-KUG2dOl93kY4p6jR7dr9MhUEqoNTKx8YqJOTr9h2tkBi7No4xg0Wg723DDclKrRI4yIi8wurqSObGMXmvdPadQ==
Delivery and consumer checkouts purged. Root run 51685093318 still running.

Next increment addresses export listings and per-operand write boundaries.
Native probes confirm -p with operands still performs exports, -n without
operands lists exports, and temporary command prefixes do not affect listings.
Six new tests failed first on unsupported listing/option handling; implementation
now passes those recovery, streaming, scope and validation tests. Format 75
adds an export AST frame retaining operand/listing cursors and removal mode.

Export qualification now passes all 689 unit tests, ESLint, both typechecks and
build. Forty ad hoc native comparisons cover selection, prefixes, scopes, raw
bytes, options and output; early-pipe cases compare output only because native
OS pipe capacity can let the producer finish before the reader exits. Dedicated
unit tests verify this core's bounded-pipe EPIPE/pipefail behavior (0 or 141).
Live cancellation/restore tests verify completed appends are never repeated and
forged operand/listing continuations fail closed. Eight fresh-process recovery
fixtures pass, including partial pipe output, early reader closure and raw source.

Export delivery: local b23be09bb8, remote
0eb5557acebb1715439d111dad28fffb33645703, package tree
204e024360f7c28e8a5dfba8e027ebf554c776bc. All 689 tests and maintained lint/build
checks passed with remote dependencies. Owning CI 51686163250 succeeded and
published 0.0.100. Downloaded archive passed 77 installed tests and 73
fresh-process checks with matching gitHead and SHA-512:
sha512-FO0Uu7AAbbIZf1YApas5kr/uezRleOaJiRLT4g06qPaQnpC8YxQR3Fmavq+8sUAI/p22soQO78OC+lk4o9vD7g==
Delivery and consumer checkouts purged. Previous root CI 51685093318 succeeded;
current root run 51686163295 is still running.

Follow-up native comparison found temporary LC_ALL/LC_CTYPE/LANG prefixes must
affect export quoting while leaving listed values unchanged. Added a failing
test with five locale/precedence cases, then separated locale selection from
binding selection. Twenty focused export/environment tests, lint/typechecks and
build pass. Snapshot format remains 75 because continuation shape is unchanged.

Export locale fix delivered: local f1591586dc, remote
cd16f07987843f773de9ffa2e9b85db3d195cbb4, package tree
e8fe5240373e25404313afd4f6b15e33a7c7e5e7. All 690 tests, lint/typechecks and build
passed with remote dependencies. Delivery checkout purged; publication pending.

Bare set listing implemented after four failing-first tests. It uses the
existing declaration AST frame, ignores temporary prefixes when selecting
bindings, preserves positional arguments, and prints initialized variables
before functions. Five tests now cover locale prefixes, local/subshell visibility,
signals, malformed snapshots, retained files, three-byte pipes, early closure,
empty state and closed descriptors. Format 76 validates set's argument-free
listing mode. All 695 tests, lint/typechecks and build pass; forty native-output
comparisons and six fresh-process recovery fixtures pass. The two new export
locale recovery fixtures also pass, bringing that script to ten cases.

Export locale publication verified as 0.0.101 at
cd16f07987843f773de9ffa2e9b85db3d195cbb4. Owning CI 51686921001 succeeded.
Downloaded archive passed 78 installed tests and 75 fresh-process checks.
Integrity: sha512-sKk4XfyLcU2h/kwUm3JQLbafwOQg4bgIYQB4+5DF1kPm8ct4ofUPPB3oRgQMFo0rwbSr3RV8Dpx9/X6bT/unDg==

Bare set delivered: local 86f54d8487, remote
f587ba29b64376c50cc27ab0a11580da58cfb6e4, package tree
0c583927f5e7f3a7261b7fc0b1b10ff684e57806. All 695 tests, lint/typechecks and build
passed using remote dependencies. Owning CI 51687226560 succeeded; published
0.0.102 matched gitHead and archive integrity. Downloaded archive passed 83
installed tests and 81 fresh-process checks. Integrity:
sha512-tVgeHNFR8FEUkoohudo+SzOBxIiMJaLzDzWDITVH/y1A3vpwUjes6psEWRlURaOoHHtNC9+YE+tq+4QZMR7x3w==
Delivery and consumer checkouts purged. Root runs 51686920944 and 51687226608
were cancelled by later main work; root run 51686163295 is still running and
51687872671 is pending. Do not count cancelled runs as passing.

Trap listing/operand continuations implemented after six failing-first tests.
Native probes established that child shells retain inherited traps for display
until the first attempted mutation, including an invalid signal mutation, while
usage errors and listing errors preserve that display state. The interpreter now
keeps this passive table separate from active handlers across all child scopes.
Before-trap-change/list boundaries precede every operand. Bare/-p listings retain
numeric order, explicit selection, quoting and raw bytes. Lone signals and valid
initial numeric operands reset handlers. Shared option parsing binds snapshot
continuations to the selected action; format 77 validates inherited definitions.
Trap -l and additional signals remain unfinished.

All 704 unit tests, lint/typechecks and build passed. Forty-five native comparisons
match output bytes and statuses. Nine fresh-process fixtures pass, including
inherited display state, eval reconstruction, reset progress, EXIT listing, raw
source bytes and early pipe closure. The streaming fixture explicitly selects a
checkpoint with a partially written pipe buffer. Its initial selector expected a
second queued write from a one-entry listing; that harness assumption was corrected
to inspect the retained write cursor, then fresh-process recovery passed.

Trap delivery: local 31a8d5e2a2, remote
734d9613d631d99de12b1ef0aa2ea596e8256d14, package tree
87e6fb3ae84c107c743091fb71967518474795a4. All 704 tests, lint/typechecks and build
passed in the delivery checkout with remote dependencies. Checkout purged;
publication verification pending. Root run 51686163295 has now succeeded.
Latest following root run is 51688384630 on newer main. Completed comparison
and local qualification logs from earlier increments were purged; reusable
recovery scripts and the latest installed receipt remain during qualification.

Trap publication verified as 0.0.103 at
734d9613d631d99de12b1ef0aa2ea596e8256d14. Owning CI 51688732609 succeeded.
Downloaded archive passed 92 installed tests and 90 fresh-process recovery checks.
Integrity: sha512-4fD0MdDofZdxBgGD5PT8kUdi8iyyUa0e68+OImH/Qp1w7c707sTqZFbUXG3GeWhKflOds3GYif/UAXsVEiNaOg==
Consumer checkout purged. Root run 51688732701 remains pending/running.

Attribute-transform investigation exposed a separate validated prefix environment
bug: x=temporary y=$(command) next-command did not export x to command inside
the substitution. Native Bash does; assignment-only x=temporary y=$(command)
preserves the prior export flag. Two failing-first tests cover ordinary commands,
functions, eval, nested subshells and assignment-only statements. Child creation
now copies completed command-prefix export flags and restores the parent flags
on return. Snapshot shape remains 77. Focused tests, all 706 unit tests,
lint/typechecks/build and four fresh-process prefix recovery fixtures pass.

Next language investigation: ${value@a} is still unsupported. Native probes show
scalar flags can be read even from an unassigned binding unless nounset applies;
unassigned array vectors yield one attribute string, assigned empty array vectors
yield zero entries, and populated array vectors repeat the flags per element.
Scalar variables without attributes yield no entries through [@], while exported
scalars yield x. Positional vectors retain empty flags per argument. Indirect
references and prefix export metadata need to retain their normal expansion
boundaries. No attribute-transform implementation has been made yet.

Prefix export correction delivered: local 30accc3542, remote
7026d46221a348e489e1b1ad8f77f78ecf41fd1d, package tree
4318185e0d92cb7106d4f4e06943f44e07b726cc. All 706 tests and maintained lint/build
checks passed with remote dependencies. Delivery checkout purged; publication
verification pending. The installed gate now also includes the 12 public streaming
pipeline tests, covering yes/head, SIGPIPE, blocked invocation transfer and task
isolation after the child-environment change.

Prefix correction publication verified as 0.0.104 at
7026d46221a348e489e1b1ad8f77f78ecf41fd1d. Owning CI 51689498025 and root CI
51689498073 both succeeded. Exact downloaded archive passed 106 installed tests
(including all streaming pipeline cases) and 94 fresh-process recovery checks.
Integrity: sha512-Vb/L1Wt/stdXP0JTo7yEZxT2wmwKVK5RuxCWrs2iQDaHZr6vTf6yl0xSetufb1Vxv0Hf4USKDEJiuQNCcKkg5A==
Consumer checkout purged.

Attribute transform @a now implemented after four failing tests. Attribute values
are captured in existing parameter operand vectors, retaining metadata separately
from later signal mutations. Arrays repeat flags per selected element and retain
the distinct unassigned/empty behavior; prefix attributes follow command exports.
Parser disambiguation now treats #@a as the count parameter's transform and limits
!array[@] key enumeration to the no-operator form. Seven tests cover fields, scopes,
indirection, nounset, queued signals, budgets, malformed continuations and dynamic
functions streaming through bounded pipes. Format 78 validates canonical captured
attribute strings; a new failing malformed-snapshot test also tightened empty
transform vectors. Sixty-nine recorded native cases matched before the final
qualification run. The feature remains local pending full checks and delivery.

Attribute qualification completed: all 713 unit tests, maintained lint (including
both type checks) and build passed. Eight fresh-process fixtures recovered,
including a partially written bounded pipeline. Native comparison retained 69
matching cases. No Safe Bash consumer wiring changed. Delivery is next.

Attribute transform committed locally as 150e372972 and verified on remote main
as 7efd9320926a7239f384f5b9880a2f9bc9aa7f35, package tree
84c67fa0bde18de75220bac657b28a356b5b7b8a. All 713 tests, lint and build passed
with the remote dependency pins. Delivery checkout purged; publication pending.

Attribute publication verified as 0.0.105 at remote commit
7efd9320926a7239f384f5b9880a2f9bc9aa7f35. Owning CI 51691042931 succeeded.
The exact downloaded archive passed 113 installed tests and 102 fresh-process
recovery checks. Integrity: sha512-T7ZMUduKxRIKXRt6buAqIgb16ztEVd/y+lzOymBZ6LsTKG7rtIqfCfOB2MYMBlwcGA8M0LjiyDVKRg+T3uKkNg==
Consumer checkout purged; root CI 51691043200 also succeeded.

Assignment transform @A is in progress after 32 failing recorded native cases.
Parameter frames capture selected attributes, keys and values before rendering
reusable scalar declarations, whole-array declarations or positional set commands.
Vector splitting preserves Bash's generated-header versus quoted-payload behavior.
Signal mutation and malformed-snapshot tests are being added before qualification.

Assignment transform qualification: 44 focused tests, all 757 package tests,
maintained lint with both type checks, build, and ten fresh-process recovery
fixtures passed. The 69-case native matrix has zero mismatches, including direct
and indirect positional joining, multibyte IFS, raw bytes, sparse arrays and
unassigned bindings. New failing snapshot tests tightened vector ownership,
missing array keys and canonical captured metadata. Snapshot format is 79.
Delivery pending; Safe Bash remains disconnected.

Assignment transform committed locally as 2949bab7b9 and verified on remote main
as 2aa73f8a95fd7e37b78bb73aecc6e502b082ffe6, package tree
a24bc016a46015fc7e1d37babfd3d9eca8fbf69d. All 757 tests, maintained lint and
build passed with remote dependencies. Delivery checkout purged; publication
verification pending.

Assignment publication verified as 0.0.106 at
2aa73f8a95fd7e37b78bb73aecc6e502b082ffe6. Owning CI 51692581309 succeeded.
The exact downloaded archive passed 157 installed tests and 112 fresh-process
recovery checks. Integrity: sha512-mv8FBs2ECuinaUjWRzN0iMgyQdc+HN3FLEwyfdjnKUVf8RLsWAtJiOe7iCAgqdQigpoX2kz/o6ZJuEhk3iQMQg==
Consumer checkout purged; root CI 51692581457 also succeeded.

Key/value transforms @K and @k are in progress after 42 failing native fixtures.
A parameter frame saves array kind and selected keys alongside its operand values;
normal scalar and positional selections reuse shell quoting. A shared declaration
quoter renders @K, while @k retains raw alternating keys and values. Signal and
malformed-metadata tests pass; a new failing budget test found missing value-size
accounting in the raw transform, now corrected. Format 80 is under qualification.

Key/value transform qualification completed: 55 focused tests, all 812 package
tests, maintained lint/type checks and build passed. Nine fresh-process fixtures
passed, including raw keys and partial output for both operators. A 24-case native
byte/locale matrix exposed a shared first-IFS-character bug in C/POSIX transform
assignments. Failing regression tests now cover @Q/@a/@A/@K/@k; the fix selects
the first byte in those locales. All 24 native cases now match. README also
corrects stale statements about byte matching and conditional extended patterns.
Delivery pending.

Key/value transform committed locally as 344e9865cb and verified on remote main
as b15628de1b6e911fce29d2018b3c58c602566b1d, package tree
c01acd3550905da06ece48feb627d3f8fdb37975. All 812 tests, lint and build passed
with remote pins. Delivery checkout purged; publication verification pending.

Brace expansion now has 25 native-recorded integration fixtures, currently red.
Coverage includes nested/cartesian alternatives, empty fields, signed/padded
ranges, invalid/unmatched syntax, quotes, assignment and declaration contexts,
array elements, for/case/conditional contexts, tilde ordering and dynamic sources.
Implementation direction: compile brace choices/ranges as plain AST data without
materializing every variant. A brace frame selects one word at a time before
normal expansion, preserving its ordinal and accumulated completed fields. A
child word selects its AST variant; nested parameter/arithmetic continuations
must retain that selection. Expansion budgets and snapshot ownership validation
are required before delivery. Prefix assignments, conditional/case contexts and
here strings must retain Bash's non-expansion behavior. Tilde processing follows
brace selection; explicit array-assignment elements need native-compatible
reclassification when braces turn their assignment spelling into ordinary words.

Brace compiler/selector implemented locally in src/brace.ts. Two focused tests
pass for trillion-word products, distant 64-bit range selection, preserved
unevaluated substitutions and quoted punctuation, depth limits and work limits.
It is not wired into parsing or execution yet; the 25 public brace fixtures remain
red. Root CI for the key-transform push (51693781695) was cancelled, while owning
CI 51693781722 succeeded; exact archive verification is running.

Key/value publication verified as 0.0.107 at
b15628de1b6e911fce29d2018b3c58c602566b1d. Exact archive passed 212 installed tests
and 121 fresh-process checks. Integrity:
sha512-TfNp43iZM7XOB8MOCeGIXBK1hceCe6VEBK956rrIeG5UllHwN1L/2ue5ZoEM9X6ze3TVLPrle+KS+y9+cN5ewA==
Consumer checkout purged. Root CI was cancelled; owning CI succeeded.

Brace execution now uses the existing word AST frame with a saved variant ordinal
and completed fields; nested parameter/arithmetic frames inherit the ordinal.
This avoids an extra wrapper frame. Parser integration retains brace expressions
before tilde processing. Twenty-four of the initial 25 public fixtures pass.
Nine additional native array/declaration fixtures expose context-specific rules:
indexed compound assignments reclassify braced element spellings as ordinary
words, associative compounds suppress brace expansion, and declaration operands
repeat assignment effects per selected variant. Those paths are still in progress.


Brace qualification completed: all 877 package tests, maintained lint with both
type checks, and build pass. Seven fresh-process fixtures recover partially
expanded words, declaration side effects, raw bytes and partial bounded-pipeline
writes. A 39-case recorded native matrix matches. Added regressions fixed disabled
brace expansion in array/declaration paths, signed-zero padding, overflowing
ranges/steps, and literal tildes in braced element declarations. Selected array
expansion rules and completed declaration operands survive signals and option
changes; malformed metadata rejects. Snapshot format is 81. Delivery pending;
Safe Bash consumers remain disconnected.


Final pre-push audit found generated declarations also lose assignment-only
splitting/tilde treatment. Added recorded failures for scalar and array operands,
then removed the separate declaration-value marker: generated words now use
ordinary splitting/globbing, and array operands are selected from the resulting
fields. Saved metadata distinguishes plain fields, array keys/values and append
mode, including malformed brackets and quoted keys. MemFS glob and forged-metadata
checks pass. The expanded suite has 896 passing tests; build passes, and seven
fresh-process recovery fixtures pass again. This correction is part of the same
unpublished brace-expansion change.


Brace expansion committed locally as 5f4df9d239 and verified on remote main as
20bdb622b50adddc5c9bdba88b28af577fafa9ab, package tree
c919d7146058289dbbfe02f7e6a2542caa200d1b. All 896 tests, maintained lint/type
checks and build passed with remote dependency pins. The delivery checkout was
purged. Owning CI/publication 51697797356 is running; publication is not yet
verified.


The owning CI failed before publication: the isolated root install selects the
native TypeScript 7 compiler, while the package-local install selected TypeScript
6. Reproduced the exact flatMap inference failure using the maintained isolated
package preparation, Node 26.15.0 and selected-package Turbo route. Specifying
flatMap<WordPart> fixes the inference without changing runtime behavior. The same
fresh route now passes build, lint/type checks and all 896 tests (three uncached
tasks). The compiler correction is ready for delivery.


Compiler correction committed locally as b54d34b855 and verified on remote main
as ac2990507fcc4dda677b15fd62b940175bb1e21b. The isolated checkout was purged.
Owning CI/publication 51698283596 is running. Use isolated preparation and the
selected-package Turbo route with the pinned Node version for subsequent final
verification, since it exercises the compiler used by publication.


Brace publication verified as 0.0.108 at
ac2990507fcc4dda677b15fd62b940175bb1e21b. Owning CI 51698283596 succeeded.
The exact downloaded archive matched registry SHA-512 and gitHead, contained
runtime/declarations/license without tests or caches, and installed into an empty
consumer with a fresh cache. Public-import checks passed 109 installed tests,
including brace recovery, invocation reconciliation, streaming yes/head and
redirection ownership. Nine fresh-process checks passed, including partial pipe
writes and root-command recovery. Integrity:
sha512-lw17H7EJXtCtWxnmbyc/YMG6JZPg6fgux2XFiDfWN0RYensJQ+Cui01qp0YcFWIx6VDmu5nyRpHgECOqb61NBQ==
Temporary brace consumers, logs and fixtures were purged. Root CI 51698283603
remains queued; owning package CI/publication is successful. The 96-hour goal
remains active and must not be marked complete before the requested work window.

Next concrete compatibility gap investigated: conditional =~ is explicitly
rejected in parse.ts. The pinned regex engine already exposes bounded POSIX ERE
compilation/matching. Implementation must retain quoted fragments through word
expansion, match/capture results and global BASH_REMATCH publication across AST
checkpoints, with cumulative work limits and exact byte/locale tests. Existing
conditional AST frames provide operand/test/result boundaries; no code for this
next slice has been changed yet.

Conditional-regex prerequisite implemented: the published leaf lacked captures
that retained raw subject bytes. Added compileEreBytes/matchEreBytes with owned
quoted fragments, C/UTF-8 decoding (including invalid and extended libc bytes),
byte offsets, cumulative quotas, and cancellation. String ERE consumers retain
their existing profile. GNU capture handling now separates match paths from
register recovery, including repeated copies, optional empty groups and
backreferences. A 771-case recorded GNU Bash/glibc comparison agrees. Thirteen
additional native cases aborted because libc returned an incomplete capture;
the byte API fails closed, with explicit regressions. Syntax diagnostics and
locale/input ownership are covered.

Fresh maintained isolated preparation under Node 26.15.0 and the CI compiler
passes build, lint/type checks and all 1,300 engine tests. Local commit
1d677216f9 was delivered separately as remote-main commit
9a4c68ddc126be7156c3414e3d251df4f1eea077, with matching package trees.
The delivery checkout was purged. Owning CI/publication 51703132618 is queued;
publication and exact downloaded-artifact verification are still pending.
Durable conditional-regex tests remain red at the parser rejection; no durable
runtime change or dependency pin has been made for this slice yet.

Regex engine publication 0.0.84 is verified. Owning CI 51703132618 succeeded;
registry gitHead is 9a4c68ddc126be7156c3414e3d251df4f1eea077 and the downloaded
54-file archive matches SHA-512
TaTPbSifqKS61VEaFpG7IYj8DC+xTme3foB0YteSUXQ6hB/txIYvy7Vi53wFILAi8eJNejpwvw99YxLpoTI63g==.
A fresh empty consumer installed that exact archive and passed 86 public-import
byte matching tests. The prior brace slice's root CI 51698283603 was cancelled;
its owning CI/publication remains successful. Durable grammar work now accepts
regex alternation and parenthesized operands with 22 passing recorded grammar
tests. The durable runtime and recovery tests still need implementation.

Durable regex execution now uses regex expansion fragments with retained quote
provenance, the published byte ERE engine, and an explicit capture-publication
phase. Format 82 records pending BASH_REMATCH writes. Matching and compilation
consume cumulative pattern work; signal handlers cannot replace the saved match.
GNU status-2 Boolean flow, global/local shadowing and export removal are covered.
The recorded tests include raw bytes, locales, arrays, positional joins, nested
parameter operations, function rendering/eval, pipelines and tightened budgets.

Local commit d58c3ad42e was delivered as remote-main commit
91c8c7980d13b32cce7ce2a4ba54c27972d99734. Fresh maintained isolated preparation and
selected-package Turbo under Node 26.15.0 passed build, lint/typechecks and all
987 tests. Four fresh-process checks passed: partial regex expansion, pending
capture publication, invalid UTF-8 captures, and pipeline-task capture recovery.
The delivery checkout was purged. Owning CI/publication 51704892184 is running;
exact published-artifact verification remains pending. The overall 96-hour task
remains active.

Regex core publication 0.0.109 is verified. Owning CI 51704892184 succeeded.
Registry gitHead matches 91c8c7980d13b32cce7ce2a4ba54c27972d99734; the downloaded
37-file archive matches SHA-512
iVT/zNqBfdNwQXPhXSyy+t7G45VurLCQlqfrHxAVORIGbM4F2LORKeIdv4IfwEg3/5CH7ln9VMr/sZtYyqM0zA==.
A fresh empty consumer with a new cache passed 79 public-import tests against
that exact artifact. Temporary regex evidence can now be purged.

Next validated gap: shopt/nocasematch is absent. Native recorded cases establish
that regex captures retain original bytes, literal/range shell matching folds
lowercase while POSIX upper/lower classes remain sensitive, and parameter
replacement folds but edge removal/case conversion do not. Scope inheritance,
shopt named queries, reusable listing, combined flags and errors are recorded.
New src/nocasematch.test.ts has failing-first fixtures; production implementation
has not started at this entry.

Nocasematch implementation now has checkpointed per-name shopt changes/queries,
reusable listing, named errors, supported set-option operations, saved setting in
all environments, and literal/range folding for shell patterns and replacements.
Format 83 adds the option cursor/settings. Signal, pipeline output, invalid
snapshot and budget fixtures pass. A broad local run passed 1,005 tests before
adding the last Unicode fixtures; one new Kelvin-sign regex fixture fails on the
currently installed regex engine 0.0.84 and must remain red until its prerequisite
is published and the exact pin is updated.

That fixture validated a byte-engine bug: GNU REG_ICASE canonicalizes to simple
uppercase, while the existing string API uses a different fold profile. Fixed
literal matching, bracket endpoints/classes and backreference register recovery
without changing the string API. Recorded 492 GNU cases plus raw-byte/profile
regressions. Fresh isolated build, lint/typechecks and 1,323 engine tests pass.
Local commit cd1dfef9d4 was delivered as remote-main
4867ddb7d854d563de8a0857e04f5df9a9e1f8d5. Owning CI/publication 51706707655 is
running. The delivery worktree and completed earlier regex artifacts were purged.

Regex engine 0.0.85 publication is verified: owning CI 51706707655 succeeded,
registry gitHead matches 4867ddb7d854d563de8a0857e04f5df9a9e1f8d5, and the
54-file downloaded archive matches SHA-512
iOqi4MU/hB97KpJlBl9XnLM1D9fIR7LIIPGNbmOdVF2KcNowqHomCEnh1OlUga4oWkL26Z5GPhgdQRQ3kf1OCA==.
A fresh consumer passed 109 byte API tests against that exact archive.
The durable package now pins 0.0.85. Local lint/typechecks and all 1,014 tests
pass, including the previous Kelvin-sign failure, arbitrary bytes, live run
pause/resume, and interrupted per-name listing. Final isolated durable checks
and fresh-process option recovery are next before delivery/publication.

Shell-option/nocasematch slice committed locally as c630f0e9c1 and verified on
remote main as 1e91c2e8bbf803bd803882f26b49217491717fc1. A concurrent push was
resolved by fetching/rebasing and retrying, without force. Fresh isolated build,
lint/typechecks and all 1,014 tests pass. Four fresh-process checks pass for a
pending option write, partial listing, pipeline isolation, and saved regex
captures. The delivery worktree was removed. Owning CI/publication 51707373255
is running; downloaded-artifact verification is pending.

Next investigation records nullglob, dotglob and nocaseglob. Native evidence:
nocaseglob folds only wildcard-containing path components; literal directory and
leaf components still require exact spelling. Dotglob allows bracket patterns to
select hidden names. Nullglob removes unmatched words from vectors/loops but
makes a redirection with zero targets ambiguous. Reference fixtures are in out;
no production implementation has started for this slice at this entry.

Shell-option core 0.0.110 publication is verified. Owning CI 51707373255 succeeded;
registry gitHead matches 1e91c2e8bbf803bd803882f26b49217491717fc1 and the 39-file
archive matches SHA-512
NjMFoxgvauJ1MFBkYj/W8Q1ZP+ICXhummGAuelCdl43eND6EjG1h+ZBa72Ps1NTszjQ2o6q9ffjdKFThpbt9Nw==.
A fresh consumer passed the released revision's public-import tests for matching,
shopt, regex recovery and pathname traversal. The overall 96-hour goal remains active.

Nullglob, dotglob and nocaseglob now have saved per-scope settings and traversal
selections. Format 84 adds all three booleans to environments and glob frames.
Unmatched patterns disappear only under nullglob, wildcard components fold only
under nocaseglob, and dotglob permits hidden entries while retaining the normal
exclusion of dot/dot-dot entries. Signal handlers do not change options already
selected by an active traversal. Recorded native fixtures and raw-byte, scope,
substitution-count and malformed-snapshot tests pass. Local lint/typechecks and
all 1,027 tests pass; final isolated verification is next.

Pathname options committed locally as e5b20208bb and verified on remote main as
8a402e06becb38d1c2f92bbb1584f8c2dfae83c7. Fresh isolated build, lint/typechecks and
all 1,027 tests pass. Three fresh-process checks passed for pre-read option
selection, retained directory results across namespace changes, and pipeline
isolation. The delivery worktree was purged. Owning CI/publication 51708256019
is running; exact artifact verification is still pending.

Next recorded gap: globskipdots is always enabled. Added failing fixtures for
explicit dot patterns, escaped dots, trailing directory slashes, dotglob
interaction, and missing parents. Disabling globskipdots must allow dot/dot-dot
only when the component begins with a literal dot; dotglob alone must not admit
them. The filesystem iterator omits those implicit entries, so the glob matcher
must account for them only after successful directory reads.

Globskipdots implementation now preserves the option in every environment and
selected glob frame (format 85), includes implicit dot entries only after a
successful directory read, and keeps their literal-dot matching requirement.
Failed lookups save walk progress instead of entering a matching phase with no
successful directory. Native dot/slash/escape fixtures plus signal-selection and
failed-lookup recovery regressions pass. Local lint/typechecks and all 1,035
tests pass. The previous pathname-options release 0.0.111 has succeeded in CI;
its downloaded artifact is currently being verified.

Pathname-options publication 0.0.111 is verified. Owning CI 51708256019 succeeded;
registry gitHead matches 8a402e06becb38d1c2f92bbb1584f8c2dfae83c7 and the 39-file
archive matches SHA-512
M/dkyi5VUKzrl2b9ziLByBBEdBulV7eMkONnpr+S2tw4yyrTQFeuTfKoj2xv+ZAjMqD1ll1AmTHK0ns43S8RMg==.
A fresh consumer passed the released revision's public-import glob, option,
matching and recovery tests. Globskipdots is committed locally as d0a41b1351;
its isolated delivery checkout is still being verified and has not been pushed.

Globskipdots delivery verified on remote main as
c7ab819bc7cb9103801aa599e9d8089179dd0347 after local d0a41b1351. Isolated build,
lint/typechecks and all 1,035 tests passed, plus three fresh-process checks.
Owning CI 51708948068 succeeded and published 0.0.112. Registry gitHead matches;
the downloaded 39-file archive matches SHA-512
Wzd08maGZINg9ZOCO6UvS47Y+CtBTFn5UFg8XBK03LqotoTC0/1gDQ8fDHZWn7SvUn3KusznlDlHcG6pfxk9Zw==.
Fresh consumer public-import tests pass. Delivery worktree removed.

Failglob native investigation is recorded across root input units, functions,
eval/source readers, signal/EXIT traps, subshells and pipelines. 38 recorded
fixtures are now failing before implementation. Recovery must discard through
the current reader's next newline; child scopes abort entirely, and errexit
exits unless suppressed at an eval/source invocation.

Failglob implementation now saves per-scope selection and an explicit
before-glob-error boundary (format 86). Discard unwinds to the active input
reader, skips semicolon siblings through its next newline, and preserves local
and descriptor cleanup. Child scopes exit; eval/source ignore-errexit rules
respect trap boundaries. Recorded EXIT status and signal/eval cases exposed
and fixed validation and suppression bugs. 58 native fixtures and 7 recovery
checks pass, including raw bytes, changed namespaces/options, no substitution
replay, blocked streaming writers, retained redirects and malformed snapshots.
Local lint/typechecks and all 1,100 package tests pass. Isolated build and
fresh-process verification are next before delivery.

Failglob committed locally as 6d45751fee and verified on remote main as
2a47eda090. Fresh isolated build, lint/typechecks and all 1,100 tests passed.
Five fresh-process checks passed: saved unmatched result after namespace change,
function-local cleanup, pipeline stage status, eval input discard and EXIT trap
status replacement. The delivery worktree was removed; owning publication is
being monitored.

Next investigation: globstar recursive pathname expansion. Native fixtures show
that only an exact unquoted ** component recurses; *** does not. Recursive
traversal itself does not follow symlink directories, but a subsequent wildcard
can visit symlinks when ** follows a nonempty prefix. Adjacent recursive
components, empty matches, trailing slashes and symlink suffixes have additional
Bash behavior; these need recorded fixtures before implementing traversal state.
No globstar implementation or failing package test has been added yet.

Failglob publication 0.0.113 is verified. Owning CI 51710577722 succeeded;
registry gitHead matches 2a47eda0904dc56fd99fcb88fb583ea28dc5a7b3 and the
39-file archive matches sha512-lwbk13BF80XmPOV08Cotfrf2zUQpm0kMPvbf/vwMmBxe/uY4uaS1ztg+j8jG/NtfOly10wILiba+WB6MsruHHA==.
A fresh consumer passed 92 public-import tests for failglob, shell options
and pathname recovery. The overall 96-hour goal remains active.

Globstar now has saved shell/selected traversal settings and recursive inspect/read
routes (format 87). Recursive entries are lstat'ed before descending, adjacent
** components collapse into one walk, and distinct recursive routes retain
duplicate results. Native fixtures capture prefix-dependent symlink suffix
behavior, redundant separators, empty matches, directory suffixes and dot options.
84 native fixtures and 5 recovery checks pass. Local lint/typechecks and all
1,189 package tests pass. Isolated and fresh-process verification are next.

Globstar committed locally as 1f82152fe8 and verified on remote main as
19db532b4c16dc56b278d6c2e6d7a606dbebbe90. Fresh isolated build, lint/typechecks
and all 1,189 tests passed. Four fresh-process checks passed for retained
listings, saved inspection routes, pipeline option isolation and duplicate
recursive paths. Delivery worktree removed. Owning CI 51712070350 is running.

Next validated gap: an unavailable opendir/readdir currently rejects execution.
Native permission fixtures and a manual libc readdir fault probe show that
opendir denial makes the directory unmatched; a later unavailable read retains
successful entries and allows globstar's empty-directory branch. Implicit dot
entries require at least one successful directory page. Seventeen package fixtures confirm 16 failures against published 0.0.114
before this correction. Cleanup errors must remain fatal and preserve
the primary error when both reading and cleanup fail.

Globstar publication 0.0.114 is verified. Owning CI 51712070350 succeeded;
registry gitHead matches 19db532b4c16dc56b278d6c2e6d7a606dbebbe90, and the
39-file archive matches SHA-512
oxn9R0fIynFg22deWZULX/e62W3vAf7i48DY7Ii67V23dpx8677fKwdE7qDJJeVjbKWA9nHV7raWu9lVHK71Ag==.
A fresh consumer passed 116 released public-import tests.

Directory enumeration now owns its open/read/release stages in the durable core
so unavailable reads cannot be confused with cleanup failures. Format 88 saves
whether a page succeeded, preserving implicit-dot and globstar zero-level
behavior. Prior directory ownership/error guarantees, cumulative quotas, page
validation and constant-memory cookie-cycle detection remain enforced. Native
permission/read-fault fixtures plus malformed pages, cross-realm byte names,
cancellation, error precedence and saved-denial tests pass (39 focused tests).
Full and isolated verification are next.

Directory-read recovery now passes local lint/typechecks and all 1,228 tests.
The separate installed 0.0.114 check reproduces the old unavailable-directory
behavior failures without using local implementation imports. Final isolated
and fresh-process checks are next.

Unavailable-directory correction committed locally as a92784f9bf and verified on
remote main as 7e2844861230cf0b05b2ba713fcaee19497bdecc. Fresh isolated build,
lint/typechecks and all 1,228 tests pass. Four fresh-process checks passed for
denied opens, failed first reads, retained partial listings and failglob after
access changes. Delivery worktree removed; owning CI 51713611642 is running.

Next native investigation: noclobber. Recorded ordinary/exclusive output, forced
>|, append, combined output, regular/dangling/looping symlinks, directories,
/dev/null, child scope isolation and option queries. An inspected nonregular
target must be opened by retained inode rather than re-resolving its pathname
with truncation enabled. SafeFS root-relative open requires a directory root,
so it cannot itself open a retained character inode. Fifteen native fixtures
are being added before implementation.

Directory recovery publication 0.0.115 is verified: owning CI 51713611642
succeeded, registry gitHead matches 7e2844861230cf0b05b2ba713fcaee19497bdecc,
and its downloaded 39-file archive matches SHA-512
7LzL5VSVQnFjBGuuJPnZcfISc2RshD0FzeHfwWL04TWfJ0VJUJgmeGNqXdxAQgs+qSQ5bfL8MGAi001XuZq6ww==.

Noclobber now persists through environments and format 89 checkpoints, supports
set -C/-o and shopt -o, uses exclusive creation, and opens existing nonregular
outputs by retained inode without truncation. Forced >| and append retain their
semantics. Tests cover competing creation, alias replacement, device ownership,
option pause/restore, malformed saved options, metadata failure and cancellation.
Additional failing tests exposed swallowed cleanup failures in both exclusive
open and retained-device acquisition; those now fail execution without retrying
lookup or dispatch. All 1,254 package tests, lint/typechecks and build pass.
Isolated delivery and fresh-process checks are next.

Noclobber committed locally as 10968e2ab8 and verified on remote main as
9dda18bb92dea6eda6d88ebddd37603e0bf32255. Fresh isolated build, lint/typechecks
and all 1,254 tests passed with Node 22 and the .nvmrc Node 26.15.0 runtime.
Four fresh-process checks passed for newly occupied targets, child options,
forced replacement and append. Delivery checkout purged; owning publication
51715259923 is running.

Next gap: <> read/write redirections are rejected by the parser. Implement them
with retained read/write authority, no truncation, and a shared offset. Writes
must invalidate the descriptor's saved read-ahead without losing the consumed
position. Recorded native fixtures cover defaults, aliases, noclobber, creation,
symlinks, devices and function redirects before adding failing package tests.

Noclobber release 0.0.116 is verified: owning CI 51715259923 succeeded,
registry gitHead matches 9dda18bb92dea6eda6d88ebddd37603e0bf32255, and the
39-file archive matches SHA-512
4wjU5gmo25o04ZtMCbxqmJDNH8Dnz6GQM0fPIz2sUkXrUoAB3lMAx++8kn61DZSFJzn/wpfFLJbAS8ikhN7G9A==.
A fresh installed consumer passed all 26 focused public-import tests and four
fresh-process checks on Node 26.15.0.

Read/write redirections now pass 17 focused tests after 14 failed on the
unsupported parser. Format 90 adds read/write descriptions, preserves consumed
positions and read-ahead, and invalidates unread bytes after a successful write.
The filesystem receives read/write access with nontruncating creation; descriptor
aliases share the same description. Native fixtures, retained inode replacement,
malformed state, competing creation, permission denial and partial writes in a
bounded streaming pipeline pass. Full package and isolated checks are pending.

Read/write redirects now pass all 1,272 tests, lint/typechecks and build. Two
old unsupported-operator assertions were updated because <> is now supported;
continued spelling has a positive recovery fixture. Two Node 26 fresh-process
checks pass before and after the write, with the host restoring memory contents
and explicitly rebinding retained file authority. Completed writes are not
repeated, saved read-ahead is respected, and subsequent reads start at the
post-write position. Isolated remote delivery is next.

Read/write redirects committed locally as abf1cd2d71 and verified on remote
main as 218979d220024d7b8d6b521b70f9f57c18834ac8. Fresh isolated Node 26 build,
lint/typechecks and all 1,272 tests pass, plus both fresh-process recovery
checks. Delivery worktree removed; owning publication 51716327840 is running.

Next native investigation: descriptor moves (n>&m- and n<&m-). They are not
ordinary duplication plus a scoped close: moving a source to itself is a no-op,
and an unsaved source stays closed after the command. A source changed earlier
by the same redirection list is restored normally. Bash recognizes a final dash
in the original word before expansion (including escaped dash), while a quoted
or expanded final dash does not select move semantics. Recorded lexical and
scope fixtures are in out; no move implementation or tests have been added yet.

Read/write publication 0.0.117 is verified: owning CI 51716327840 succeeded,
registry gitHead matches 218979d220024d7b8d6b521b70f9f57c18834ac8, and the
39-file archive matches SHA-512
iHvAovjoaCWYBZk0swGmLmzVYltFuoGRrFVtw63wn7QXoCFWIAsdIyNF0N/TV+e4oTrxcAdjXfDpvHCu69ZZdA==.
A fresh installed consumer passed all 18 public-import read/write tests and both
fresh-process checks. Consumer, tarball and completed qualification logs removed.

Descriptor-move investigation remains unimplemented. Additional native results:
- If the destination descriptor was already open, Bash also restores the moved
  source after the command. If the destination was closed and no earlier
  redirect in the same list saved the source, the source remains closed.
- Numeric same-source/destination duplication and moves succeed even when the
  descriptor is absent. Current core rejects that case; add a regression first.
- Final raw dash is removed before word expansion, including brace/glob/command
  substitution. A dash supplied by expansion or enclosed in final quotes does
  not select move semantics. Prefix quotes followed by raw dash do select it.
- With Bash 5.2, a moved word expanding to zero/multiple fields closes the
  destination; an explicit quoted empty prefix fails. Current-core general
  redirect cardinality checks need to distinguish this case.
- Bare leading dash after >&/<& is a lexer close token; : 4>&-foo closes 4 and
  leaves foo as an argument. A compound followed by that suffix instead gives
  a parse error. Do not infer this from expanded target bytes.
Current native fixtures are in out/durable-fd-move-native*.json. Read-only
reference files out/durable-bash-redir.c and out/durable-bash-make-cmd.c came from
https://github.com/gitGNU/gnu_bash; this older mirror helps locate behavior but
current native fixtures take precedence. No reference code was copied into the
package. Continue with failing package fixtures before implementation, retaining
AST frames and before-redirection boundaries. The standalone package is still
not connected to existing Safe Bash consumers.

Descriptor moves now have source-provenance metadata and per-redirection undo
history (format 91). An initial 70-case recorded matrix produced 47 failures
before implementation. The final matrix has 78 cases, including self-moves,
quoted/escaped/expanded operands, empty/multiple-field expansion, failed moves,
restoration to open destinations, persistent closes, and function display.
Five recovery tests exercise live pause/authority transfer and pathname changes,
malformed history, bounded streaming and early reader closure, signals against a
prepared source, and EXIT cleanup. A failed validation regression is corrected.
All 1,355 tests, lint/typechecks and build pass. An additional ad-hoc matrix of
242 native descriptor sequences matched at every restored boundary. No native
reference tool runs in package tests. Fresh-process and isolated checks are next.

Descriptor moves committed locally as 1ed6d21ed9 and verified on remote main as
9230c280d9fd2b8f4c7417835ac0fdc841118a46. Fresh isolated Node 26 build,
lint/typechecks and all 1,355 tests pass; four fresh-process checks preserve
prepared operands, moved bindings, persistent closes and saved-source restoration.
Delivery checkout removed; owning publication 51718262429 is running.

Next gap: >&word on descriptor 1 must redirect both output streams when the
expanded word is a filename. Numeric operands stay descriptor duplication;
move operands and other left-side descriptors do not select filename output.
Seventeen native fixtures are now package tests before implementation, covering
expanded filenames/numbers, quoting, noclobber, empty/overflow operands, devices,
failed paths and function redirections.

Output-word redirects now select descriptor duplication versus one shared output
file after expansion. The file operation installs both stream bindings inside
its existing redirection boundary; it opens/truncates once and keeps the usual
scope cleanup and noclobber behavior. Format 92 rejects older interpretation.
Seventeen native fixtures initially produced eight failures. All 20 focused
checks now pass, including live transfer after open with namespace replacement,
raw source/path/output bytes, and displaced endpoints in streaming pipelines.
All 1,375 package tests, lint/typechecks and build pass. Fresh-process checks
are now being run before isolated delivery.

Descriptor-move release 0.0.118 is verified: owning CI 51718262429 succeeded,
registry gitHead matches 9230c280d9fd2b8f4c7417835ac0fdc841118a46, and its
39-file archive matches SHA-512
9wC7zp5NsYt9DIVQdcQhycYpQT0j936YKHrOFLZAFYBEshYVKrS1dVgvXDHi6kmNXng7NPTP+BJIk+qRoaEXjg==.
A fresh installed consumer passed all 83 focused public-import tests and four
fresh-process checks on Node 26.15.0. Consumed evidence and consumer removed.

Both output-word fresh-process checks pass before/after the file acquisition,
with exact substitution/command counts, one truncation, shared output position,
and subsequent stdout/stderr restoration. Isolated delivery is next.

Output-word redirects committed locally as aac0377e3a and verified on remote
main as 1732e5fe28f1af3116c5254aeb13cfa31adf4735. Fresh isolated Node 26 build,
lint/typechecks and all 1,375 tests pass; both fresh-process checks pass.
Delivery worktree removed; owning publication 51719168177 is running.

Next ownership work is persistent descriptors ({name}>file and exec redirects).
Twenty native probes are saved in out/durable-variable-fd-native.json; no package
tests or implementation yet. Named opens allocate >=10 and persist by default;
local-variable cleanup does not close the allocated file. Child shells isolate
new descriptors. varredir_close closes at command-scope cleanup. Named closes
on an ordinary ':' are themselves scoped/undone, so they do not persistently
close an existing descriptor; exec is needed for that behavior. Failed opens do
not assign the variable. Reassigning a named descriptor leaves the previous
allocation open. Need further tests for allocation through nested scopes and
ownership cleanup, plus an explicit durable owner outside redirect frames.

Current resource model review: file/document descriptions are owned by redirect
frame.resources (or retained errexit cleanup), and snapshot validation requires
one owner. Pipeline children borrow inherited descriptors while their parent
join retains ownership; copied redirect frames clear resource lists. A named
persistent descriptor cannot simply remain in the fds table while its redirect
frame releases the file. Root/child scope exits need resumable release before
finished/leave boundaries, and aliases must not prematurely release the retained
handle. Persistent ownership also precedes background-job support. Keep the full
package objective; unimplemented syntax currently includes background jobs,
process substitution, select/coproc/time, named persistent descriptors, and
several shell options/variable attributes. No claim of complete Bash coverage.

Persistent ownership must also cover escaping aliases: `{ : {saved}>&3; }
3>file; emit X >&"$saved"` must keep the original file alive after its opening
redirect scope ends. Merely retaining the fd number, or leaving ownership only
in frame.resources, would close the backing handle too early. Conversely,
repeated open/close must release unreachable handles promptly rather than defer
all release until script end. Include temporary overrides, child scopes, signal
handlers during pipeline joins, and malformed ownership/reference data in the
next design/test slice. Published Contracts already exposes CommandContext.argv0,
so exec -a can use the existing contract when exec is implemented.

Further persistent/exec native probes are saved in
out/durable-persistent-fd-native.json. They validate escaping named aliases,
permanent exec closes, nested temporary overrides, and child isolation. Exec
option errors still retain its redirections; prefix assignments on exec without
a command do not alter shell variables. Successful exec skips EXIT handlers;
command-not-found exec runs EXIT and exits 127 unless shopt execfail is enabled.
The next implementation must honor these differences instead of treating exec
as ordinary exit or an ordinary registry command. No code added for this yet.

Output-word release 0.0.119 is verified: owning CI 51719168177 succeeded,
registry gitHead matches 1732e5fe28f1af3116c5254aeb13cfa31adf4735, and the
39-file archive matches SHA-512
uQURXmNX86G5Qf5PfpmamM2uXkItJVEHpTNksqVRxjNIQjKNtmcsb9lIOkYHUZ/oh2Lm533HCPuh8Evp4tu/Tg==.
A fresh installed consumer passed all 20 focused public-import tests and both
fresh-process checks on Node 26.15.0. Consumer, archive and consumed logs removed.

Validated current-core named-descriptor failure (not merely unsupported parsing):
`: {fd}>file; record "${fd-unset}"` returns 0, records `unset`, and truncates
`file`. The parser treats `{fd}` as an ordinary argument plus `>file`. The native
reference assigns fd 10 and retains it. Start the next test-first ownership
slice with this concrete failing behavior. Whitespace/quoted literal `{fd}` must
remain an ordinary argument; only the adjacent unquoted descriptor form binds.
The full 96-hour goal is still active and far from the end of its work window.


Persistent descriptor implementation now covers named scalar/indexed/associative
opens, duplicates, moves, closes, input, read/write and here-document handles.
81 recorded Bash fixtures restore at every boundary, including temporary backup
fd allocation, byte/quoting distinctions, array subscript effects, invalid
destinations and EXIT on a later redirection failure. Explicit descriptor undo
entries replace changed-number sets. Resources can outlive an opening redirect
frame through live descriptor tables and saved scopes; a global retained owner
releases them at resumable before-close boundaries when no references remain.
Errexit cleanup uses those same owners instead of another resource list.

Six focused recovery tests pass: array subscript pause after acquisition and
rename/replacement; final close exactly once; malformed owner/closing validation;
prompt release after repeated subshell scopes; pipeline borrowing while a parent
signal closes its last alias; and streaming named pipe aliases with SIGPIPE.
All prior tests plus 81 recorded fixtures pass (1,456), and the six additional
recovery tests pass separately. A pipeline backup-alias regression was caught by
the maintained EOF tests and fixed before delivery. Snapshot format is now 93.
Exec remains next; the 96-hour full-package goal is active.


Named descriptors committed locally as a2f4e6afda and verified on remote main as
c3f211a476ae165277536fca067b62d40901ef84. Fresh isolated Node 26.15.0 build,
lint/typechecks and all 1,462 tests passed. Three fresh-process checks passed:
before acquisition, after first write with host-rebound retained file resources,
and final before-close cleanup. The isolated delivery checkout was removed.

Owning CI 51722260740 succeeded and published 0.0.120. Downloaded archive has
41 files (runtime/declarations/readme/license, no tests) and verified SHA-512
Rancvwbj7rAS6VTLhlh6loLMttNDzC6K9avCdtkxUX4GP/zdj/iBTMqmUm4gAtCZjB3tvnZ1jTc9zzQMt13icg==.
Registry gitHead matches the verified remote commit. A fresh installed consumer
passed all 87 focused public-import tests and all three fresh-process checks.
Consumed tarball, consumer, reference source copies and logs were removed.

Next task is exec. Added src/exec.test.ts (uncommitted, intentionally red): 15
recorded persistent-redirection/replacement fixtures, 14 failing against the
current implementation. No exec implementation yet. Native options evidence is
retained in out/durable-exec-options-native.json. -c clears exported and prefix
environment, -a supports attached arguments and repeated last-wins selection,
-l prepends a dash to selected argv0, -- ends option parsing, and lone - is an
executable name. --help prints help, returns 2, and continues. Missing -a argument
returns 2 and continues. All keep exec's already-applied redirections.

Implementation notes for next slice: preserve outer temporary redirect undo;
commit only the exec wrapper's redirections and close its temporary backup fd
aliases. Existing global retained owners will then keep permanent file aliases
alive. Functions called exec still take shell-function precedence; the command
selected by exec must bypass shell functions/builtins and use CommandRegistry.
Contracts has argv0 on CommandContext, and CommandResult.launchFailure is already
preserved by Invocation. Distinguish launch failure from a successfully launched
command returning 126/127; only the former triggers execfail/EXIT failure rules.
Successful replacement skips EXIT traps and remaining shell frames; failed
launch runs EXIT unless execfail allows continuation. Live/recovered invocation
contexts and cleanup must retain the replacement intent and argv0 across pause.
The full 96-hour objective remains active (ends 2026-12-28 04:51:24 UTC).


Exec implementation (pending delivery) now keeps permanent redirects, handles
-c/-l/-a and option errors, emits before-exec, and snapshots replacement intent
with invocation arguments and launch-time traps. The invocation context omits
all temporary redirection backup fd numbers. Closing unused pipe endpoints is
checkpointable both when committing exec redirects and before replacement
launch. Outer temporary undo and persistent named descriptors retain ownership.
Snapshot format is 94. Original 15 recorded fixtures were red (14 failures)
before implementation; added options, recovery, signals and lifecycle tests.

A crucial native distinction was verified before finalizing cleanup: failed
bare-name lookup runs EXIT; an executable launch attempt that fails skips EXIT
unless execfail lets the parent shell continue. Direct pathname lookup failure
is treated as a launch failure. Subshells/stages exit even with execfail; launch
failure there skips EXIT, bare-name lookup failure runs it. This corrected an
initial test assumption that every launchFailure should invoke EXIT. It also
makes releasing close-on-exec pipe backups correct for the replacing stage.
The nested-redirect EOF regression and the opposing bare-name-lookup EXIT access
to the saved backup descriptor are both covered. Native evidence is temporarily
in out/durable-exec-pipe-native.json and out/durable-exec-options-native.json.

Live recovery tests cover before-exec with a replaced pathname, pending write
reconciliation with argv0/environment and no replay, corrupt replacement state,
latest traps after a prelaunch signal, terminated replacements, streaming
produce/head, repeated permanent file closes, and precise command quotas.
The Contracts argv0 interface accepts Unicode strings only; arbitrary-byte
argv0 requires a future contract capability, not lossy conversion. Other byte
arguments continue through CommandArguments. Full shell/background jobs and the
96-hour objective remain active; no claim of completion.


Exec committed locally as 51ed722560 and verified on remote main as
3d4ee1f620c8953b70b6d489abcbd94c54f82391. Fresh isolated Node 26.15.0
build, lint/typechecks and all 1,533 tests passed. Four actual fresh-process
checks passed at before-exec, before-invocation, pending stdout write with
explicit recovery, and after-command with zero replay of the replacement.
The delivery checkout was removed.

Owning CI 51725535847 succeeded and published 0.0.121. The downloaded archive
has 43 runtime/declaration/readme/license files, matching registry gitHead and
SHA-512 fwPVGryZky9t9n8ESQoALmliBKObpLrwwoyF2Wxh7DX0QGfP7WC3aliFayiFao5jzcCGlIdAUtvicW5464y/pg==.
A fresh installed consumer passed all 71 focused exec tests and the same four
process-restart checks. Consumed artifacts and logs were removed.

Next increment: checkpoint set's individual option and positional changes.
23 initial tests had 19 failures; recorded Bash results establish that an
invalid short flag rejects the entire option invocation without mutations,
whereas an invalid -o name preserves earlier changes. Added listing and
write-error ordering fixtures before implementation. A failed listing's
status and diagnostic are replaced by later successful option/positional
operations, including lone + or -. Empty -o operands remain positional
arguments after triggering a listing. Full option behavior beyond the
currently implemented flags and the 96-hour goal remain active.

Set now uses a serializable action cursor for each option/listing row and the
final positional replacement. Added before-positional-assignment; shell-option
events are shared with shopt. Snapshot format is 95. Recorded tests cover
prevalidation of short flags, partial -o-name errors, lone +/-/--, empty names,
combined flags, listing ordering, and delayed stdout errors. A listing only
reports implemented options; unsupported Bash option behaviors are not faked.
Seven recovery tests cover signal changes, saved expanded arguments, bounded
pipeline writes/SIGPIPE, live pauses, persistent quotas, forged actions and byte
arguments. Focused tests pass; broad verification and delivery are pending.

Set committed locally as 0d5a2ae40a and verified on remote main as
98dddf81949c016148efd684039f7c523c211657. Fresh isolated Node 26.15.0
build, lint/typechecks, all 1,582 tests and three fresh-process checks passed.
The owning CI 51726947242 succeeded and published 0.0.122. Downloaded archive
has 45 runtime/declaration/readme/license files, correct gitHead and SHA-512
E65QQK+/ZE4dx3DUFU9lqsXpB7qb8tTmxvKsdTtI0ZjwfQRgmbr/u5jpJR4/plrANC9HDDWafqaLW3HzTSTfGA==.
A fresh consumer passed all 54 focused set tests and the three fresh-process
checks. Delivery checkout and consumed verification artifacts were removed.

Physical directory option increment: 16 recorded Bash fixtures failed before
implementation. The option now propagates through saved/child environments,
set/shopt, and cd/pushd/popd; snapshot format is 96. Native evidence showed
physical CDPATH and cd-minus printing must retain the selected path spelling,
including relative prefixes, dots and repeated slashes, while PWD becomes
physical. Twenty recorded fixtures pass, plus three recovery tests for pipeline
isolation, signal changes before cd, and snapshot validation. Broad verification
and delivery are pending. Full shell coverage and the 96-hour goal remain active.

Physical directory mode committed locally as 6a1c4c90b1 and verified on remote
main as ad6ebe6dcd135bf66e4d371cfc6f0dc44947e34f. Fresh isolated Node 26.15.0
build, lint/typechecks and all 1,605 tests passed. Three fresh-process checks
passed: pending option, pending cd against a changed symlink, and completed cd
without rechecking filesystem access. Owning CI 51727802242 succeeded and published 0.0.123.

Next investigation: allexport (-a). Thirty native probes are retained in
out/durable-allexport-native.json; they are evidence for the next test-first
increment, not maintained tests. Scalars assigned by plain assignment, read,
for, arithmetic, parameter defaults and named-fd opens become exported. Explicit
indexed/associative element and compound-array writes do not newly add export;
scalar assignment to an existing array does. Existing export flags survive array
conversion and read -a. Bare global declare creates an exported unset variable;
bare local/declare-in-function does not, but local assignment does. export -n
assignment clears export after the write, while declare/local +x assignment
under -a ends exported. Temporary prefix assignments restore prior export flags.
Crucially, function definitions under -a also become exported (native export -pf
confirms it); implement exported-function state/command environment and its
explicit export/declare behavior as part of this work instead of silently
limiting -a to scalars. Inspect existing function display/source paths and
Contracts environment transport before selecting the representation. No
allexport code or maintained tests have been added yet. Full goal is active.

Existing aggregate reference confirms exported functions use BASH_FUNC_<name>%%
environment entries (runtime.ts exportedEnvironment), and its child-runtime
transfer only admits bodies already known to the parent when the matching env
text survives. Do not add arbitrary environment-function imports. Durable
formatFunction currently renders a name-prefixed display definition; export
serialization needs the body form without the name/trailing newline while
retaining bytes, here-documents and function-body redirections. Relevant durable
paths are function installation near machine.ts:2597, unset function removal,
export frames, declaration function listing, invocation environment preparation,
and environment cloning/restoration. Existing declare function attributes
explicitly reject x; export currently accepts only n/p. This is the necessary
foundation for allexport rather than an unrelated extra API.

Physical-mode publication verified: registry gitHead matches
ad6ebe6dcd135bf66e4d371cfc6f0dc44947e34f; downloaded SHA-512 is
4TvGJ29Qz0whYzIr1ZODHo0jwGzAaQP6+6VffUqWPr2L4RoWGxBJqqCoQfmMt9yD2FDGnpUp82Zaip1cS3Zvjw==.
The archive has 45 runtime/declaration/readme/license files. A fresh consumer
passed all 23 focused public-import tests and the three fresh-process checks.
The delivery checkout, archive, consumer and consumed physical-mode logs were
removed. Only out/durable-allexport-native.json remains as needed evidence for
the next implementation. This progress receipt is pending the next atomic
commit. The full 96-hour objective is active; do not mark it complete.

Function-export implementation is in progress (uncommitted). Twenty-five
recorded export/declare/listing fixtures and fifteen recorded environment-body
fixtures were red before implementation and now pass. Snapshot format is 97;
exportedFunctions is validated alongside each environment's function table.
Export/declare operand cursors checkpoint flag changes and listings; unsetting
a function clears its flag and redefinition preserves it. The existing function
renderer produces native compact environment bodies without dropping bytes,
here-documents or redirects. Prepared invocations capture exported bodies and
exec -c omits them. No arbitrary environment function import is added. Ten
recovery tests pass for signals, body retention, streaming/SIGPIPE, pending-write
reconciliation, byte transport, dynamic eval sources, validation, budgets and
explicit re-evaluation of transferred bodies. The first broad run passed 1,644
of 1,645 tests; its sole failure was the old exported-functions-unsupported
expectation, now replaced with missing-function failure semantics. Final broad
verification, fresh-process tests and delivery are pending. Allexport remains
the following implementation after this function-export foundation.

Final local function-export verification passed: all 1,655 maintained tests,
lint/source and test typechecks, and build. Four fresh-process checks passed
before the export flag change, before invocation, at a pending stdout write
with explicit recovery, and after completed command output with no replay.
Isolated delivery checks and publication verification follow.

Function export delivered: local ce70bb14f0 became remote main
102c304ec49e29968bf4270795d7aaa773158897. Isolated Node 26 Turbo build/lint/test
passed all 1,655 tests, and four fresh-process checks passed. Owning CI
51730069033 succeeded and published 0.0.124. The exact downloaded archive
matched registry gitHead and SHA-512
GIKrAZXZ7oSMf6+FIdoQYNl3cpo+50EtiGe/QGpwtPqaY0hz4zaAjPB2MyA+Vy/5rztGIwll+CKsnXT52AWLZw==;
45 runtime/declaration/readme/license files, no tests. Fresh installed consumer:
50 focused tests and four fresh-process checks passed.

Uninterrupted execution then exposed shared exportedFunctions arrays in child
subshell/substitution scopes, masked by restoring at every boundary. A new
regression failed concretely; cloning the flags on child entry fixed it. Local
1c66988535 became verified remote main
b16d676dab36831be99e7f916ca80f7c3ba2a1fe. All 1,656 tests, lint/types/build and
four fresh-process checks passed locally and in isolated delivery. Owning CI
51730691796 succeeded and published 0.0.125. Its downloaded 45-file archive
matched registry gitHead and SHA-512
bJQ3Fa2m8qtFzqErqgRj061kYLUpaTY5TzxvubkCjiXVF8BRbfsy9abI5ntbqx2cZC6Cgv+AL/4EbxPmrBHlLw==.
Fresh installed consumer: all 51 focused tests plus four fresh-process checks
passed. Consumed function-export/scope delivery worktrees and evidence are removed.

Allexport implementation is locally verified, awaiting isolated delivery.
Snapshot format 98 adds the option in all root/child/saved environments. Seventy-nine
recorded Bash fixtures were red before implementation; each now passes both
uninterrupted and restored execution. Scalar writes, new global declarations,
function definitions, read/for, parameter defaults, arithmetic scalars, named
scalar descriptors and directory bindings add exports. Explicit array writes
preserve existing flags without adding them. Bare/local/global declarations,
+x assignments, temporary prefixes and sequential assignment attribute visibility
match the recorded native distinctions. Missing previous PWD now creates an
unset OLDPWD binding instead of deleting it, matching native behavior both with
and without -a. Eight recovery tests cover streaming scopes, signals, operand
cursors, retained invocation environments, source/eval/hidden globals, bytes with
explicit pending-write recovery, validation and retained quotas. All 1,743 tests,
lint/source and test typechecks, and build pass. Five fresh-process checks pass
before option installation, before hidden global assignment, before invocation,
at pending stdout reconciliation and after completed output without replay.
Full compatibility and the 96-hour objective remain in progress.

Allexport delivery verified: local 9a227e1314 became remote main
c817bf7fa4c5eef51bb96ab89f5e05a835e83f95. The isolated Node 26 Turbo checks
passed all 1,743 tests, lint/types/build, and five fresh-process recovery checks.
Owning CI 51731593062 succeeded and published 0.0.126. Downloaded registry
artifact gitHead matched; 45 runtime/declaration/readme/license files, SHA-512
ZnZM9eIaC057mZd2ndf7dCJbSqAsom/h6utGh54cXBZrgSriL0OGVdIDLRo7r5NYtQmlHaF7LMe3VCtuVzX61A==.
All 87 installed public-import tests and five fresh-process checks passed.
Consumed allexport worktree, archive, consumer and evidence were removed.

Function-local set-option saves are locally verified, awaiting delivery.
Snapshot format 99 retains localOptions on call/subshell/substitution/pipeline
frames, with exact option-key/value and owning-scope validation. local - captures
current set options at its declaration boundary; a repeated local - replaces
that save. Normal function return restores it; abnormal shell exit retains active
options for EXIT, including errexit cleanup after call frames unwind. Eval/source
share the function's save; child scopes inherit and isolate it. Named declaration
inspection prints declare -- -, while list-all inspection prints local -;
ordinary variable/attribute listings retain native filtering. The native unset -v
invalid-identifier diagnostic was reproduced and corrected during dash-binding
checks. Fifty-four recorded fixtures pass both uninterrupted and restored runs;
eight recovery tests cover signals, return no-replay, source/eval, concurrent
pipeline saves, EXIT timing, root/child validation, live pause and cumulative
quotas. All 1,805 maintained tests, lint/source/test typechecks, and build pass.
Four fresh-process checks pass before capture, before invocation, at a pending
command write with explicit recovery, and before function return.

Next concrete correction: option predicates. Ad hoc native and durable checks
confirm [[ -o allexport ]] after set -a and [[ -o physical ]] after set -P return
native 0 but durable 1. machine.ts #conditional still has an older hard-coded
six-option map. Replace it with lookup through maintained setOptionNames and
current task state, with failing maintained tests first (including option names
that resemble inherited object keys, signals before predicate evaluation, and
restored local option saves). Evidence retained in
out/durable-option-predicates-native.json and out/durable-option-predicates-repro.log.
No predicate implementation or maintained tests have been changed yet.
Full-shell work and the 96-hour objective remain active.

Local-option delivery verified: local 81db19b621 became remote main
fa743f95d913823d35aebd5bfeb36f863ff8fa2c. Isolated Node 26 Turbo checks passed
all 1,805 tests, lint/types/build; four fresh-process checks passed. Owning CI
51733006037 succeeded and published 0.0.127. The downloaded 45-file archive
matched gitHead and SHA-512
PFNqxWUHG3SEstuA9iiI2rHurVVkIfk01WY4fiH1c5/LUi9jYbf6CLMGD2Wlg0nfN3Kpx7wcv4Y8hX2vElyZJA==.
All 62 installed public-import tests and four fresh-process checks passed.

Option predicate correction delivered: five failing tests confirmed stale lookup
for allexport/physical and signal changes. Lookup now derives from setOptionNames;
unknown names, shopt-only names and object prototype names remain false. Local
0c8b7d5622 became verified remote main f335be32220b488f927099cef63ba7d00b4ede10.
All 1,811 local and isolated tests, lint/types/build passed. Owning CI 51733320636
succeeded and published 0.0.128. Downloaded archive: 45 files, exact gitHead,
SHA-512 EEEQzOf7XWv2obShSv40OK1HwIZTdmhjUSMFSrk3KVdzcp+fuyTzAbLM9WTmX0WwWDX/KxARTDg63Di4yh98lA==.
All six installed public-import tests passed. Consumed local-options and
option-predicate delivery worktrees and evidence are removed.

inherit_errexit implementation is locally verified, awaiting isolated delivery.
Twenty-two recorded Bash fixtures (21 initially failing) pass both uninterrupted
and restored execution. Snapshot format 100 includes inherit_errexit in every
environment and local-option save. localOptionNames explicitly includes this
shopt flag: native Bash restores it through local -, unlike the other currently
implemented shopt flags. Substitution entry reads current inheritance and errexit
settings after a pending signal; changing inheritance inside an entered scope
does not change its active errexit, but controls nested substitutions. Six recovery
tests pass for entry/inner signals, concurrent stage isolation, explicit pending
write reconciliation without relaunch or later effects, nested EXIT statuses and
captures, and environment/child/local-option validation. Parent assignment admission
occurs after its substitution, so the recovery quota test correctly allows one
additional command for that enclosing assignment. All 1,839 tests, lint/source/test
typechecks and build pass. Five actual fresh-process checks pass before the option,
before substitution entry, before invocation, at pending output reconciliation,
and after the failed command has completed. README removes stale function-export
and PWD-export statements and documents inherited errexit.

Further native audit retained in out/durable-local-option-shopt-native.json:
expand_aliases, interactive_comments, shift_verbose and sourcepath also participate
in local - saves when those features are added. The audit's login_shell and
restricted_shell rows are read-only-setting observations, not proof of save/restore.
All currently implemented ordinary shopt flags except inherit_errexit were tested
and retain their changes after function return. Keep that distinction when expanding
localOptionNames. Full shell compatibility, background jobs/process substitution,
remaining builtins/attributes/options, and the 96-hour objective remain unfinished.

Inherited-errexit delivery verified: local 457ecc128d became remote main
ee025c4ad5eeca05cd4aafb15bee1c5b1fd0e0fa. Isolated Node 26 Turbo checks passed
all 1,839 tests, lint/types/build; five fresh-process checks passed. Owning CI
51734696296 succeeded and published 0.0.129. Downloaded archive: 45 files,
exact gitHead, sha512-1/ZM/6/B2B+POFcaT+rrfsazS8vLJ9kvT8zQRgwmoyMaZeT7kF3mh+2PxPeCHGqObuW5ynVae3lWUULUd3DEuQ==.
All 28 installed public-import tests and five fresh-process checks passed.
Consumed delivery checkout and inherited-errexit archive/consumer/evidence removed.

Background jobs are the active implementation. Thirteen recorded native fixtures
failed before changes (parser rejects &, wait absent). The local work in progress
adds explicit background-start/background AST frames, environment-owned job
receipts, inherited $!, empty async stdin, cooperative scheduler tasks and wait
operand progress. Foreground pipeline joins must retain pipes inherited by async
descendants. This increment is not delivered or considered complete; it needs
full recovery validation, controlled streaming/lifecycle tests, all wait options
and job selectors, capture EOF handling, and regression checks before delivery.

Background execution and wait are locally verified, awaiting isolated delivery.
Snapshot format 101 adds explicit background-start/background frames, per-shell
job receipts and lastBackground, shared task admission, retained pipeline owners,
and captured-output lifetime tracking. The scheduler drains async descendants
before public settlement while preserving foreground exit status, and accepts
host signals for live descendants after foreground completion. Command substitution
waits for actual inherited capture writers; redirected descendants can outlive it.
Whole-list redirections release replaced endpoints; temporary redirections inside
async AND/OR lists restore them for subsequent commands. Sequential buffering is
not used: two-byte pipe tests cover nested descendants and early-reader EPIPE.

wait supports numeric operands, repeated retained status, bare all-child waits,
-n with operand filters, -f, -p scalar/array destinations, job numbers, current/
previous job, command prefixes and substring selectors, and ambiguous diagnostics.
Caught signals interrupt pending waits with 128+signal without consuming the job.
Array -p destinations are evaluated only on publication; native comparisons proved
that clearing the variable name does not evaluate/unset an array element. Their
assignment diagnostic retains the waited status. Completed numeric receipts and
listed job selectors have separate lifetimes; maxJobs bounds retained receipts.
Source-bound job records and wait publication validation reject foreign ownership
and results for unfinished children before transferring live capabilities.

Native comparisons also established that direct async negation ignores its final
inversion while retaining conditional errexit suppression, including explicit exit/
return. Direct async function EXIT handlers retain function locals and redirections;
normal completion of multi-command async AND/OR lists does not run EXIT, whereas
explicit exits still do. Function rendering now shares its AST formatter with job
selector spelling; existing function formatting fixtures remain unchanged.

All 1,928 tests, lint/source/test typechecks, build and diff checks pass. Eighty-nine
focused background/wait tests include recorded native fixtures and recovery cases.
Seven actual fresh-process checks pass before fork, after creation, before invocation,
before pending output, after completed command, before wait and after foreground
exit while a child remains active. Evidence helper: out/durable-background-fresh.mjs.
No background increment is committed/pushed/published yet. Full shell compatibility,
process substitution, jobs/kill/job-control builtins and remaining options/attributes
remain ongoing; this is not completion of the package or 96-hour objective.

Background/wait delivery verified: local 98365be64c became remote main
26cd0d37fa83b57c75a2e330026d3d304f3a0a5e. Owning CI 51738407259 succeeded
and published 0.0.130. Isolated Node 26 Turbo build/lint/tests passed
all 1,928 tests and seven fresh-process recoveries. Downloaded archive: 47
runtime/declaration/readme/license files, exact gitHead and
sha512-OD8S6HkFaSgbmxCRDjfiO/S4z1lbXUCzBuexWCMkUtk6oWOQAOw/I57z6W/iDWtVZTmss0aQ/8wBr21RFsK3qQ==.
All 89 installed public-import tests and all seven fresh-process checks passed.
The delivery checkout has been removed; published evidence will be cleaned after
recording this receipt in the next commit. No consumer was hooked up.

Next active increment: numeric wait operands and byte-preserving option diagnostics.
Eighteen recorded native fixtures produced ten failing maintained tests. Ordinary
wait accepts a leading ASCII digit and trailing C whitespace, canonicalizes PID
diagnostics, and rejects malformed digit-leading or >2147483647 operands immediately
instead of processing later operands. Other invalid operands continue. Next wait
accepts signed and C-whitespace-padded numeric IDs, diagnosing unknown operands in
their original spelling. A separate invalid-UTF8 option test failed, followed by
two Unicode option tests proving Bash diagnoses only the first original byte.
Implementation is local, uncommitted, pending full checks and delivery. Native
jobs builtin and detailed retention audits are retained under out/durable-jobs-native.json
and the aggregate jobs SEMANTICS.md is read-only reference, including its documented
gaps; do not import or hook that Promise-based implementation into this package.

Numeric/byte wait parsing is locally verified: 21 maintained tests pass both
uninterrupted and restored runs; 13 initially failed (ten numeric, one invalid byte,
and two Unicode flags). The diagnostic emits the first original UTF-8 option byte,
matching native getopt behavior. All 1,949 package tests, lint/source/test typechecks,
build and diff checks pass. Background publication artifacts/evidence were removed;
out/durable-background-fresh.mjs is retained for isolated/installed checks.

Additional native audit: system Bash is 5.2.21. Nounset and parameter errors return
127 when run via bash -c (including eval), but 1 when the same script is supplied
on stdin; nested substitutions/subshells also return 1. The durable core's existing
status-1 behavior matches the stdin/script profile, so do not change it based only
on the -c probe. The missing-$! diagnostic still needs focused validation against
that profile. Evidence: out/durable-nounset-status-native.json and
out/durable-nounset-profile-native.json. No nounset source was edited.

Wait-operand delivery verified: local f164562c0b became remote main
84ea5c6a125f37259e94ec4042763fc847bc5e6c. Isolated Node 26 Turbo build/lint/tests
passed all 1,949 tests and seven fresh-process recoveries. Owning CI 51739298890
succeeded and published 0.0.131. Downloaded archive: 47 files, exact gitHead,
sha512-wF6iavjipN33UD6/b20JL6gIKMMpdWMwcyE3e/ho6wt5EijWneTxgHSXQ97fJVL/+rsyt1wqAGsuNnyfRudJlQ==.
All 21 installed public-import tests and seven fresh-process checks passed.

Last-background parameter correction is locally verified. Five failing tests
confirmed missing bare $! diagnostics, nounset incorrectly rejecting ${#!}, and
${!?} incorrectly parsed as a background parameter error instead of status
indirection. Ten recorded fixtures/recovery tests now pass, including a signal
that starts a job after the missing-parameter decision and forged-frame rejection.
All 1,959 tests, lint/source/test typechecks and build passed. Snapshot frame
validation preserves the selected diagnostic before a signal changes shell state.
This increment is awaiting isolated delivery; full-shell and 96-hour work continues.

Last-background delivery verified: local ed8ecc2b0e became remote main
7262759985831ac92521e87de903391086b5e7b7. Isolated Node 26 Turbo build/lint/tests
passed all 1,959 tests and seven fresh-process recoveries. Owning CI 51740146985
succeeded and published 0.0.132. Downloaded archive: 47 files, exact gitHead,
sha512-i9PTI96ScgHTzMADKRV2ETBm5s9YJ+izy5AQbnmjOaI4IuLwa8FiRPd9tsStMFb8jKS5V3WKg011FRFnd8670w==.
All ten installed public-import tests and seven fresh-process checks passed.
Consumed delivery checkouts and wait-operand/last-background evidence were removed.

Bare-wait retention correction is locally verified. Eight failing recorded/control
barrier tests confirmed that bare wait discarded an unconsumed last job that had
already finished before selection. Native Bash and reference jobs.c show selection
of running children one at a time; the final completed unconsumed job survives.
The interpreter now preserves this distinction, including a later child completing
while an earlier child is being waited for. A ninth failing test confirmed restore
accepted impossible multi-child bare-wait selection; validation now rejects it.
Ten added tests, including restored execution at every event, pass. All 1,969
package tests, lint/source/test typechecks, build and diff checks pass. Three
fresh-process checks pass before bare wait, after bare wait and before a later
numeric wait. README describes the precise receipt lifetime. This increment is
awaiting isolated delivery; full-shell and 96-hour work remain active.

Bare-wait retention delivery verified: local 9669fb6475 became remote main
d2c6880aa7ec58ff434eb03b33ed6a60833ea7eb. Isolated Node 26 Turbo build/lint/tests
passed all 1,969 tests and three fresh-process recoveries. Owning CI 51740865683
succeeded and published 0.0.133. Downloaded archive: 47 files, exact gitHead,
sha512-lYEJOu5hSP4e0U98WqIk5/rNB3uu0aox9uMT779YyTBA7s+RqMT3pz6dJIDH6r6zuOORpdIFsmi6U6BkIR6wMg==.
Ten installed public-import tests, seven background and three wait-retention
fresh-process checks passed. Consumed checkout/archive/evidence were removed.

Wait publication recovery is locally verified. Six failing tests proved that a
signal handler consuming the job table, entering a subshell/substitution, or
starting another child invalidated legitimate checkpoints for outer wait -p.
This also affected array destinations and waits inside background tasks. Format
102 saves the complete selected receipt in the wait frame. It no longer depends
on the current job-table scope or continued retention of a consumed receipt.
A separate failing test reproduced a crash when a trap consumed a previously
selected job; waiting now skips removed selections. Interrupted waits clear their
pending selection. Selected IDs have borrowed lifetime; completed results have
owned data. Snapshot validation rejects running-child results, invalid source
references, future completion counters, wrong statuses, and disagreements with
any retained authoritative job receipt. Validation tests reproduced the previous
acceptance of conflicting completion records before tightening those checks.
All 1,978 tests, lint/source/test typechecks and build pass. Four fresh-process
checks pass after clearing receipts, inside a signal subshell, after a signal
fork, and before array publication. Awaiting isolated delivery.

Further jobs-builtin investigation: out/durable-jobs-stdin-native.json corrects
the older -c audit. In the stdin/script profile completed jobs remain visible to
jobs; normal/long listing consumes their notification while jobs -p does not.
Do not copy the -c profile's automatic cleanup into this interpreter. Native
reference jobs.c and wait.def are retained only for ongoing job semantics work.
The full package and 96-hour objective remain unfinished and active.

Wait-publication recovery: local 52c283297c is verified on remote main as
31650bcd242f6f8ba2288dfeb66d2f240e71fb7d. Isolated Node 26 Turbo checks passed
all 1,978 tests, lint/types/build and four fresh-process recoveries. Owning CI
51741986594 is still running; publication and installed-archive checks remain
pending. The delivery checkout has been removed after push.

Shopt option diagnostics are locally verified. Seven failing tests confirmed
combined flags reported the entire argument, invalid UTF-8/Unicode flags lost
the first original byte, and invalid-option usage was absent. The parser now
reads flag bytes and emits the first offending byte plus usage, following the
existing wait diagnostic convention (without the repeated builtin usage prefix).
All 1,986 tests, lint/source/test typechecks and build passed. A ninth focused
test also passes for restoration during two-byte piped diagnostic output with
pipefail, preserving bytes and one reader invocation; lint/test typechecks were
rerun after adding it. Awaiting isolated delivery of these 1,987 tests.

Wait-publication delivery fully verified: owning CI 51741986594 succeeded and
published 0.0.134 from remote main 31650bcd242f6f8ba2288dfeb66d2f240e71fb7d.
Downloaded archive: 47 files, exact gitHead,
sha512-/ydD+fp2XctRdjbsocU2vQd90ozPJdnlEbh6SqF2KjBOido80MFVP8TozzqqHCxoKK/gxsdf48LaSmd4vE8K6w==.
All 15 installed publication/recovery tests, seven background fresh-process checks
and four publication fresh-process checks passed.

Shopt diagnostic delivery fully verified: local 0bb03197a6 became remote main
2f0703c5941e6ed497b7a0275657e85cb8558897. Isolated Node 26 Turbo checks passed
all 1,987 tests, lint/source/test typechecks and build. Owning CI 51742441183
succeeded and published 0.0.135. Downloaded archive: 47 files, exact gitHead,
sha512-DFzYYPATntdVgJ0dY3+BPtG+G44elUT3kuLVdXEw3Z5ZMkjJamkogd77r1IHUOGJmNbWtTPPdgb0UEVqazIN1g==.
All nine installed public-import tests and seven background fresh-process checks
passed. Consumed publication/shopt checkouts, archives and evidence were removed.
The generic artifact checker and background fresh-process helper remain useful
for upcoming job-control qualification.

Next concrete correction: job-selector visibility and notifications. The current
single jobs[].listed flag conflates availability to wait -n and presence in the
job table. Native stdin/script Bash retains a waited job for ordinary % selectors
until cleanup, whereas -c mode removes it earlier. A fresh stdout/status audit of
all wait.test.ts fixtures found one wrong-profile fixture: repeated wait %% with
printf between calls should yield 7 twice, not 7 then 127. Evidence is retained
in out/durable-wait-stdin-fixture-differences.json. No maintained fixture or source
has yet been changed for this correction.

Further concrete native results (out/durable-wait-previous-native.json,
out/durable-wait-job-lifecycle-native.json, out/durable-wait-notification-native.json):
- With one job, %- selects that job; the current .at(-2) lookup fails.
- Repeated ordinary %1/%%/%- waits retain the prior job in script mode, even
  across : or printf or a for loop. The -c outcomes differ.
- After an ordinary numeric wait, explicit wait -n on the same retained job
  returns 127 without a no-such-job diagnostic; the current code diagnoses it.
- jobs itself, an external process launch, or another background launch cleans
  notified dead jobs. Numeric receipts remain available afterwards.
- New background creation reuses the cleaned job number. The selector must not
  find an older retained numeric receipt with that reused number.
These distinctions need separate durable visibility/notification state rather
than just a %- fallback. Account for hosted command definitions versus intrinsic
shell builtins when defining the external-launch cleanup boundary.

Jobs builtin option evidence is in out/durable-jobs-options-native.json, including
last flag wins for -l/-p/-n and -r/-s, explicit operands ignoring state filters,
bare job numbers/prefixes, ambiguous diagnostics, long pipeline formatting and
-x ordering/unknown-spec behavior. Pipelines have distinct native first/last
process IDs; the durable runtime uses logical task IDs, so preserve and explain
the intended relationship before adding jobs -l/-p/-x. Do not substitute sequential
pipeline execution or discard stage state. Full-shell work and the 96-hour
objective remain active; no consumer has been hooked up.

Job visibility/notification correction is locally verified. Nine failing native
stdin/script fixtures confirmed early selector removal, missing %- fallback, and
spurious explicit wait -n diagnostics for already-waited but still-visible jobs.
The previously recorded -c repeated-%% fixture was corrected against stdin Bash.
Format 103 separates jobs[].listed from jobs[].notified. Ordinary waits mark a
receipt notified while retaining its selector; successful next-waits remove the
selector immediately. Numeric receipts persist. Launch cleanup removes notified
dead jobs from selectors before external commands (including missing-command
attempts), background creation, pipeline stages, subshells and substitutions.
The host-provided standard builtins echo/printf/true/false/pwd/test/[ retain
builtin cleanup behavior. Cleanup does not repeat for reconciled invocations.
New background jobs reuse freed numbers without selecting an older numeric receipt.

Twenty-four new tests cover the recorded cases and restoration before/after six
launch boundaries, invalid notification states, and live pause before command
execution. Existing pending-publication receipt tests retain source/consistency
checks with the new notified state. All 2,011 tests, lint/source/test typechecks,
build and diff checks pass. Four fresh-process recoveries pass after an ordinary
wait, before external launch, during pending output with explicit reconciliation,
and after completed cleanup, preserving invocation counts and cumulative limits.
Awaiting isolated delivery; jobs listing/control and the full 96-hour objective
remain active and unfinished.

Job visibility delivery verified: local a40dcf834f became remote main
 dfe3d0a7425b68489a1277aa747a3306b2cd1dc9. Owning CI 51744342417 succeeded
and published 0.0.136. Downloaded archive: 47 files, exact gitHead,
sha512-JfphiaPoXffoMg+VcgCeVcZegMg1GnKJS5HcSjqWAj37u1S8LFxiYVxlVR8n3S/eutX0ROUiStV9YF3Yq9rCcg==.
All 24 installed tests, seven background fresh-process checks and four
job-visibility fresh-process checks passed.

Jobs listing/redispatch increment is locally verified. Format 104 adds a jobs
AST frame and before-jobs events for entry listing and -x replacement progress.
Options retain native byte diagnostics, ordering and selector semantics. Short,
long, PID and changed listings use logical durable task IDs; -x redispatches
resolved arguments through the existing command/function path with prefix
assignments and redirections retained. Running notifications reset on completion,
and listing a running job no longer excludes it from wait -n. Closed stdout
consumes the notification without a diagnostic. Explicit selectors retain waited
jobs; default listing cleans notified completed entries on entry.

Raw-byte fixtures exposed missing parser spelling outside functions: jobs showed
an invalid-byte argument as ''. Source spelling now exists for ordinary commands
as well, preserving selectors, quoting and bytes. The shared selector lookup
accepts raw-byte prefix/substring patterns for jobs and wait. Simple jobs pipeline
stages list their private inherited job view, including bounded partial writes,
without changing the parent's notifications. Compound stages retain separate job
tables. No streaming behavior was replaced by sequential execution.

All 2,049 tests, lint/source/test typechecks, build and diff checks pass, including
38 new tests for options, listing state, byte selectors/diagnostics, signal
interruption, live pause, prefix variables, redirection and malformed snapshots.
Six fresh-process checkpoints cover entry, partial listing, partial replacement,
resolved dispatch, pending output reconciliation and completed invocation.
Awaiting isolated delivery and publication qualification.

The full goal is still active and unfinished. Next work includes job inheritance
inside command substitutions, stage-level long pipeline reporting and terminal
job control. Native probes in out/durable-jobs-inherited-*.json distinguish direct
jobs pipeline stages from compound stages/functions/eval and explicit subshells.
Command substitutions retain a private inherited table across jobs calls and
external launches, including job-number allocation when they start children.
Native Bash 5.2.21 has unusual inherited wait results (including $?=-1), so
validate the intended ownership semantics before extending wait behavior.

Jobs listing/redispatch delivery verified: local c587d8043e became remote main
9dd922210232533260ba497820686ae02835c436. Isolated Node 26 Turbo build/lint/tests
passed all 2,049 tests and six fresh-process recoveries. Owning CI 51746922725
succeeded and published 0.0.137. Downloaded archive: 49 files, exact gitHead,
sha512-rcGVNQiiB4XExBziRAzagXo6fHiptAAnbRjSrThRj+iCGFIwMWQ05ciqgJcL+IpO++mRW4xKMYBNWNOibIRYTw==.
All 38 installed public-import tests, seven background fresh-process checks and
six jobs fresh-process checks passed. Delivery worktree removed.

Command-substitution job-listing inheritance is locally verified. Format 105
stores inheritedJobs separately from owned completion receipts. Substitutions
copy visible entries on entry; listing notifications stay private, new children
allocate numbers after inherited entries, and the combined table consumes the
saved maxJobs limit. Functions, eval, nested substitutions, simple jobs pipeline
stages and early exit preserve the correct view; explicit subshells and compound
pipeline stages clear it. Parent completion updates its receipt without rewriting
an already-observed foreign listing. Snapshot validation binds inherited IDs,
source lists, numbers and observed completion to the enclosing scope, rejects
forged ownership, and retains cumulative quotas.

All 2,068 tests, lint/source/test typechecks, build and diff checks pass. Nineteen
new tests include every-boundary restore and forged-state rejection. Four actual
fresh-process checks pass before listing, after notification, before leaving the
substitution and during pending host output; live background invocation recovery
preserves one execution. Awaiting isolated delivery/publication. Native inherited
wait behavior remains a separate concrete correction; the foreign listing does
not yet participate in wait. Stage-level long reporting and terminal control
also remain unfinished. The 96-hour goal remains active; consumers stay unhooked.

Inherited-listing delivery verified: local 0c2451cefe became remote main
b05ad411591508d1f742bca8452d814cbb004fef (verified as an ancestor after concurrent
main advances). Isolated Node 26 Turbo build/lint/tests passed all 2,068 tests
and four fresh-process recoveries. Owning CI 51748392037 succeeded and published
0.0.138. Downloaded archive: 49 files, exact gitHead,
sha512-cr86OTQqciaRC4R2mrgqKUxK5tGAzWXWyLeq2i2liP3PFK2vye8f1vuBz5uBdGuq5Nf5MKcbNKEbmw0LbKWLNg==.
All 19 installed public-import tests, seven background fresh-process checks and
four inherited-listing fresh-process checks passed. Delivery worktree removed.

Inherited wait outcomes are locally verified. Twelve of thirteen initial native
stdin/script cases failed before implementation. Format 106 records local
wait-job/wait-all observations on inherited listings and distinguishes copied
wait results from owned receipts. Ordinary inherited running waits expose -1;
selector waits mark the private job table done, numeric waits retain the running
listing, and next/all waits handle owned children before recording local zero
outcomes. Known copied completions retain their recorded status. The real parent
receipt is never consumed or overwritten. Functions, loops, eval, return and EXIT
traps preserve the internal -1; leaving a substitution normalizes it to 255.
Publication to scalar/array -p targets survives snapshots and a signal handler
consuming the private listing. Snapshot validation rejects forged observations,
source identity, status, receipt ownership and negative finished status.

All 2,090 tests, source/test typechecks, lint, build and diff checks pass, with
22 new tests. Four fresh-process checks cover pending -p publication, published
negative status, pending capture output and pending parent output. Invocation
reconciliation preserves one background execution and two printf effects.
Awaiting isolated delivery/publication; full scope and the 96-hour goal remain
active and unfinished.

Concrete remaining discrepancies found during native investigation:
- With an older completed job and a newer running job, a command substitution
  can lose the older % selector while retaining its numeric receipt; see
  out/durable-inherited-wait-known-selectors-native.json. The new inherited-wait
  completed-receipt fixture deliberately uses the latest completed job, whose
  native status 7 is retained (out/durable-inherited-wait-known-last-native.json).
- Native current/previous job markers are not always the last two visible jobs,
  especially after synthetic inherited completion and when an older job remains
  running. Existing + / - calculation needs explicit state and native fixtures.
- Missing raw-byte % selectors appear to take the generic invalid-PID diagnostic
  branch; validate with a failing byte test before changing it.
- Long pipeline stage reporting and terminal stop/continue control remain open.
Native evidence is retained in out/durable-inherited-wait-*-native.json.

The missing-byte-selector diagnostic is reproduced against native Bash stdin
(out/durable-wait-byte-selector-native.json). A raw % prefix or %? substring
selector with no match must return 127 and the no-such-job diagnostic, preserving
its bytes; the old string-only check returned the generic invalid-PID diagnostic
and status 1. Prefix classification now uses the existing byte-aware lookup.
Three failing cases (including two-byte piped output) now pass, with a fourth
control retaining status 1 for a raw operand without %. All 103 selected wait
and inherited-wait tests, lint/source/test typechecks, build and diff checks pass.
Awaiting isolated delivery after the inherited-wait push. No snapshot shape or
consumer integration changes are needed for this diagnostic correction.

Inherited-wait delivery verified: local 66e6818498 became remote main
f6db48081583ca3cd195681514d75f11ae3148f0. Isolated Node 26 Turbo build/lint/tests
passed all 2,090 tests and four fresh-process recoveries. Owning CI 51750183257
succeeded and published 0.0.139. Downloaded archive: 49 files, exact gitHead,
sha512-LA+sUQueG/mer4vrW0akwkVIYKI7id00rHqPOyeXuy0djpAr//UP0ERDrZO0gOmORbWRRMAN7fPBWTy8BorNGg==.
All 22 installed public-import tests, seven background fresh-process checks and
four inherited-wait fresh-process checks passed. Delivery worktree removed.

Current/previous job selection is locally verified. Native evidence in
out/durable-job-markers-native.json confirms that a completed predecessor does
not become the '-' job when a new running job is launched. It also confirms
that completion retains existing markers, while deleting either selected job
resets selectors to remaining running jobs (or clears both). Format 107 stores
currentJob and previousJob in each environment, including inherited views.
Creation, cleanup, next-wait removal and wait-all receipt retirement update the
selectors explicitly. Jobs formatting and %/%%/%+/%- lookup use those saved IDs.
Simple pipeline listings modify only their copied environment; substitutions
preserve their private selectors through return to the enclosing shell.

The full 2,102-test suite passed, followed by two additional recovery checks
for malformed/hidden selector IDs and live pause before background creation.
Lint/source/test typechecks and build pass. Four actual process restarts preserve
selectors before launch, after launch, after listing and before release, while
retaining one execution per child. Awaiting isolated delivery/publication.
The full 96-hour goal remains active; older completed-selector cleanup, stage
reporting and terminal control remain unfinished.

Raw-selector diagnostic delivery verified: local b06d91c603 became remote main
df4260f2bf7cddbbfa4eaa2ea930e63237f3a9cb. Isolated Node 26 Turbo build/lint/tests
passed all 2,094 tests and four existing inherited-wait process restarts. Owning
CI 51750812457 succeeded and published 0.0.140. Downloaded archive: 49 files,
exact gitHead,
sha512-IzwKFg2trqcqsKbLfZz0paQAvPy/qhXJGjRPIDp+64xf2WkPPmbm1IlX7FxklSsvmrpffB4qzyrrkIQmo5FvKA==.
All four installed public-import byte diagnostic tests and seven background
fresh-process checks passed. Delivery worktree removed.

Explicit completed-job retirement is locally verified. Native stdin/script
fixtures show that jobs %1 %1 prints once and diagnoses the second operand;
the numeric wait receipt remains available. Explicit listings hide a completed
notified record immediately, including jobs -n that prints nothing and jobs -p
following wait. Default listings retain their distinct cleanup timing. The
change reuses saved listed/current/previous state and requires no format change.

Fourteen recorded cases include every-boundary restore, closed stdout, repeated
numeric receipts, jobs -x replacements and two-byte pipeline output. Nine initial
cases failed before the fix, with the notified PID case failing separately.
All 2,118 tests passed, followed by a live pause test proving the selector is
already hidden between operands while the numeric receipt and output persist.
Lint/source/test typechecks and build pass; six actual process restarts preserve
one child execution and one printf effect before/after retirement, redispatch,
and pending output. Awaiting isolated delivery; the full goal stays active.

Current/previous selector delivery verified: local 434e571dcb became remote main
0c045c5047796a2569e44492a75d95a13a7c03f6. Isolated Node 26 Turbo build/lint/tests
passed all 2,104 tests and four fresh-process recoveries. Owning CI 51751769335
succeeded and published 0.0.141. Downloaded archive: 49 files, exact gitHead,
sha512-CONZQ88F+DG13O15tfmfR9ezZrXPkcfwLYvJ1+EbEjyCxXlmSxWzElQ5NFmXW3h7AWFoiFwAnnUu8A+TMs3xBQ==.
All ten installed public-import marker tests, seven background fresh-process
checks and four job-marker process restarts passed. Delivery worktree removed.

Inherited completed-receipt retirement is locally verified. Six of nine new
native stdin/script fixtures failed first: older completed selectors remained
visible in a substitution, and receipts hidden in the parent disappeared.
Format 108 copies all retained receipts, retires older completed selectors in
the private substitution view, and preserves numeric status through nested
substitutions. Snapshot provenance now includes hidden parent receipts and
rejects attempts to resurrect their selectors. A separate failing validation
test confirmed that forged visibility was previously accepted.

All 2,129 tests, lint/source/test typechecks, build and diff checks pass. Four
actual process restarts cover substitution entry, nested wait, published -p
result and pending host output, retaining one child execution and two printf
effects. Awaiting isolated delivery; consumers remain unhooked.

Additional concrete native behaviors remain to implement: cleanup of owned
children completed while another child is the latest background job inside a
substitution (out/durable-substitution-owned-retirement-native.json), and numeric
wait after a synthetic inherited wait-job observation has been hidden (the
last case in out/durable-inherited-child-retirement-native.json returns zero).
Stage-level reporting and terminal stop/continue remain unfinished. The full
96-hour implementation/testing goal remains active.

Explicit listing retirement delivery verified: local 324550a2e8 became remote
main d31ea2bf6913b9bc3de5fd165fdf5f4e726ba314. Isolated Node 26 Turbo build/lint/tests
passed all 2,119 tests and six fresh-process recoveries. Owning CI 51752401087
succeeded and published 0.0.142. Downloaded archive: 49 files, exact gitHead,
sha512-53gEYPqnuLOVncucd/znjX7R1WWSHMGwh0H9GvQHgw2qXdvDOA6n7CYOqKvdHByGyGqCrV3/uUSgIFnPgV+a8g==.
All 15 installed public-import retirement tests, seven background fresh-process
checks and six jobs process restarts passed. Delivery worktree removed.

Numeric waits after inherited synthetic completion retirement are locally
verified. Four new native fixtures failed first: wait %1 marks an inherited
running job locally complete, and after its selector is hidden a numeric wait
must return the recorded zero status, not repeat the internal -1 outcome.
The existing listed flag now distinguishes the two cases; no schema change is
needed. Six recorded tests cover explicit/default listings, PID listing,
nested substitutions and -p publication, with two controls retaining -1 while
the relevant observation stays visible or the job remains running.

All 53 focused inherited-wait/retirement tests, lint/source/test typechecks,
build and diff checks pass. Four actual fresh-process recoveries cover pending
publication, assigned status, child output and parent output, preserving one
real child invocation and two printf effects. Awaiting isolated delivery.

Foreground completion notification is locally verified. Six initial native
fixtures failed for external commands, function/eval calls and descendant
subshell/pipeline/background scopes inside command substitution. Five further
failing fixtures covered foreground pipeline/subshell/nested substitution joins
and owned waits. The interpreter now notifies completed jobs at these completion
points. It derives Bash's startup/subshell distinction from the existing saved
AST lineage, including frames copied into children, so descendants retain their
behavior after their parent finishes. No additional snapshot field is required.

Fourteen cases preserve numeric receipts, job-number reuse, builtin/root-script
controls and every-boundary restore. Two further recorded regressions preserve
7,7,127 repeated selector outcomes in a substitution and 7,127,127 in its child
subshell. All 2,149 tests passed before those two additions; all 16 focused tests,
lint/source/test typechecks and build pass. Four actual fresh-process checks
cover before/after completion cleanup, pending output and substitution exit;
each retains one finish, gate, external invocation and two printf effects.
Awaiting isolated delivery; stage reporting and terminal control remain open.

Inherited completed-receipt delivery verified: local f7b2b38bfd became remote
main 68d1804b895dd05bf6e0e5fe7aa92f8b05310892. Isolated Node 26 Turbo build/lint/tests
passed all 2,129 tests and four fresh-process recoveries. Owning CI 51753089027
succeeded and published 0.0.143. Downloaded archive: 49 files, exact gitHead,
sha512-eIV57vBJYG/C16IgC7X0jKD7PikvuM+BleOAwrL3r9mC75k7mizfQ7fwv2Qfr3cPKyX66R7Pp+iH1qtTk4hVtQ==.
All ten installed public-import tests, seven background fresh-process checks
and four inherited-retirement process restarts passed. Delivery worktree removed.

Retired inherited-observation delivery verified: local febc417153 became remote
main 624d4a53d732cb3aadf420d9ea1eeacebbb81071 (verified ancestor after later main
advances). Isolated Node 26 Turbo build/lint/tests passed all 2,135 tests and four
fresh-process recoveries. Owning CI 51753526180 succeeded and published 0.0.144.
Downloaded archive: 49 files, exact gitHead,
sha512-YT/FYwtr8U2TzaPzcVl6WxU9fupUMUz7NjD3DhSWWNQD7ZHrbpDdnj/kGjzE4K75mHSycp/z+1w6HJlQwkGd0w==.
All 25 installed public-import tests, seven background fresh-process checks
and four inherited-wait process restarts passed. Delivery worktree removed.

Long pipeline listing native evidence is now retained in
out/durable-pipeline-job-long-native.json. Bash displays a process per stage,
with first-stage leader ID for jobs -p and last-stage ID for $!. Existing durable
job IDs represent the enclosing scheduler task, so this requires preserving
stage identity/receipt mapping as well as formatting; do not merely split one
string into rows. Running aggregate jobs print Running even for completed
stages, but duplicate-state suppression uses each process status. Completed
pipelines display individual stage exit statuses. |& displays 2>&1 on its
producer in long output. This remains unimplemented.

Pipeline identity investigation also recorded
out/durable-pipeline-job-wait-identities-native.json,
out/durable-pipeline-retired-identities-native.json and
out/durable-pipeline-job-publication-native.json. While visible, any stage PID
waits for the aggregate pipeline status (including pipefail). After explicit
listing/cleanup, only the last-stage numeric receipt survives; the leader is
no longer waitable. wait -p with an ordinary numeric operand publishes that
operand, whereas wait -n -p publishes the last-stage identifier. jobs -x uses
the process-group identity, distinct from first/last process identities. The
durable implementation needs explicit distinctions among controller/job ID,
stage IDs and last-background identifier; do not alias all three accidentally.

Substitution notification delivery verified: local 22af36765b became remote
main ece205947f56afac23444bbc258e15b05e38c398. Isolated Node 26 Turbo build/lint/tests
passed all 2,151 tests and four fresh-process recoveries. Owning CI 51754246178
succeeded and published 0.0.145. Downloaded archive: 49 files, exact gitHead,
sha512-VYSqV9/SGpw6WLQspZgFGdCmFAnksGpzB1lDVoerimqrNew3jSGOGrCBj84s0TWjIcakOCv4s+MRkaxqtEL31w==.
All 16 installed public-import cleanup tests, seven background fresh-process
checks and four cleanup process restarts passed. Delivery worktree removed.

Background negation display is locally verified. Native stdin/script evidence
(out/durable-job-negation-display-native.json) omits ! for one asynchronous
command or pipeline, but retains it inside and/or lists and groups. Three of
seven new cases failed first, including prefix selection. Job rendering now
omits only that outer negation without modifying the AST or execution status.
All 66 selected jobs/display tests, lint/source/test typechecks, build and diff
checks pass. Six actual process restarts on a negated background command retain
one child effect, one printf effect and the native completed-job text. Awaiting
isolated delivery. Full pipeline identities/reporting and terminal job control
remain unfinished; the 96-hour goal stays active.

Pipeline stage identities/reporting are locally verified. Format 109 reserves
stage task IDs at background launch, before any stage begins. The job controller
keeps its own identity for selectors and jobs -x; jobs -p exposes the leader,
$! exposes the final stage, and either visible stage can wait for the aggregate
pipeline outcome. Ordinary numeric -p retains the operand's stage ID; job
selectors and -n publish the final stage. Retiring a job preserves only its final
stage's numeric receipt. Long listings retain individual completion statuses,
state suppression and |& producer redirections. Inherited synthetic observations
render local completion without changing the parent's running stages.

Two initial identity fixtures failed first, followed by failures for forged
stage completion, cancellation before stage launch, and inherited long listings.
Thirteen tests include every-boundary recovery, pipefail, scalar/array publication,
retirement, partial/completed pipelines, two-byte output pipes and invalid
snapshot rejection. Ownership validation ties stage status to the active join,
checks reserved identities and rejects collisions with job controllers. Aborting
before launch settles reserved stage receipts without executing a command.

All 2,171 tests, lint/source/test typechecks and build pass. Five actual fresh
process restarts cover initial reservation, partial stage creation, listing,
pending -p publication and host output, retaining one invocation per stage and
one printf effect with cumulative ceilings intact. Awaiting isolated delivery.
Terminal job control remains unfinished; the full 96-hour goal stays active.

Background negation display delivery verified: local 16aa53f390 became remote
main 947676efdda36759f1ed998e8987131b027f8803. Isolated Node 26 Turbo build/lint/tests
passed all 2,158 tests and six fresh-process recoveries. Owning CI 51755339913
succeeded and published 0.0.146. Downloaded archive: 49 files, exact gitHead,
sha512-U6o/qldTdPcf1c/dDtAaCNtXwHJB7Hx9xYnyMs27OOT9wgVrDQuGeCPV4tCENnzC8HfjjLcDZ7SvTuunjuJsAA==.
All 34 installed public-import jobs tests, seven background fresh-process checks
and six negation process restarts passed. Delivery worktree removed.

Pipeline identity delivery verified: local 81a2fc3013 became remote main
9637269b842a736bfb612b1f62bdde0c332439d7. Owning CI 51756373200 succeeded and
published 0.0.147. Downloaded archive: 49 files, exact gitHead,
sha512-eRtZrELsv+7BbwWyDPu1ffmt+8ajttQKRlVP7c+qquXtzdNuNzYFxHJzWDCFkS+zIg7+TXPdubDa2aryrYAQ0g==.
All 13 installed public-import tests, seven background fresh-process checks and
five pipeline identity process restarts passed. Delivery worktree removed.

KILL is locally verified with format 110. Stored/ignored KILL traps remain
listable but never execute; delivery takes priority over queued signals,
interrupts ordinary/EXIT handlers, cancels opaque invocations, skips EXIT traps,
and escalates foreground pipeline cleanup already blocked in an EXIT handler.
Nested unwind cleanup retains owned file bindings until they are released.

Failing tests exposed two additional cancellation defects: snapshots rejected
forced pipeline termination across a nested subshell/substitution, and a stage
blocked on shell output could not receive KILL while its reader remained alive.
Validation now permits cross-scope KILL only with a cancelling pipeline owner;
unwinding restores saved environments before releasing outer resources. KILL
discards unwritten shell buffers with their pending byte/operation accounting.
Four nested cases include redirects and leave no retained file bindings.

All 2,188 tests, lint/source/test typechecks and build pass. Twelve fresh-process
recoveries cover queued delivery, signal dispatch and unwind in ordinary commands,
EXIT handlers, nested subshells and command substitutions. Pending host commands
in sibling stages can reconnect before the owner reaches its cancellation step;
they resume their explicit continuation and never rerun command launch effects.
Awaiting isolated delivery. Stop/continue, stopped job state, wait -f and terminal
job control remain unfinished; the 96-hour goal stays active.

KILL delivery verified: local 8227d21850 became remote main
4f02f89cf425cebce757a4bb212dd75207eadd57, verified as an ancestor of current remote
main after concurrent deliveries. Isolated Node 26 Turbo build/lint/tests passed
all 2,188 tests and twelve fresh-process recoveries. Owning CI 51758473541
succeeded and published 0.0.148. Downloaded archive: 49 files, exact gitHead,
sha512-ocHiOfQkXPrbPc+JNByeUX1v4Clxvj184oupUTIo9N0/f5hpjw1IofZq1ngk3Bx4XcwsO7cYI38Zbb1JPB9TAA==.
All 17 installed public-import tests, seven background fresh-process checks and
twelve KILL process restarts passed. Delivery worktree removed.

TERM cancellation across nested pipeline scopes is locally verified. Two tests
first reproduced rejected snapshots; an additional case reproduced Invalid
nested unwind when cancellation interrupted a stage already in its EXIT trap.
Owned cancellation now validates against the parent join and original exit
source, permits the displaced unwind, and retains cleanup. Stage status is set
before EXIT dispatch so handlers observe 143 instead of stale status zero.
Three every-boundary tests cover subshells, substitutions and an in-progress EXIT
handler, including rejected forged ownership, target and source. All 2,191 tests,
lint/source/test typechecks, build and six fresh-process recoveries pass.
Awaiting isolated delivery. No schema change beyond format 110.

Native stop/job-control evidence is in out/durable-stop-native.json. In stdin
script mode, set -m makes ordinary wait return 147 for STOP; without monitor mode
it waits for termination. wait -f waits for termination even with monitor mode.
wait -n with only a stopped job returns 127. bg resumes and leaves the job
waitable; fg resumes and returns the job's final exit status. Stopped output is
not a completion receipt. Stop/continue and job control remain unimplemented.

STOP/CONT scheduler support is locally verified with format 111. STOP is
uncatchable and saves an optional stopped state on its owning task, outside the
shell environment copied by subshells. A stopped task does not dispatch commands
or advance interpreter I/O. CONT makes it runnable, cancels queued STOP and runs
its handler if installed; default CONT reports continuation without terminating.
STOP cancels queued CONT. KILL and owned pipeline cancellation release stopped
tasks; ordinary signals remain pending. Host commands may finish independently,
but their result/IO stays parked until continuation.

Nine tests cover ignored/caught STOP dispositions, repeated snapshot recovery,
CONT handlers/coalescing, queued TERM plus KILL, forged stopped state, a completed
host invocation held while stopped, cancellation of a stopped stage (failed first),
and bounded pending pipe output with every-boundary recovery. All 2,200 tests,
lint/source/test typechecks and build pass. Nine actual process restarts cover
queued STOP, stopped state and queued CONT in dispatch, active invocation and
streaming pipeline cases; each launch effect occurs once and cumulative limits
survive. Awaiting isolated delivery. Stopped-job receipts/display, monitor-mode
waits, wait -f, fg/bg and remaining job-control signals are still unfinished.

Nested TERM cancellation delivery verified: local 202ca22d27 became remote main
41d7fdb733cf6bbb6af730e24a81a1e5e990704f. Isolated Node 26 Turbo build/lint/tests
passed all 2,191 tests and six fresh-process recoveries. Owning CI 51759359852
succeeded and published 0.0.149. Downloaded archive: 49 files, exact gitHead,
sha512-MKWAycC5tipa91PK8jxall/HeEmWjKbShYqiXxzgkLmsCoWClze26JDv25mTzjeYZD6sfo2MKdx0LRK9N9GXyg==.
All 20 installed public-import tests, seven background fresh-process checks and
six nested TERM restarts passed. Delivery worktree removed.

Stopped-job reporting is locally verified with format 112. Four native-output
fixtures failed first: stopped single jobs, all-stopped pipelines, completed plus
stopped stages, and partially stopped pipelines. Receipts now retain stage stop
states separately from completion and record aggregate stop order. jobs -s/-r/-n,
long listings, ampersands and repeated-state suppression match those fixtures.
Stopped jobs take priority over running jobs for current/previous markers.
CONT updates the owning receipt even while its environment is saved beneath a
substitution. Inherited observations remain private; synthetic inherited waits
clear their local stop state without changing the parent's actual stopped job.

Forged stop names, future stop order, missing aggregate stop state and missing
stage stop state failed tests before ownership checks were added. All 2,206 tests,
lint/source/test typechecks and build pass. Nine process restarts cover stopped,
listing and continuation checkpoints for single jobs, pipelines and inherited
substitution listings, preserving launch counts and budgets. Awaiting isolated
delivery. Monitor-mode waits, wait -f, fg/bg and remaining control signals remain.

Additional native evidence in out/durable-stopped-jobs-native.json includes an
edge for the next wait implementation: a stopped pipeline whose first process
already exited 7 returned 135 (128+7), not 147, from ordinary wait. Do not assume
aggregate stopped waits always use the last stopped stage's signal number.

STOP/CONT delivery verified: local 7364b64cb7 became remote main
f00e7669a09eba388e5fc24ab39c90caaff66738. Isolated Node 26 Turbo build/lint/tests
passed all 2,200 tests and nine fresh-process recoveries. Owning CI 51760295510
succeeded and published 0.0.150. Downloaded archive: 49 files, exact gitHead,
sha512-+pH+fLpAKjtFbzdQqcxk2K342KOgdItwRH0tk833RAFi6p488dFdQJGZIMoO+hlAvLpprubPYee2GthAuqabQA==.
All 26 installed public-import tests, seven background fresh-process checks and
nine STOP/CONT process restarts passed. Delivery worktree removed.

Monitor-mode waiting investigation continues. Additional native evidence is in
out/durable-stopped-wait-native.json, out/durable-monitor-native.json and
out/durable-stopped-wait-edges-native.json. monitor remains visible/enabled in
subshells, substitutions, pipeline stages and background shells. wait -n ignores
stopped jobs even with monitor disabled. Ordinary stopped numeric waits publish
-p; repeated stopped job-selector waits warn. Bare monitor-mode wait warns and
returns zero without retiring stopped jobs. Use bg to mark a native job running
before asserting a post-CONT wait status: sending kill -CONT followed immediately
by wait can observe stale native job state. First-stage exited pipeline statuses
produce internal stopped wait values 128+exit status, including 256 for exit 128;
exit 255 is a special native case yielding 127. These are unimplemented.

While tracing this lifecycle, a new direct run() regression reproduced premature
settlement after foreground exit with a blocked background invocation. Existing
background recovery tests step manually until the foreground is gone, then call
run(), so they did not cover a single uninterrupted run(). The scheduler now emits
foreground-finished while children remain and reserves finished for total drainage.
A second test pauses at foreground-finished with a stopped child and resumes it
via CONT without repeating foreground exit. Full checks are in progress; this
small correctness fix precedes the monitor-mode wait implementation.

Foreground drainage fix is locally verified: all 2,208 tests, lint/source/test
typechecks and build pass. Seven generic background fresh-process checks and
two direct foreground-finished process restarts pass. The latter cover a running
opaque invocation and a stopped, not-yet-launched child; neither repeats the
foreground completion boundary, each launches once, and final status remains 3.
Snapshot format remains 112 because foreground-finished requires no new saved
state. Awaiting isolated delivery.

Stopped-job reporting delivery verified: local 255865000e became remote main
a3374f2794d2fd53fcc37f87eb6c6f0753a4526c. Isolated checks passed all 2,206 tests.
Owning CI 51761443544 succeeded and published 0.0.151. Downloaded archive:
49 files, exact gitHead,
sha512-Vb/IbZ+FJ30ErsSLBdc2z9TjGyaMry8SphbktjzDwCtdtQ1PuPxRLKk4nwyR2xsJW10qqhPZ6Dq43A9kxK4JJg==.
Installed public-import and fresh-process checks passed; delivery worktree removed.

Foreground drainage delivery verified: local a5e855fb79 became remote main
f10aae6a1b8045b6563d00adc63a4f99e7016836. Isolated checks passed all 2,208 tests.
Owning CI 51762418483 succeeded and published 0.0.152. Downloaded archive:
49 files, exact gitHead,
sha512-aeRK4zh9PEXTNNbJGxpKrgC5GElYVYgLODWCAzVJoCH4utmJmJx+isOM91BvZlafNTzsMuE5i5dDfEnrIyBgpg==.
Installed public-import and fresh-process checks passed; delivery worktree removed.

Monitor waits now retain set -m/-o monitor and shopt -o monitor through child
scopes and local option saves. wait -f waits through stops; ordinary waits
retain observed stopped jobs; wait -n excludes them. Bare waits scan job numbers,
warn and preserve stopped selectors. Selecting an already stopped jobspec warns
once, including with -f. Native fixtures confirm observed stops remain waitable
after set +m. Host-delivered stops are already observed by this scheduler.

Format 113 retains monitor state, force-wait intent and fatal signal provenance
for pipeline stages. Stopped pipeline waits preserve Bash's first-stage status,
including numeric/job-selector differences above 256. A pending -p assignment
clones its observation; a regression reproduced live process-array mutation
when stages continued during an array subscript. Internal status 256 survives
EXIT handling but reduces to a byte at process-scope exits; a failing subshell
case exposed and fixed missing normalization. Forged stopped results, signal
provenance, monitor flags and bare-wait cursors are rejected.

All 2,238 package tests, lint/source/test typechecks and build passed before the
last cursor check. Ten fresh-process checkpoints cover numeric/job-selector and
array publication, forced waits, bare waits and monitor toggling, with single
launch counts and unchanged budgets. Final checks and isolated delivery follow.
fg/bg, remaining control signals and terminal ownership are still unfinished.

Monitor waits delivery verified: local 9db2d61066 became remote main
5b121cee887f3c984dc21d5ba79f5f25e60bb77e. Isolated Node 26 Turbo build/lint/tests
passed all 2,238 tests and ten fresh-process recoveries. Owning CI 51764779223
succeeded and published 0.0.153. Downloaded archive: 49 files, exact gitHead,
sha512-NhqoXfvOaN0b+YhqMbu3ncO8KZfZoTZeQaGaBgBgd+MI9hDX2D8yiYcvGaBELsH1f6KMzHfdBZH1vEGRx663RA==.
All 38 installed public-import tests, seven background process restarts and
ten monitor-wait process restarts passed. Delivery worktree removed.

Background continuation implementation now uses a bg AST frame with boundaries
before selection, before queuing group continuation, and between operands.
Native evidence distinguishes the visible monitor option from active job control:
subshells/background shells/pipeline stages initially disable the latter;
explicit set/shopt monitor mutations enable it, and local option restoration
updates it only when the saved visible flag differs. Jobs retain launch control.
Format 114 saves those fields and the selected bg operand.

bg supports default/current/previous/numeric/prefix/substring selection, multiple
operands, cumulative errors, already-running diagnostics, dead-job rejection,
closed output, working-directory announcements, and first-process $! updates.
It continues descendants in the selected process group while leaving nested
jobs with their own job control stopped. Output backpressure precedes continuation.
A new failing boundary test required a separate checkpoint before selecting the
next operand. Thirty focused tests cover these behaviors and forged snapshots;
all 2,268 package tests pass. Final lint and fresh-process checks are in progress.
fg, job-control stop signals and terminal ownership remain unfinished.

Background continuation delivery verified: local d08514b628 became remote main
9b5953b7a4e2b18a3b5a19b87b1a5082e45f19da. Isolated Node 26 Turbo build/lint/tests
passed all 2,268 tests and six fresh-process recoveries. Owning CI 51766314228
succeeded and published 0.0.154. Downloaded archive: 49 files, exact gitHead,
sha512-No79C+shklbp4yQ2diI2jenDGHAVtfP1fGRglE0Njor8FLsRoqEbvdGVsmtoTLQZo2l//1LVWQ5pSe/RZm2ilA==.
All 60 installed public-import tests, seven background process restarts and
six bg process restarts passed. Delivery worktree removed.

Job-control stop signals now include TSTP, TTIN and TTOU. Their default action
stops the selected task, while registered handlers and ignored dispositions are
honored. CONT cancels every pending stop signal; any new stop signal cancels
pending CONT. Format 115 retains the exact stop cause in tasks, stage receipts
and jobs. Long listings distinguish terminal input/output stops; ordinary waits
use the first stage's actual stop cause. Mixed-stage snapshot forgery and fatal
signal provenance are rejected. A new failing validation test exposed impossible
stopped-plus-caught states, now rejected for catchable signals (STOP remains
uncatchable regardless of stored traps).

All 2,294 package tests, lint and build passed before the final pause regression.
Twenty-seven actual process restarts cover each new signal queued, stopped and
continued at command dispatch, opaque invocation and buffered-pipeline boundaries.
They retain single invocation counts, byte accounting and cumulative budgets.
Existing STOP tests were expanded to verify all stop signals park completed
invocations, preserve pending pipe bytes and release during pipeline cancellation.
A live pause test also verifies acknowledgement while every task is stopped.
Final checks and isolated delivery follow. fg and terminal ownership remain.

Signal-wait provenance regression reproduced against current code and Bash:
an unhandled TERM produces a stopped-pipeline wait result of 128, but a TERM
handler explicitly exiting 143 produces numeric wait 127 without -p publication
(and jobspec wait 1 with publication). The engine incorrectly marked both as
signal termination. HUP handler exit 129 also covers jobspec normalization to 2.

Control transfers requested inside caught handlers now retain the distinct
interrupt tag `handler`, rather than the signal name. This preserves unwind
validation after the handler's frames are removed without creating a fatal-signal
receipt. Format 116 records the new tag. Eight regression cases and existing
handler return/break/EXIT cleanup tests pass; all 2,303 package tests, lint,
source/test typechecks and build pass. Four fresh-process restarts cover actual
signal termination versus explicit handler exit while unwinding and after the
stage receipt is written, retaining single launches and budgets. Awaiting delivery.

Foreground job investigation recorded in out/durable-fg-native.json: fg waits
for completion or a new stop, removes completed jobs' numeric wait receipts,
keeps stopped jobs selectable, preserves $!, ignores extra ordinary operands,
and treats a final quoted '&' operand as background continuation. Closed stdout
does not prevent foreground waiting. Foreground ownership/cancellation must be
handled with its waiting frame, rather than just aliasing fg to wait.


Control-signal delivery verified: local c930449c2c became remote main
718a76f7109e5f6aef1e12648eaf1571034b0783. Owning CI 51767319256 succeeded,
publishing 0.0.155. Downloaded gitHead and SHA-512 matched; 36 installed tests
and 27 feature process restarts passed.
Integrity: sha512-TmxfGndq+iRMNqAr25e3eVcPT5/ORr0++tgCOjmvy9cQ/ftAgzSS7jl3ektI1VvcS8rCK5LWUQxYsC1pcTxzuw==.

Signal-wait delivery verified: local c7faa969f3 became remote main
7eb4d170bb26fc78784ebd9609eb141c92c89802. Owning CI 51768674973 succeeded,
publishing 0.0.156. The installed-check helper initially missed double-quoted
public imports; correcting it resolved the module-not-found failure. Both
installed test files, seven background process restarts and four signal-wait
process restarts passed. Downloaded gitHead and SHA-512 matched.
Integrity: sha512-B1kWS0cXYm0f16F5zhZ8L0Wq9ju6KJOrRWwEDNXLP9TtpFwDzXuAuPcNqE24MyD7k+PfeI6MrJOEk3Sair4FTQ==.

Foreground continuation now has explicit fg AST frames covering selection,
continuation, wait, result capture and completion. Format 117 retains foreground
ownership and cancellation progress. TERM/KILL cleanup propagates through the
selected process group without cancelling independent nested jobs. Caught parent
signals defer until the selected job settles; root EXIT substitutions preserve
ownership. Closed stdout, backpressure, quoted ampersand, stop/continue and
completed-receipt retirement match recorded native behavior. Forged frame phases,
selected stage identifiers and cancellation state reject on restore.

All 2,322 package tests and lint/source/test typechecks pass. Twelve fresh-process
restarts cover single jobs and pipelines before selection/promotion, during wait,
after result capture, during TERM cancellation and during KILL escalation. Explicit
invocation recovery avoids repeating launches and preserves command budgets.
Isolated checks and delivery follow. Direct foreground stop-to-job promotion and
terminal ownership/automatic TTIN/TTOU remain unfinished; the goal stays active.


Foreground continuation delivery verified: local e35db8aa9b became remote main
a977fc808cf0c05eea50494c2d12de57482ba4d1. Isolated build/lint/all 2,322 tests and
twelve feature process restarts passed. CI 51770095372 succeeded, publishing
0.0.157. Downloaded gitHead and SHA-512 matched; installed fg/bg tests, seven
background restarts and twelve foreground restarts passed. Worktree removed.
Integrity: sha512-ith1cyVNCmAGgaeO8HOrfErZI2wA6UKxcHZODB4h/W9InyvAulwbZUk3gtrNerW7e4zupkRCiCP6vq9vgNkZZA==.

A further cancellation defect reproduced in four tests: an intermediate nested
shell exits while its child remains in the foreground process group. Traversing
only live parent links misses that child during TERM/KILL cancellation. Format
118 stores group identity in background/pipeline launch frames. Group selection
uses that identity; restore validates launch/inheritance consistency, including
orphaned members. bg continuation also covers stopped orphaned members. Six new
tests and all 2,328 package tests passed before adding an independent-orphan
isolation regression. Lint/source/test typechecks and build pass. Eight actual
process restarts cover orphaned group members before and during TERM/KILL
cancellation, preserving single launches and budgets. Isolated delivery follows.

Native foreground-stop investigation: out/durable-foreground-stop-native.json
records all-stopped and mixed completed/stopped pipeline behavior, plus a single
subshell. Bash returns control and installs a selectable job without changing
$!; observed stop status follows the first pipeline process (including completed
status plus 128), then fg/bg continues the same processes. This remains to be
implemented for directly launched foreground commands/pipelines. Terminal
ownership/automatic TTIN/TTOU is also still unfinished. The goal remains active.


Process-group persistence delivery verified: local 5538ae0b92 became remote main
a64769687c58359c75ac35002fc6f1f5988224f2. Isolated build/lint/all 2,329 tests and
eight feature process restarts passed. CI 51771191366 succeeded, publishing
0.0.158. Downloaded gitHead and SHA-512 matched; installed group/fg/bg tests,
seven background restarts and eight orphan-group restarts passed. Worktree removed.
Integrity: sha512-aOoFuJxlkbXJsVdR8iskuPe72l6DHpOYtETSK7E2f5IzNapNB9XKB31Z60NSmvJOK1uNAkrQeocKD8vpu6I3SQ==.

Direct foreground pipelines now use an explicit foreground-wait AST frame when
monitor mode is enabled. A launch scope owns their existing streaming stage tasks;
a stop returns control and retains those tasks as a selectable job. Format 119
retains foreground launch intent and the precise command index, so pipelines in
and/or lists display and resume only their own command. $! stays unchanged.
Negation applies to the original wait; later fg gets the raw pipeline result.
The launch-time pipefail option survives later parent option changes.

Fifteen new tests and all 2,344 package tests passed before one additional display
hardening regression. That test exposed function-shaped extra job properties
being mistaken for a function target; display now selects the AST job target
using its script reference. Sixteen focused tests pass, covering mixed/all stop,
fg/bg, command positions, monitor-mode streaming/early reader closure, root
TERM/KILL with EXIT substitution, option/negation behavior, forged snapshots,
function/substitution scopes and preserved $!. Sixteen actual process restarts
cover initial launch, stop, continuation and captured results for ordinary,
negated, pipefail and later-and/or-command pipelines. Final checks and delivery
follow. Direct single-command/subshell stop promotion and terminal ownership/
automatic TTIN/TTOU remain unfinished. The goal stays active.


Foreground pipeline delivery verified: local 39f55991b3 became remote main
54aea1cfa625de1b70c88c468468f3e40f734d02. Isolated build/lint/all 2,345 tests and
sixteen feature process restarts passed. CI 51772726787 succeeded, publishing
0.0.159. Downloaded gitHead and SHA-512 matched; 35 installed tests, seven
background restarts and sixteen foreground-pipeline restarts passed. Worktree removed.
Integrity: sha512-DUr+D6+bwFYBd/+nkWuAvx2E8JKkhAfVSeJjruKZbCqpPaQhKn4Eg9WR2GF3d9yuyxBZW+h2fn3yJLOB9gtefg==.

Foreground ownership now also covers external commands and subshells in monitor
mode; builtins and functions keep their calling environment. Format 120 expands
the permitted foreground launch targets. Command expansion and redirection stay
before the fork boundary; saved prefix values and open files remain with the
stopped child after its calling function returns. Negation applies to the original
wait, while later fg observes the raw result. Exec replacement stays in its owner.

Nine focused tests cover simple/subshell/negated stops, retained function-prefix
values and renamed open output, running opaque invocations, direct root EXIT
commands, TERM/KILL cancellation and escalation during EXIT cleanup. The new
TERM case exposed inherited foreground-frame validation looking at a child's
empty job table: it now uses the next launch scope's saved environment. All
2,349 tests passed before adding the last five focused regressions; final checks
follow. Sixteen fresh-process restarts cover launch, stop, continuation and result
for single commands, subshells, negation and opaque pending invocations, preserving
single launches and budgets. Terminal ownership/automatic TTIN/TTOU and the other
documented compatibility gaps remain unfinished. The goal stays active.


Nonterminal read-option parity is now implemented from recorded native probes:
-e/-s are accepted, -p/-i consume attached or separate operands without displaying
or inserting them, and missing operands return status 2 without assigning input.
Argument expansions still execute once. No terminal capability or new saved flag
was added: current descriptors are nonterminal in both this core and the aggregate
runtime. Eight every-boundary tests and the maintained read suite pass, plus lint,
source/test typechecks and build. Three fresh-process restarts cover before input,
before assignment and after assignment, retaining expansion counts and input
budgets. Snapshot format stays 120. Isolated delivery follows; actual terminal
ownership/input and timed reads remain unfinished.


Foreground command delivery verified: local fe7e5a42b0 became remote main
480ba3591df65c24c0d9039685f0f23bbcae6d49. Isolated build/lint/all 2,354 tests and
sixteen feature process restarts passed. CI 51773818812 succeeded, publishing
0.0.160. Downloaded gitHead and SHA-512 matched; installed command/pipeline/fg
tests, seven background restarts and sixteen command restarts passed. Worktree removed.
Integrity: sha512-NYE9ocq5xP8ikBwq7tP9pxuVNrMjVKLPxzI4WvFI/pg57druSrMALSv2ZSQQoJMsoghUA8nryyoVcAjIPqeBIQ==.

Nonterminal read-option delivery verified: local b1f9ac5b84 became remote main
c71c720d34cf9db38b5698b9d9d22476aeed128c. Isolated build/lint/all 2,362 tests and
three feature process restarts passed. CI 51774648404 succeeded, publishing
0.0.161. The CI watcher briefly received jobs-endpoint 404; a subsequent run query
confirmed success, and registry metadata then exposed the version. Downloaded
gitHead and SHA-512 matched; installed read suites, seven background restarts and
three nonterminal-read restarts passed. Worktree removed.
Integrity: sha512-yAmHWkCiDc1pRB3Obt9ot789FCqdfH9NBBna4FlCZ+CgmSq99kHwWygo9pnbhajEKD8i0u5HAz0BDdJfOOEu+w==.

Captured stdin now accepts text or Uint8Array, copies supplied bytes and retains
one shared cursor in snapshot format 121. Restore uses captured input rather than
replacement constructor input. Input remains a separate static description from
here-documents and the empty default descriptor. Monitor-mode background jobs
inherit the caller's input; unmonitored background jobs retain empty default
input, matching fresh native probes. Read-only writes reject normally.

Seven new tests and all 2,369 package tests passed before adding a descriptor-copy
regression. Eight focused tests now cover byte ownership, read cursor recovery,
EOF, background mode, bounded streaming, cumulative input quotas, forged cursor
rejection and descriptor copies surviving closure of fd 0. Six fresh-process
restarts cover builtin read before/after assignment and pending pipeline reads,
writes and completion. Explicit pending-I/O recovery preserves two launches and
raw bytes through the pipeline; quotas do not reset. Lint/typechecks and build
pass; isolated delivery follows. Live input streams, terminal ownership/input,
timed reads and other documented gaps remain unfinished. The goal stays active.


Captured stdin delivery verified: local 6fbfcafe78 became remote main
a51cf1eddf9a893a70bd0a5ce9d1ed563a698848. Isolated build/lint/all 2,370 tests and
six feature process restarts passed. CI 51776060202 succeeded, publishing 0.0.162.
Downloaded gitHead and SHA-512 matched; eight installed stdin tests, seven
background restarts and six stdin restarts passed. Delivery worktree removed.
Integrity: sha512-f184ClTQf/P3gLMOs56GmC+e3Lkhd5A6tU949P6uhyhaX01Sqk/4GhuTaabcA1CmmNsvJA6Eav2JbGbfVtO9pQ==.

Timed reads now retain absolute deadlines in AST read frames (format 122).
Native probes establish decimal option parsing, zero-timeout readiness without
consumption/assignment, TMOUT defaults, partial-input timeout status 142, and
regular-file exemptions. The scheduler arms only the earliest active blocked
read deadline and clears its timer on wake/pause. Pauses, signal handlers, stops
and process recovery count toward the deadline; completed input keeps its result.
Clock alignment across restoring hosts is required; timer precision is host-owned.

Eighteen focused tests cover every-boundary restores, pipe readiness/EOF,
partial scalar and array assignments, subscript effects, forged deadlines,
regular-file cursor reuse, default overrides, paused waits, scheduler wakeups,
USR1/STOP, and errexit cleanup. All 2,383 tests passed before adding the last five
focused regressions. A signal closing fd 0 before a zero-timeout poll reproduced
a false success; poll execution now rechecks descriptor readability. Four actual process restarts cover before input, partial
input, timed-out assignment and recorded completion, with explicit reconciliation
of the pending producer and retained input ceilings. Final isolated checks and
publication follow. Live input streams and terminal ownership/input remain open;
the goal stays active.


Timed-read delivery verified: local 8d59d47d5d became remote main
2a76bf5566d735e5387a828491c5bef364c573d5. Isolated build/lint/all 2,388 tests and
four feature process restarts passed. CI 51777390299 succeeded, publishing
0.0.163. Downloaded gitHead and SHA-512 matched; installed read suites, seven
background restarts and four timed-read restarts passed. Worktree removed.
Integrity: sha512-m1ah4yivnuY8Fn28a0FYi9fC2ugZCGaFk1wr0v6AIhgjlzJzU141haYPKcI10pcuwNpExTdZUOneq3ioVbv88Q==.

Further native probes exposed zero-timeout polls incorrectly requiring read
access. Bash permits any open descriptor: write-only regular files report ready;
pipe writers report ready only after reader closure. Captured output sinks report
not ready without diagnostics. Six regressions reproduce the distinctions and
restore at every boundary, alongside the existing timeout tests. Descriptor
closure by a signal still reports an invalid fd. The closed-reader test initially
waited for an unobservable intermediate state; synchronizing on before-pipe-close
makes it deterministic without sleeps. Format remains 122. Publication follows.


Read-poll correction delivery verified: local 86e4cf8527 became remote main
f5362bd402876c2b06d00b5e531e1affd378924a. Isolated build/lint/all 2,394 tests and
six feature process restarts passed. CI 51778424743 succeeded, publishing
0.0.164. Downloaded gitHead and SHA-512 matched; installed timeout tests,
seven background restarts and six poll restarts passed. Worktree removed.
Integrity: sha512-UEZJs2nvesLpF6ZN9J+Piv5FyWZsyI8dvmrQBRDHpmoZ1UhW+gk+ozHv5EFlUFLGQiwZKORFp0pZL6iY4oQF2Q==.

The let builtin now uses an explicit expression cursor and saved ArithmeticState
(format 123), preserving per-expression entry/completion and pending writes.
Ordinary argument expansion completes first; arithmetic errors stop later
expressions. Subscript substitutions use existing reference frames. Native probes
confirmed prefix-variable write persistence and that RHS mutations precede array
subscript commands; those commands inherit the updated exported prefix values.
Nounset exits retain Bash's top-level 127 versus child-shell 1 distinction and
preserve an existing EXIT status. A dedicated fatal let unwind origin survives
removal of its completed expression frames.

Twenty focused tests cover expression ordering, lazy operators, overflow,
bases, errors, functions/subshells/pipelines, arrays, substitution counts,
prefix environment, help handling, signals during a pending write, validation,
budgets, errexit and nounset cleanup. All 2,408 tests passed before the latest
prefix-environment assertion, five nounset-scope regressions and a parameter-default
assignment regression. `${x:=2}` inside a let array subscript now updates the
temporary prefix binding as well as the persistent variable, matching native Bash. Ten process
restarts cover expression entry, pending writes, expression/command completion
and fatal unwind, retaining arithmetic limits. Final isolated delivery follows.
Live input remains open: generic host iterators do not provide non-consuming
readiness or serializable pending reads; their acceptance offsets and explicit
reconciliation must be settled before adding that capability. The goal is active.


Let delivery verified: local 6e76d66bfa became remote main
3992e8a5810b3b428f5d219f58fd082ed01602e3. Isolated build/lint/all 2,414 tests and
ten feature process restarts passed. CI 51779542835 succeeded, publishing
0.0.165. Downloaded gitHead and SHA-512 matched; twenty installed let tests,
seven background restarts and ten let restarts passed. Worktree removed.
Integrity: sha512-bFrjvzHvcL7H162fNG5OfIqQVG3ZEf2G8T5J4hcIz3MLvYCD+q20wid6KbJ2Mfsvc9Zm+GD+1On9g4N3k2Z+Ag==.

Device-readiness investigation found an existing SafeFS probeRead capability in
the pinned dependency. Four failing device-overlay tests reproduced ignored
ready/blocked/unknown results and incorrect polling after cached bytes ran out.
Read now probes the retained handle without consuming data or changing its
cursor, and uses saved read-ahead first. Explicit unknown never falls back to
regular-file assumptions; absent support/ENOTSUP falls back only for regular
files. Invalid results, backend errors and cancellation fail before a poll result.
Thirteen device tests plus the 24 timed-read tests pass; final checks follow.
Six process restarts explicitly rebind the host's known descriptor, preserving
cached bytes and completed observations even when readiness changes on restore.
Format stays 123. Positive-timeout handling for special-file backend reads still
needs investigation: current file timeout exemption covers all file descriptions,
and a host filesystem read awaits atomically. Live input ownership/reconciliation
and terminal behavior remain open. The goal stays active.

Device readiness delivery verified: local e3664f8b6b became remote main
526f0fcafc43aaf98473422b77dfc8b8183550ec. Isolated build/lint/all 2,427 tests and
six feature process restarts passed. CI 51780933093 succeeded, publishing 0.0.166.
Delivery worktree removed. Downloaded gitHead and SHA-512 matched; thirteen
installed device tests, seven background restarts and six device restarts passed.
Integrity: sha512-cKPh1oagf20VK1O8BgQ71MWStpnjayF+eUtnzrUINFRonINZtVw41eBmGrysYRLs/tKn/DnL5Rjb3Jm5SZOJ3Q==.

Special-file timeout investigation reproduced read -t1 on /dev/zero ignoring
its saved deadline after restoration and exhausting the input quota. Only
regular files now receive the positive-timeout exemption. Pending device reads
receive a deadline cancellation signal, with long deadlines rearmed at the host
timer ceiling. Late successful bytes stay in descriptor read-ahead; earlier
partial input is assigned with status 142. Caller cancellation and unrelated
errors remain fatal. Eight tests cover expiry, cached late bytes, restore,
retained quotas, cleared timers, long deadlines and error identity. No snapshot
shape change (format 123). General pausing/recovery of in-flight filesystem reads
and live-input ownership remain open: a backend read still settles atomically
before the next boundary. Build/lint/all 2,435 tests and six actual process
restarts passed, covering pre-read expiry, timeout assignment, cached late bytes
and completed reads. Isolated delivery and publication follow.

Special-file deadline delivery verified: local d4920915e8 became remote main
6f4e74c524a42595cc894bb3902358818277047c. Isolated build/lint/all 2,435 tests and
six feature process restarts passed. CI 51781855255 succeeded, publishing 0.0.167.
Downloaded gitHead and SHA-512 matched; eight installed timeout tests, seven
background restarts and six timeout restarts passed. Delivery worktree removed.
Integrity: sha512-ZZQWh3dOiaCqjUXZKPOTf5mdQH1uPkVwq44JRnjaBg8df2Vjpvv1AL5OcoPQ4aOW8jnXIouxP9iZHVm0ZsOb7g==.

A failing device-read pause regression confirms that awaiting a backend read
inside the AST scheduler prevents pause acknowledgement. Work in progress moves
reads into retained operations with prepared/started/completed receipts, explicit
fresh-host reconciliation and bounded reservations. This is not yet delivered.

Pending file reads now carry operation IDs and prepared/started/completed
receipts in descriptor state (format 124). Backend reads run as retained host
capabilities; the scheduler keeps servicing signals, pause requests and sibling
tasks. Completion is accepted at after-file-read, including an explicit EOF.
Live transfers verify exact receipt identity; fresh hosts supply explicit
fileReadRecoveries. Reconciliation may return already consumed bytes even after
the original deadline expires. Same-descriptor writes wait and retain queued
shell output. A fresh-host queued-write regression exposed deferred recovery
not being started by a waiting write; the corrected path now activates it.

Seventeen focused tests cover pause stability, pipeline progress, live transfer,
prepared/started/completed recovery, EOF, expired deadlines, receipt validation,
memory reservations, registered-command input, cancellation, KILL cleanup,
queued diagnostics and invalid reconciliation. Six actual process restarts
exercise each read phase, EOF and overdue device input with retained budgets.
Build/lint/all 2,452 tests pass; isolated delivery follows. Non-input filesystem
operations remain atomic between boundaries; terminal input/job control and
the remaining Bash compatibility work are still open. The goal stays active.

Pending-read local d37e60204fc was isolated as 6ee7337bc05, tested, rebased and
pushed as bab753eb95b0273c84b51e095e55bd8569940c34. Delivery checkout removed;
CI 51783965350 succeeded and published 0.0.168. Downloaded gitHead and SHA-512
matched; 25 installed read tests, seven background restarts and six file-read
restarts passed. Integrity:
sha512-m6YSybsPe7eQK2O1NUqSU84HGXWIw8eYF1lel2bkL7eh7bvanN4xgzhXevcQDEcH8VRb1mIkzTlQoCNnL+FMFw==.

Live default stdin now accepts the existing FileBinding capability, with its
lifetime transferred after constructor validation. It reuses descriptor reads,
polling, deadlines, pending-operation recovery, shared cursors and cleanup.
Restoration ignores replacement stdin without adopting it. Seven focused tests
cover aliases, validation/ownership, untouched replacement handles, binary
streaming pipelines, background inheritance and device readiness. Format stays
124 because this uses the existing retained-file state. Build/lint/all 2,459
tests and six actual process restarts pass; isolated delivery follows.

Live stdin local 620b1e86cc8 was isolated as 902ed0192362cd53a6a39792820b5a0a375f9975,
checked, rebased and pushed as a2fe06ecfb5afbf472656cafdbd9c70646368764.
Delivery checkout removed. CI 51784650623 succeeded, publishing 0.0.169.
Downloaded gitHead and SHA-512 matched; seven installed stdin tests, seven
background restarts and six live-stdin restarts passed. Integrity:
sha512-iNqmh6y2RpAOiemgyI/g8hbVCv1jxyvMOg7aROqWptLRcjfy7VWpV6PMJBFTI39BxZ/rGXJ40ZuHLDcqdHjDEA==.

Native Bash probes reproduced read option bugs: -N2 -n1 must retain exact-count
semantics; numeric operands accept surrounding C whitespace and signed zero,
but reject values above INT_MAX; each -u validates its descriptor in order.
The parser now retains exact mode, accepts that numeric grammar and checks the
supplied descriptor table while parsing. Snapshot validation enforces the same
numeric range. Fourteen focused tests include every-boundary restoration,
invalid early descriptors before later flags/zero-timeout/count-zero modes,
preserved unread input and rejected forged frames. Build/lint/all 2,473 tests
and six actual process restarts pass. Format stays 124; isolated delivery follows.

Timeout-conversion probes found that Bash rounds at the seventh fractional
digit; the previous truncation turned .0000009 into a non-consuming zero poll.
Further native probes establish signed-64-bit whole seconds and an unsigned
fraction: -.1 is positive fractional time, while -1.1 rejects; whole-second
overflow wraps before the negative-seconds check. The parser now matches those
observations and keeps its existing safe deadline ceiling. The decimal fixture
matrix covers rounding, zero fractions, signed fractions and wrap boundaries;
three checkpoint tests verify fractional carry to exactly one second and expiry
without consuming input. Full checks and fresh-process verification follow.

Timeout conversion build/lint/all 2,476 tests and ten actual process restarts
pass, including tiny positive deadlines, rounding carry, signed fractions and
integer wrap. Isolated delivery follows. Read-option local 9d4a2385734 was
isolated as aeae0d74e68e4b1fdc49eac024b32a645a758def and delivered to remote main
7a94ff758d0fba4ccfaebc6fae8f56f6a417e41e. Its delivery checkout is removed;
CI 51785396903 succeeded, publishing 0.0.170. Downloaded gitHead and SHA-512
matched; fourteen installed option tests, seven background restarts and six
option restarts passed. Integrity:
sha512-xvM9vJ/PdB9bdqV8o9LwyVsAiLObDeHe75Adou336GWanNyXekWRVGTET4rQDQYbmp+56qJj03eUhDbmTJj+cw==.

Timeout conversion local ea446d7def5 was isolated as 4996043770905536651e422c4a7295111f4bb172
and delivered to remote main fbeaf44439c24759b3440b2faef7c47d56005141.
CI 51786032555 succeeded and published 0.0.171. Downloaded gitHead and SHA-512
matched; installed timeout tests, seven background restarts and ten timeout
restarts passed. Delivery checkout removed. Integrity:
sha512-piot0Q2yCZp3qJqUQ5kL7sseGRc3N+vk2zuYcK4/IBxdg1Qgx2kZkTQ0IacopVvXBqtUInJAAK0o6+kmB6MzuA==.

Mapfile/readarray now use serializable record and callback AST frames. The
implementation covers delimiter/strip, skip/count/origin, descriptor and callback
options; temporary prefixes; raw bytes; NUL truncation; unsigned index wrap;
shared pipe/device input; and regular-file read-ahead synchronization. Callback
commands retain their own boundaries and control flow. Native probes exposed
callback-specific errexit, fatal parameter/nounset statuses, recoverable arithmetic
expansion errors and detached destination behavior; focused regressions now cover
those paths, including EXIT ordering and local/subshell shadowing.

Sixty-eight focused tests cover every-boundary restoration, invalid options
before consumption, file mutation visibility, three-byte streaming pipelines,
retained-buffer budgets, signal-time destination replacement, raw callback
quoting, device pause/ownership transfer and forged snapshots. Fourteen actual
process restarts compare final output, variables, commands and input counts
against uninterrupted runs. Full 2,544 tests and build pass; lint/typecheck and
isolated delivery follow. Snapshot format is 125. Package remains unhooked;
terminal ownership and remaining Bash compatibility work continue under the
active 96-hour goal.

Mapfile local 1b63554b98 was isolated as 5ec34b07b30037f81572d42081ecd85e65ad1d2c,
passed build/lint/full tests and fourteen process restarts, and was delivered as
3ffa344907e5c6e9797a2f313337f2a8e680e3b3 on remote main. Checkout removed;
CI 51788320031 is publishing. Artifact verification remains pending.

Follow-up native probes show mapfile's descriptor selection and input failure
are distinct: explicit -u validates openness, but a closed default descriptor or
a write-only descriptor produces successful empty input. A callback closing its
input ends collection after the current record. Four failing durable cases
reproduced those differences. Dispatch now retains the ordinary mapfile frame,
and local EBADF at input is treated as EOF. Unexpected backend failures still
fail closed, including backend-origin EBADF. Eight focused descriptor tests
and the existing mapfile suite pass; build/lint pass. Eight process restarts
and isolated full checks follow. Snapshot format remains 125.

Mapfile CI 51788320031 succeeded, publishing 0.0.172. Downloaded gitHead
and SHA-512 matched; all 68 installed mapfile tests, seven background restarts
and fourteen mapfile process restarts passed. Integrity:
sha512-ZegKrKzzvpnaWft8scgZs/ZSdnQ72ufNGSvpRqubmboMtuM9+pjxwFPyCisYA4odBPfGJwK6NhB9s6b3kW66RQ==.

Closed-input local d6f23cea02 was isolated as fdfe54fee92ceb91f61cb07ecb5b6a7ac8da5aaf,
passed build/lint/all 2,552 tests and eight process restarts, and delivered as
736cc989c1f85615d1d322ee10bb9494da17c750 on remote main. Checkout removed;
CI 51788694144 is publishing. Downloaded-artifact verification remains pending.

Closed-input CI 51788694144 succeeded and published 0.0.173. Downloaded
gitHead/SHA-512 matched; eight installed descriptor tests, seven background
restarts and eight descriptor process restarts passed. Integrity:
sha512-dYTaupxCUO9aYxJmlS0JGxWAvMdaMXpGk8/WS/PB2lKHeaYSb6ycxch4cGA0vJZSbFV1cOmncxjuxSlFgthwkw==.

Umask implementation now retains a shell-scoped numeric mask and a prepared
invocation's captured mask (snapshot format 126). Native Bash 5.2 probes show
octal inputs through 07777 with permission-bit truncation, simple rwx symbolic
clauses, printable/symbolic output, and rejection of copy/X/special-bit symbolic
forms. Redirections supply masked creation modes. Registry handlers receive
SafeFS's existing scoped filesystem with the captured mask and Contracts
creationUmask metadata; explicit modes preserve the filesystem API semantics.

New tests exposed command filesystem handles surviving uncooperative handlers
after abort/KILL. Live invocation scopes now have retained cleanup ownership;
cancellation releases scopes independently of handler settlement. The existing
recovery test now verifies a write through the recovered scope reaches the host
filesystem instead of requiring raw object identity. Full 2,586 tests, build
and lint pass; final cleanup-error regression and eight process restarts follow.
This remains uncommitted while the last checks finish.

The cleanup-error regression passes and preserves both the handler and release
failures. Eight actual process restarts pass, including prepared/started/pending-IO
invocations whose saved mask differs from the shell mask after a signal. The
final suite has 35 umask tests; isolated full validation and delivery follow.

Umask local 33b5be390b was isolated and delivered as
cece110217646fac3ea4447690068d028002b7b2 on remote main after build/lint/all
2,587 tests and eight fresh-process checks. Checkout removed. Owning CI
51790085076 is publishing; downloaded-artifact verification remains pending.
Six additional recorded Bash comparisons for nested mapfile, temporary local
bindings, global declarations and detached replacement arrays also match while
restoring at every event. No code changes were needed for those probes.

The terminal investigation still finds only generic SafeFS ioctl support and
no shared termios/process-group ABI in SafeFS or Contracts. Terminal pilot and
Toolcraft have UI terminal drivers, which are not shell descriptor contracts.
Next work must supply explicit terminal capability semantics rather than infer
terminal ownership from a character-device type. Other remaining scope includes
getopts/OPTIND mutation, readonly/nameref attributes, command/builtin/type lookup,
process substitution and host process parameters. The 96-hour goal stays active.

Umask CI 51790085076 succeeded, publishing 0.0.174. Downloaded gitHead and
SHA-512 matched; 35 installed umask tests, nine installed recovery tests, seven
background restarts and eight umask restarts passed. Ninety recorded symbolic
permission cases also matched Bash. Integrity:
sha512-a1Er8I6JDZ2oYvVKnepNH+odaDlsIJA6543fRoz89eILwHfqajWqmNTtODoHF0Vi0IYm1yZzGaazWgwloi/SxQ==.

Command/builtin/type resolution now uses saved AST resolution modes and lookup
operand cursors (snapshot format 127). Fifty-five tests cover function bypass,
nested modifiers, options, temporary assignments and splitting, control flow,
exec, mixed lookup statuses, signals, snapshot rejection and one-byte pipes.
The initial red suite reproduced all missing behavior. Build/lint pass; the
full suite passed at 2,630 tests before twelve additional edge cases. Nine
actual process restarts preserve modifier selection, prepared/started/pending-IO
invocations, lookup output, invocation counts and command budgets. Registry
names remain the sole executable authority; hosted builtins are listed only
when supplied. Isolated full validation and publication follow.

The additional native lookup matrix exposed `type -ap` status handling: known
functions/builtins/keywords still count as found when path-only output is empty.
A failing regression reproduced it; only `-P` now forces external-only matching.
The final feature suite has 58 tests. Sixty recorded Bash lookup cases match
with restoration at every boundary. The previous isolated run passed all
2,642 tests; the three regression additions are included in final revalidation.

Command lookup local 4aedee223f was isolated, revalidated with build/lint/all
2,645 tests and nine process restarts, then delivered as
fc21b1bfc5cd90941a61e329ff27081732cf8ebc on remote main. The rebased package,
workflows, isolated helper and Node version matched the tested tree. Checkout
removed; CI 51792239398 is publishing. Downloaded-artifact verification follows.

Next getopts investigation: 29 native cases are recorded in
out/durable-getopts-reference.json. Assigning OPTIND=1, reading 1, exporting or
declaring it, and direct scalar arithmetic assignment reset a partially consumed
option cluster even when the scalar value remains 1. Arithmetic OPTIND[0]=1
retains the cluster cursor, while shell OPTIND[0]=1 resets it. Values above 1
can preserve the cluster offset. Positional or explicit argument replacement
uses the saved character offset in the replacement token. local OPTIND=1 must
save/restore the outer scanner along with the binding; temporary prefixes also
have scanner effects. Existing durable writes and local restoration are split
across scalar, array, arithmetic, read and declaration paths, so comparing only
the final OPTIND string at getopts entry is insufficient. No getopts source
changes have been made yet.

Command lookup CI 51792239398 succeeded and published 0.0.175. The downloaded
artifact's gitHead and SHA-512 match the published receipt. All 58 installed
resolution tests, seven background restarts and nine command-resolution process
restarts pass. Integrity:
sha512-vQCxfXkpSe/bcRX7jApc3guTmEuTu2o0z3UZSZfYbHBmXbOZaQbgbMYgekL2fZKRF1cMb156LMBVtfPSZpTYEg==.
The package remains unhooked. The 96-hour implementation/testing goal stays active.

Getopts implementation now has a saved scanner cursor, scan result and separate
OPTIND/OPTARG/destination publication phases (snapshot format 128). Recorded
Bash fixtures cover clustered flags, explicit/positional inputs, silent and
verbose errors, byte options/arguments, invalid destinations, local and prefix
bindings, changed input vectors, scalar/array/read/mapfile/arithmetic/declaration
writes, and diagnostic ordering. Initial OPTIND/OPTERR bindings are initialized
at 1, including imported variables, with the initial OPTIND integer attribute.

Integer OPTIND assignments now use explicit integer-value AST frames. They
retain arithmetic side effects, errors and budgets across snapshots. New local
bindings and unset remove the initial attribute; local exit restores it with
the saved cursor. General declare -i/+i, readonly and nameref support remain
pending variable-attribute work, rather than being claimed by this change.

OPTARG successful-flag clearing now retains binding/export state and null array
entries. Native Bash 5.2 segfaults when expanding a null-valued OPTARG array;
the durable representation keeps its keys/count and uses an empty expansion
value, while matching noncrashing declaration/scalar observations. Snapshot
validation rejects forged null keys, scan results, cursor shapes and converted
integer results. Signals may interrupt publication without rescanning.

Local build/lint and all 2,790 tests passed, plus twelve actual process restarts.
Subsequent review validated that declare/local OPTIND (including -g), even
without an assignment, resets the scanner; export without assignment does not.
Nine added regression cases pass after the fix. Final isolated validation and
delivery follow. The package remains unhooked and the 96-hour goal stays active.

Getopts local d810b64ae5 was isolated and revalidated with build/lint, all
2,799 tests and twelve fresh-process checks, then delivered as
77b7af637fae6101da7b04071768962e2f8bfcde on remote main. The relevant rebased
source tree matched the tested tree and the delivery checkout was removed.
CI 51795890750 succeeded, publishing 0.0.176. The downloaded gitHead and
SHA-512 matched; all 154 installed getopts tests, seven background restarts,
and twelve getopts restarts passed. Integrity:
sha512-JRTNxEaVnm1TvxwkOM9dqPf6bmlqRIO/xH9dpbaKCBGOewCggf1Ed5SBB+x7UklGxLI93MXjhFSj/7/MHDrP/g==.

General integer attributes are now under implementation. The initial 47 recorded
Bash cases failed before support and pass with saved integer bindings, scoped
metadata and existing integer-value frames. An initial full run passed 2,846
tests. Additional recorded cases cover listings, arrays, prefixes, nested scopes,
getopts null clearing, wait destination unsetting and arithmetic side effects.
This increment is not yet committed or delivered. Readonly/nameref attributes,
terminal ownership, process substitution and host process parameters remain open.

Integer attributes now use a saved name set, local binding metadata and isolated
global writes (snapshot format 129). `declare`/`typeset`/`local -i/+i`, arithmetic
append, scalar/indexed/associative writes, temporary prefixes, read/mapfile,
getopts, wait unsetting, export/listing/transformation output and child scopes
are covered by 151 recorded native cases. Five recovery tests cover malformed
metadata, signals between evaluation and publication, retained subscripts,
budgets and descriptor assignment. Thirty-six additional native cases cover
indirect array vectors, discovered while checking integer attribute transforms.
The resolved vector target now survives checkpoints through splitting, substring,
replacement and transformation operations; scalar indirect array references
remain a separate unfinished requirement.

Local build/lint and all 2,991 tests passed. Twelve actual process restarts
preserve integer values, scoped attributes, arithmetic side effects and command
ceilings. Isolated validation and remote delivery follow. The 96-hour goal stays
active; readonly/nameref, terminal ownership, process substitution, scalar
indirect references and host process parameters remain unfinished.

Integer attributes local d5f129f334 were isolated, built/linted/tested afresh
(2,991 tests and twelve process restarts), and delivered as
d72d01b1885984e00a1a450d61d9eb49bf8d09e2 on remote main. The relevant source
matched the tested tree. Checkout removed. Owning CI 51797964301 is publishing;
downloaded-artifact verification follows.

Next investigation recorded 21 native scalar indirect-reference cases in
out/durable-indirect-scalar-reference.json. `ref='a[i++]'` evaluates the subscript
once; associative keys expand variables, indexed keys can run substitutions,
and negative indices select from the current array. `${!ref:=assigned}` rejects
an unset scalar array target instead of assigning it. Nounset on an absent
array element returns 127 (ordinary indirect scalar nounset currently returns
1). Array attribute transforms use the base variable's attributes and selected
element value. Invalid trailing syntax must reject before any parsed commands
run. Implementation should reuse the saved parameter/index evaluation phases,
with a validated dynamic assignment AST for the selected subscript. The
original parameter source and resolved-reference source must remain distinct
in snapshots. No scalar indirect-reference source changes have been made yet.

Integer CI 51797964301 succeeded and published 0.0.177. The downloaded artifact's
gitHead and SHA-512 matched the delivered revision. All 192 installed integer
and vector tests, seven background restarts and twelve integer restarts passed.
Integrity:
sha512-huSOUIn2v1lWJWPOez85Ezm3nfzwEiUx2iYESxJ9HF6oRdT+jSzdBre9S8wPvfWHJqsmoQwT5WUfi+1qs680/Q==.
The package remains unhooked. This is verified progress within the active
96-hour implementation/testing goal, not completion of the remaining scope.

Scalar indirect-array references now use explicit AST frames (format 130).
The original target, dynamic assignment source, expanded subscript, arithmetic
state, array kind, selected key and lookup pass survive snapshots. Bash's
operator-dependent second lookup is retained without repeating completed work
on restore. Nounset, parameter errors and arithmetic unwinds retain EXIT cleanup.
Raw-byte keys and source text survive recovery. An admitted index write retains
its evaluation mode if a signal changes the array type. Malformed targets must
match the entire parsed array label before any embedded command can execute;
comment suffixes and command prefixes cannot smuggle a partial reference.

The increment includes 166 recorded Bash cases and 17 recovery tests covering
forged metadata, quotas, signals, raw bytes, streaming pipeline tasks, background
tasks and scoped functions. Fourteen separate-process checks cover original
target, substitution, invocation/write/completion, arithmetic publication, both
lookup passes, transformation, raw keys and error/unwind boundaries. Final checks
and isolated delivery follow. The package remains unhooked; readonly/nameref,
terminal ownership, process substitution and host process parameters remain open.

The prior documentation receipt's Pages run 51798502295 succeeded. Its root
Package CI 51798502257 failed: five markdown-reader heading cases and 22
toolcraft-design-rust Markdown renderer/parser cases. The durable owning run
51797964301 and published artifact checks succeeded; root CI is not recorded as
passing. These root failures require separate current-source investigation.

Final local build/lint and all 3,174 tests passed, followed by fourteen successful
separate-process restarts against the rebuilt distribution. Isolated validation
and delivery are next; this increment has not yet been published.

Indirect references local 7609e05be9f were isolated, rebuilt/linted/tested afresh
(3,174 tests and fourteen process restarts), then delivered as
af3ffd80c51b1e125558322a25a77604b2582cc3 on remote main. The package and workflow
sources matched the tested tree; the delivery checkout was removed. Owning CI
51801031140 succeeded and published 0.0.178. Downloaded gitHead and SHA-512
matched, and all 183 installed feature tests, seven background restarts and
fourteen indirect-reference restarts passed. Integrity:
sha512-YLECd4ckzqiz86IZXp/NJ702qh4fAFyoUXR4SA9jvWEuCkeyu+U+To7ggxgQBce/szhnXE3d9vsmxcImmqTPoA==.
Root Package CI 51801031136 and Pages 51801031163 were still running when this
receipt was written. They are monitored separately from the owning publication.

The next investigation recorded 55 native readonly cases in
out/durable-readonly-reference.json and out/durable-readonly-order-reference.json;
51 observations differ from the current implementation. No readonly source
implementation has been made yet. Plain assignments evaluate RHS/subscript
effects before rejecting and exiting the scope; a temporary command prefix
rejects before RHS expansion, then still executes its command. Declaration
operands expand words but reject before integer evaluation. Local declarations
cannot shadow an existing readonly binding. Other attributes, including scalar
to array conversion without assignment, can still change. Arithmetic commands
return a failure while arithmetic expansions exit; read stops at the first
protected destination, keeping earlier assignments. Getopts rejects protected
OPTIND/OPTARG writes but still advances its scan, whereas a protected destination
returns status two. Function protection, unset, arrays, listings and scoped/global
attributes also need coverage. Implement these as explicit saved failure phases,
with signal tests around admission/publication, rather than a generic setter
exception. The package remains unhooked and the 96-hour goal remains active.

Readonly investigation produced 55 failing checkpoint tests, retained temporarily
in out/durable-readonly.test.ts until implementation begins. While tracing its
write paths, the shared dynamic-target parser exposed the same partial-reference
problem already fixed for indirect expansion: read and wait -p could execute
substitution commands from malformed names such as a[$(effect)]= #ignored[1].
All eight read/wait reproductions failed before the fix; native Bash rejects
these targets without executing their substitutions. Runtime validation now
requires the entire parsed array label to match the target, and read/wait/named
descriptor snapshot validation requires the same source identity. Two snapshot
forgery tests cover comment suffixes, command prefixes and leading whitespace.
This is a separate atomic correction before readonly implementation. Format
130 remains unchanged because valid snapshot shapes are unchanged.

Indirect-release Pages run 51801031163 succeeded. Root Package CI 51801031136
failed and its failure log is retained for current-source investigation; the
owning durable publication and installed-package verification remain successful.

The target correction passed local build/lint, all 3,184 tests and six actual
process restarts at read/wait target admission, arithmetic writes and publication.
The previous receipt's root Package CI 51801539263 and Pages 51801539204 both
succeeded. The earlier source-run root failures were the same Markdown parser
and renderer cases; this does not establish those cases are fixed.

Target validation local ba45cc12341 was independently installed, built/linted,
and tested (3,184 cases plus six process restarts), then delivered as
4f6b115b519301266f6bf03b8025709eaae11dfb. Checkout removed. Owning CI 51802300878
succeeded and published 0.0.179; Pages 51802300843 also succeeded. Downloaded
gitHead and SHA-512 matched, and 26 installed reference/read/wait tests, seven
background restarts and six target restarts passed. Integrity:
sha512-8tCaTeB3RHtGZUwgh1lrSZLetAEFSVgT96Vl2nciR//g6hYy8XVyzV3GCO1cYqtWx/2di4y90/3MHHIx1Khg8w==.
Root CI 51802300834 remains monitored separately.

Auditing the remaining dynamic-reference compiler sites found the same issue in
unset's copied parser. Eight additional bare/-v regressions failed before the
fix; -f already skipped expansion. Native Bash silently ignores malformed names
with bare unset, but unset -v diagnoses them. The interpreter now delegates to
the shared exact-target parser and preserves that distinction through the
existing unset-name path. Its snapshot validator also checks the entire label.
All 3,197 tests, local build/lint and nine separate-process read/wait/unset
checkpoints pass. Isolated delivery follows. Snapshot format remains 130.

A separate compatibility investigation recorded forty quoting cases in
out/durable-reference-quotes.json; twenty differ from current execution. Dynamic
subscript strings treat $'key' and $"key" as the literal dollar plus quoted text,
selecting $key, rather than the direct-source ANSI-C/locale quoting behavior.
Nested parameter operands share this rule, but commands inside substitutions
still parse ordinary shell source (for example $(printf $'key')). The next fix
needs an explicit reference parsing context, carried in dynamic-source snapshot
identity and isolated from nested command parsing; simple text replacement is
insufficient. Readonly's 55 checkpoint fixtures remain saved in out, uncommitted.
No readonly or reference-quoting implementation is claimed yet.

Unset validation local 085cdc06e93 was isolated and reverified with build/lint,
all 3,197 tests and nine process restarts, then delivered as
b0270c7b25eb315e8c44f584aad21e68d81ff245 on remote main. The tested source and
workflow tree matched; checkout removed. Owning CI 51803046964 succeeded and
published 0.0.180. Downloaded gitHead and SHA-512 matched; 51 installed tests,
seven background restarts and nine read/wait/unset restarts passed. Integrity:
sha512-ds8UaqTu6q80wtC2YyPq3IW6gRt2ClbXmF7Hy6/jD2G7LkKGJIG4PiDr707IE08EzbNfCAhKzpVXatU1wQEnAQ==.
The earlier source root run 51802300834 failed; the current root run 51803047021
and Pages 51803046979 are still monitored separately.

Forty dynamic-reference quoting checkpoint tests now reproduce twenty failures
and twenty passes; the staged test source is retained in
out/durable-reference-quotes.test.ts, not in the published package. Ten direct
assignment/descriptor cases and ten direct-arithmetic/let cases were also recorded
in out/durable-reference-quotes-source.json and
out/durable-reference-quotes-arithmetic.json. Named descriptor syntax retains
normal source quoting, so its shared reference-parser call must not accidentally
use expanded-string quoting. Direct arithmetic expands source quoting before
its saved arithmetic-reference frames; let receives expanded strings. Nested
command substitutions must retain ordinary parsing in either context.
Readonly's 55 failing checkpoint cases remain in out/durable-readonly.test.ts.
Source changes for these next requirements have not begun. The goal is active;
the package remains unhooked and full compatibility is not claimed.


Dynamic-reference quoting now uses explicit AST parsing context. Fifty-seven
recorded Bash cases and six recovery tests cover expanded references versus
source assignments/descriptors, nested parameters/arithmetic versus commands,
identical text compiled in both contexts, forged context metadata, raw-byte
keys and signals before substitution and after key selection. The original
forty cases reproduced twenty failures before implementation. The first full
run found four regressions: ANSI-C re-encoding of raw arithmetic keys and
reference-source admission during error unwind. Existing failing tests drove
both corrections. Arithmetic keys now use literal quoting with bounded work.
Build/lint and all 3,260 tests pass, as do nine real process restarts through
source admission, read target/write, arithmetic publication, both indirect
passes, unset, error unwind and raw-byte evaluation. Snapshot format is 131;
this change is not published yet. Isolated verification and delivery follow.
Direct-source locale quoting remains pending, alongside readonly's saved 55
failing fixtures. No full compatibility claim is made.

Root CI 51803047021 failed in the separately tracked Markdown cases. Pages
51803046979 and receipt Pages 51803687457 succeeded. Receipt root CI
51803687908 remains running. These do not change the verified owning-package
0.0.180 receipt above.


Reference quoting local 19ed117c095 was installed and checked independently
(build/lint, all 3,260 tests and nine process restarts), then delivered as
ac8fa7e8dce8f3927684b41997bc5861c71ba40d on remote main. Tested package/workflow
inputs matched after rebasing the isolated checkout; that checkout was removed.
Owning CI 51805167156 succeeded and published 0.0.181. The downloaded gitHead
and SHA-512 matched; 139 installed tests, seven background restarts and nine
reference-quoting restarts passed. Integrity:
sha512-bz4AqN+l0Gpq7n+6/IqBccXCmKQUCpUUpbpRyUHlWrHHzVlyEIjl6IsWQVKIo49xDnMhCj/zMhfsAOUOGSXTuw==.
Receipt root CI 51803687908 failed in the same Markdown parser/renderer cases.
Source Pages 51805167077 was cancelled before jobs started; current root CI
51805167116 is monitored separately. The owning package release succeeded.

Additional native comparisons exposed a distinct remaining quoted-fallback
problem. Forty-two cases are retained in out/durable-reference-nested.json and
out/durable-reference-nested.test.ts. For a runtime target such as
b["${missing:-$"key"}"], Bash removes embedded double quotes from the fallback
before expanding it, so key=selected selects selected, not literal $key. Quotes
inside a genuine $(...) or ${...} are retained by that first extraction pass;
quotes inside text that only becomes $(...) after stripping are removed.
For example $"(printf "two words")" in such a fallback becomes $(printf two
words) and returns two. A tokenizer that only joins names across quote tokens
passed the initial 27 cases but failed the expanded corpus; that experimental
source change was removed, not delivered. The correct fix needs an explicit
operand extraction/dequoting pass that preserves original source offsets,
quoted closing braces and genuine nested expansions, before AST construction.
Bash 5.2 subst.c confirms the two passes in parameter_brace_expand_rhs and
string_extract_double_quoted (SX_STRIPDQ); downloaded source was removed.

The expanded corpus also validates a separate runtime-error issue: malformed
nested parameter expansions such as ${ke"y"} exit the scope with status one in
Bash, while the current synthetic-target parser catches them as invalid read
names and lets the enclosing script continue. This needs saved fatal-expansion
error behavior, distinct from rejecting malformed target labels. Retain both
reproductions when implementing the extraction pass. Readonly's 55 failing
fixtures also remain pending. Published format 131 stays unchanged; the full
96-hour goal is active and the package remains unhooked.


The fallback extraction fix is now implemented and under verification. An
isolated lexical pass finds the original operand boundary and removable quotes;
AST construction then uses the extracted units with original source offsets.
Genuine nested expansions retain their original syntax. Temporary parse state
is discarded without executing anything, and the outer reference label remains
unchanged. Seventy-three recorded Bash cases cover nested quotes, generated
versus existing substitutions, invalid names across read/unset/indirect/
arithmetic/wait, and skipped fallbacks. Explicit bad-substitution AST nodes
carry fatal errors to evaluation instead of converting them to invalid target
names. Their boundary and unwind frames survive restore and EXIT cleanup.
Three initial recovery tests cover effects once, offsets, raw bytes, forged
failure text and signals after error admission. All 3,336 tests, build/lint,
and eight real process restarts passed. A fourth recovery test now checks that
commands embedded in malformed parameter names never run; final focused checks
and isolated verification follow. Snapshot format is 132, not yet published.

Reference-release root CI 51805167116 failed; receipt Pages 51805942224
succeeded. Receipt root CI 51805942408 remains monitored separately.


Quoted operand extraction local 94c86b84dc was verified in an independent
checkout: build/lint, all 3,337 tests, and eight actual process restarts passed.
Tested package/workflow trees matched after isolated rebase; remote main received
d64790319e05170996fcb0345537ab081f2f869e, and the delivery checkout was removed.
Owning CI 51807851242 succeeded and published 0.0.182 (format 132). Downloaded
gitHead and SHA-512 matched; 163 installed tests, seven background restarts and
eight extraction/error restarts passed. Integrity:
sha512-OI+X6t5TWJFsiaJLID/pyPoPguiDKzEPS3qplqKHTOmW/ae7D7/S5KtHRqtV4MQw8brW02vSSMwvTUqafNRn3Q==.
Receipt root CI 51805942408 failed in the separately tracked Markdown
parser/renderer cases. Repository-wide CI is not reported as passing.

The next readonly increment implements function protection through declare and
typeset -fr. Forty-nine recorded native cases initially failed; the implementation
now prevents replacement/removal and clearing protection, carries flags through
child environments, prints function attributes, and honors errexit on rejected
definitions. Combined function -rx listing filters use either attribute, matching
Bash. Six recovery tests cover signals at definition/attribute boundaries,
streaming/background tasks, non-restoring child isolation, EXIT cleanup and
invalid snapshots. Ten additional native cases cover combined attribute filters.
Variable protection and the readonly builtin remain pending along with the saved
55 variable/readonly fixtures; this is an atomic increment, not full compatibility.
Format 133 is under verification and not yet published.

Local verification for function protection passed build/lint, the initial full
3,392-test suite, the final 65 focused tests after ten extra native fixtures, and
nine actual process restarts. Independent install/full verification is next.


Function protection local 0e060939ee passed independent install/build/lint,
all 3,402 tests and nine process restarts. The tested package/workflow inputs
matched after isolated rebases; a concurrent main update caused one ordinary
push rejection, then delivery succeeded as
7456ad7e628ce5ab7ec8db16a680b23a20f15737. The delivery checkout was removed.
Owning CI 51808992331 and root CI 51808992376 are monitored. Extraction root CI
51807851182 failed in the same Markdown parser/renderer checks; its Pages run
51807851269 was cancelled. Function-protection Pages 51808992294 was cancelled.

An additional 29 recorded native readonly cases are retained in
out/durable-readonly-writers.test.ts and
out/durable-readonly-writers-reference.json; all 29 fail on current code.
These supplement the earlier 55 fixtures. They validate PWD/OLDPWD, REPLY,
read -a, compound versus element writes, descriptors, wait -p, BASH_REMATCH,
mapfile callbacks, integer evaluation and global/local bindings. Notable ordering:
unset rejects a protected array before its subscript effects, while read evaluates
the subscript. Plain compound assignment rejects before RHS expansion, whereas
declaration/readonly compound operands expand first and then exit the scope on
rejection. Scalar integer assignment checks protection after word expansion but
before integer evaluation; arithmetic writes evaluate their RHS first. cd can
change directory while protected PWD/OLDPWD writes fail. wait -p rejects its
initial clear. BASH_REMATCH replacement ignores readonly, and an active mapfile
retains its array target even when the callback marks it readonly. Thus protecting
all low-level variable setters uniformly would be incorrect. No variable
protection implementation has started; retain the fixtures for that next change.


A follow-up function-attribute comparison added eleven recorded cases; five
failed. With -f +f, missing/malformed function operands were skipped instead of
validated. An explicit function -i remains invalid even alongside +i, whereas
plain +i permits other function attributes to change. The correction removes the
skip and tests the explicit integer flag. No snapshot shape changes; format 133
remains. Focused/full checks and a separate atomic delivery follow.


Owning CI 51808992331 succeeded and published 0.0.183 (format 133). Downloaded
gitHead and SHA-512 matched; 241 installed tests, seven background process
restarts and nine readonly-function restarts passed. Integrity:
sha512-MF7ng7SCKLue6Z6lhVzoKLl/hgCubGXIk0w0pP0KqrMvDBZMyodVytdoNIaj5UcOTawLUge1FsBJfVVWtdtvgg==.
The operand-validation follow-up is committed locally as 2598ec75c64. Its
build/lint, 252 focused tests and all 3,413 local tests passed; independent
checkout verification is in progress. No consumer pins were changed.


The operand correction passed independent build/lint and all 3,413 tests.
Tested package/workflow trees matched after isolated rebase and delivery as
3d7cd65f53c325024a8e89c23379286a43acdc59 on remote main. The delivery checkout
was removed. Publication and downloaded-artifact checks follow.


Owning CI 51809454491 succeeded and published 0.0.184 (format 133). The
downloaded artifact's gitHead and SHA-512 matched; 252 installed tests, seven
background process restarts and nine readonly-function restarts passed. Integrity:
sha512-BPgohMawe/W7xOiKdd83PdPiKb54vRxlEnfLqLejuDahWVlah3IHBYD0A7NzGb1hSrRGyt83+7D+aT1jYXOPrw==.
Source Pages 51809454377 was cancelled. Root CI 51809454493 and earlier
51808992376 remain monitored separately; no repository-wide success is claimed.
The package remains unhooked, and the 96-hour goal remains active. Next:
implement readonly variable/builtin semantics against the 55 original plus 29
writer-order fixtures retained under out. No readonly variable source edits exist.


Readonly variable implementation (format 134): added scalar/array protection,
readonly builtin parsing/lookup/listing, declaration flags, local and hidden
global attributes, and operation-specific write checks. The 55 original and 29
writer-order native fixtures were red before implementation. Expansion ordering,
getopts end-of-input cleanup, BASH_REMATCH replacement, retained mapfile targets,
local shadowing and failed dynamic-reference unwinds required distinct handling.
Seventy further recorded native cases and eighteen recovery tests now cover these
rules, pending writes interrupted by traps, raw byte keys/values, invalid snapshot
metadata and help behavior. Native references are recorded, not run in tests.

Local build/lint, all 3,585 tests and ten fresh-process recovery points passed.
Independent installation/full checks are next. The package remains unhooked;
this adds readonly behavior and does not establish full Bash compatibility.
Root CI 51808992376 and 51809913496 failed; 51809454493 and the corresponding
recent Pages runs were cancelled. Repository-wide success is not claimed.


The initial readonly commit 27dd3904d2 passed an independently installed checkout
(build/lint, all 3,585 tests, ten actual process restarts). A further signal probe
then reproduced a retained-prefix write bypass: after before-declaration, a trap
protecting x could still be overwritten by x=new export x or x=new declare -x x.
Five new recovery cases cover both failures and three non-publishing controls.
The fix extends the existing readonly checks to retained prefix publication;
this follow-up will be delivered with the initial implementation. Snapshot format
remains 134.


Readonly implementation and retained-prefix correction passed independent
build/lint and all 3,590 tests. After one concurrent-main push rejection, the
isolated checkout rebased with identical tested package/workflow inputs and
pushed as 9f66bc2c90f4816cc16132d59010cccc7d01a8a5 and
807a9f863ef1563bc331e59d03eb9f0fc4958691. Remote ancestry was verified and the
delivery checkout was removed. Owning CI 51812840943 succeeded and published
0.0.185 (format 134). Downloaded gitHead and SHA-512 matched; 563 installed tests,
seven background process restarts and ten readonly-variable process restarts
passed. Integrity:
sha512-XqrnGNU7U4bgSNiza6wIJA6z/eO4thXFB68O31ypdjRvJ00VTkd7wrWO1j9QEYTtHTw+zCWNL1GuRDZeOZp+wg==.
Pages 51812840948 was cancelled; root CI 51812841021 remains monitored separately.
No consumer pins changed.

A further native comparison exposed combined variable-attribute listing filters:
-r/-i/-x select any requested attribute, while array kinds remain required.
Twenty-two recorded cases initially had eleven failures. The correction retains
both requested array kinds for selection (so -aA lists nothing), unions the other
attributes, and preserves named and local listings. Six extra recorded array
cases complete the 28-case corpus. Local build/lint and all 3,618 tests pass;
independent verification and atomic delivery follow. Snapshot format stays 134.

Next language work is nameref. Forty native cases are recorded in
out/durable-nameref-reference.json; all forty fail on current source. Cases cover
chains, missing/invalid/circular references, array subscripts and their effects,
arithmetic/read/loop writes, local/global bindings, declaration/listing/unset,
readonly interactions and nounset. Plain for-loop assignment to a nameref changes
its target; declare -nr protects the reference itself, whereas readonly r and
declare -r r protect its target. No nameref source edits exist yet.


Listing correction 601d609b826 passed independently installed build/lint and all
3,618 tests. After a concurrent-main rejection, the isolated checkout rebased
with identical tested package/workflow inputs and delivered as
0e623c0734cb51e32f1bd19b0d52226ecf6ddb43. Remote ancestry was verified and the
checkout removed. Owning CI 51813667463 succeeded and published 0.0.186 (format
134). Downloaded gitHead and SHA-512 matched; 591 installed tests, seven background
process restarts and ten readonly-variable process restarts passed. Integrity:
sha512-deuIy2Kph2cWnmvBt8MV5AiQh5WWpRItuNLdXojIfnR8w/j6iEVLbMVPtkNomNSeYU3PpDic5HBiSplU7KvCQw==.
Pages 51813667536 was cancelled. Root CI 51812841021 has failed Markdown and
package-boundary checks while other jobs are still running; 51813667580 is queued.
No repository-wide success is claimed. The package stays unhooked and the
96-hour goal stays active.

The pending nameref corpus now contains 63 native cases, all revalidated as
failing on the current core. The self-contained checkpoint-sweep test is prepared
in out/durable-nameref.test.ts, with raw native evidence in
out/durable-nameref-reference.json and the current failure run in
out/durable-nameref-initial.log. Additional cases cover temporary command prefixes,
vector array references, chain targets returned by ${!r}, read/mapfile array
writes, [[ -R ]]/[[ -v ]], attribute transforms and local circular references.
No nameref production or maintained-test source edits have started.

Nameref implementation is now in progress on snapshot format 135. The original
63-case red corpus expanded to 149 recorded native Bash cases plus sixteen
recovery/validation tests. Serializable destinations cover scalar chains, array
subscripts, local/global bindings, compound declarations, arithmetic read/write
selection, read/mapfile/getopts, unset, readonly interactions and implicit scalar
IFS/HOME/locale lookups. Circular locals retain their hidden destination.
Signals cannot retarget an already-selected pending write. Added adversarial
checks reject foreign binding metadata and attempts to turn arithmetic reads
into writes; raw byte keys/values and quota carry-over are covered.

Native comparisons also validated a broader nounset status defect: the root shell
and pipeline stages return 127, while explicit subshells and command substitutions
return 1. Existing expectations were updated by scope; nested integer failure
snapshots were corrected too. The portable tilde contract still does not query
host accounts when HOME is unset or its reference cannot resolve; its test is
separate from native host-account-dependent evidence.

Local build/lint and all 3,782 tests passed before the final arithmetic snapshot
validation test. Eleven actual Node-process restarts passed for declaration,
reference selection, subscript, integer evaluation, arithmetic write, local and
circular local binding, subshell, background, unset and EXIT-trap checkpoints.
The final local build/lint and all 3,783 tests passed, followed by eleven
fresh-process restart checks. Independent installation and remote delivery
have not happened for this implementation. Published 0.0.186
(format 134) remains the last verified artifact. No consumer pins changed.
Root CI 51812841021 and receipt CI 51814149205 both finished with failures;
repository-wide success is not claimed. The 96-hour goal remains active.

Nameref initialization follow-up: the independently installed implementation
passed build/lint and all 3,783 tests before delivery. A new 24-case native corpus
then exposed thirteen initialization/cyclic-write failures, so delivery was held.
The corpus now has 41 recorded Bash cases, each restored at every boundary.
Corrections distinguish missing targets from cycles, retain builtin-specific
failure behavior, remove nameref attributes during array conversion, validate
for-loop target names, and check the hidden outer variable's readonly attribute
when writing through a circular local. Parameter-default failures use the existing
parameter unwind; snapshot format remains 135. An older export diagnostic test
was corrected against native Bash's quoted invalid identifier message.

Local build and all 3,824 tests pass. The preceding lint/typecheck passed; the
isolated delivery checkout will rerun all maintained package checks on the final
commit. Four additional actual process restarts pass for invalid initialization,
cyclic assignment with EXIT cleanup, array conversion, and readonly circular
locals. The package remains separate from consumers. Publication is still
0.0.186 until delivery and downloaded-artifact verification finish.

Nameref delivery is verified on remote main: local implementation 578f6326cd0
and initialization correction aaf8d32f9d were delivered as ba9aaf9f4e and
e27f2f76a1f9289deeeaa4bc75f6ede5b27e9de2. The independent checkout passed
maintained build/lint/test:unit on Node 26.15.0 without cache: 3,824 tests.
Concurrent-main rebases preserved identical package/workflow/helper trees; the
checkout was removed after remote ancestry verification.
Owning CI 51820835916 succeeded and published 0.0.187 (snapshot format 135).
The downloaded artifact's gitHead and SHA-512 matched. It contains 59 allowed
runtime/metadata files; 235 installed nameref/environment/pipeline tests passed,
plus seven background, eleven nameref and four initialization fresh-process
restart checks. Integrity:
sha512-z0Yq7Ro8It/yxU4uGyMwnFLU6DBaVBMs0KVjwmY1NNPA6pIvczOpGXMyd3LTs3Kit8ySlGmYzNWYMVpLUy1T3g==.
Pages 51820835907 was cancelled; root CI 51820836102 is still running.
No consumer pins changed, and repository-wide success is not claimed.

Next validated compatibility gap: PIPESTATUS. Thirty recorded native cases
produced 28 failures, retained in out/durable-pipestatus-reference.json and
out/durable-pipestatus-red.log; the prepared checkpoint-sweep test is
out/durable-pipestatus.test.ts. Eleven further native cases are recorded in
out/durable-pipestatus-extra-reference.json. No implementation edits have started.
Every stage's original status must survive pipeline negation and pipefail;
function/eval invocation completion replaces the vector with its own result,
whereas groups, empty cases, declarations of functions and asynchronous launches
preserve the prior vector. Command substitutions and child jobs inherit copies.
Bash's automatic binding is distinct from an explicit PIPESTATUS declaration:
creating a scalar or array before the first command can suppress automatic
updates, and an ordinary local shadows the automatic binding. Readonly flags
on an existing automatic array do not prevent shell status publication.
Traps must retain the interrupted vector through their own commands; monitored
foreground pipelines must publish every stage, including completed receipts.
Keep these semantics together with raw pre-negation status and scope ownership
when choosing the saved representation. The 96-hour goal remains active.

PIPESTATUS implementation is now in progress on snapshot format 136. With true
and false explicitly registered as host test commands, the 47-case baseline had
43 failures. The corpus expanded to 72 recorded native scripts and three
recovery/adversarial tests. Completed stage statuses retain source order and
pre-negation values; simple command/function/eval results replace the vector,
while compound structure and background launches preserve it. Foreground-wait
frames retain status vectors after removing a completed job receipt. Trap frames
save and restore the interrupted binding. Explicit exit/return transfers preserve
the preceding vector for EXIT cleanup. Existing array unassigned state already
models declaration/local shadowing; no new variable attribute was needed.

Native probes also corrected command -v/-V's behavior with closed stdout: lookup
success still returns zero without a write diagnostic, while type returns one.
Negated exec option errors and arithmetic failures now retain their raw status.
Declaration/set/snapshot expectations now include the automatic PIPESTATUS
binding. Local build, lint and all 3,900 tests pass after correcting the explicit-exit
snapshot expectation. Five fresh-process
restarts pass at stage completion, pipeline join, USR1 handler, monitored
foreground completion and EXIT cleanup. Independent delivery is still pending.

Nameref receipt documentation delivered as remote 757577eff197e2175412eea78ce2c25fb23530af.
Root CI 51820836102 failed package-boundary checking in markdown-reader, shared
root tests and toolcraft-design-rust tests; owning durable CI and downloaded
0.0.187 verification passed. Receipt Pages 51821406033 was cancelled; receipt
root CI 51821406032 is running. No repository-wide success is claimed.

Native probes identified another pending gap around failed redirections on
negated compound commands: a group preserves the earlier vector, a subshell
publishes zero, and the failed redirection itself returns one despite negation.
The native sources are retained in out/durable-pipestatus-control-reference.json;
validate the current core with focused tests before implementing that correction.


PIPESTATUS delivery is verified on remote main as
52858fa8c59a16b418dd0f2ec533ff8dc85c9f54 (local c27bb5e780).
Owning CI 51822966727 passed and published 0.0.188. Downloaded gitHead and
SHA-512 matched; 59 runtime/metadata files were inspected. An independent
installation passed 91 pipeline/status tests, seven background process-restart
checks and five PIPESTATUS process-restart checks (stage completion, join,
USR1 handler, foreground completion and EXIT). Root CI 51822966747 remains
in progress; Pages 51822966753 was cancelled. No consumer pins changed.

Compound-redirection follow-up has 22 recorded Bash regression cases, each
restored at every boundary. Initial failures are in
out/durable-compound-redirection-red.log and the expanded red log. Failed
compound redirects now retain the prior PIPESTATUS except for the subshell
result, and report status one even when the compound is negated. Conditional
frames now defer evaluation until their redirect scope is installed, so a failed
open prevents parameter-assignment side effects. Local build/lint and all
3,922 tests passed. Actual fresh-process recovery passes before the redirect
and after its failure; the probe selector was corrected to include the command's
leading negation offset. Snapshot format remains 136. Isolated delivery and
publication verification are next; the 96-hour goal remains active.


Compound-redirection correction delivered as remote main
e87eddc78b7ffaa246a0b11ac10b49e536cfe040 (local 1b391f9b08).
The isolated build/lint/test run passed all 3,922 cases without cache; the
additional 32 recorded errexit/EXIT/negation cases passed too. Owning CI
51823685867 passed and published 0.0.189. The downloaded gitHead and SHA-512
matched, with 59 allowed files. An independent installation passed 94 focused
tests, seven background process restarts and two failed-redirection restarts.
Root CI 51823685950 remains pending; Pages 51823685866 was cancelled.
The earlier PIPESTATUS root CI 51822966747 failed in shared root tests,
markdown-reader and toolcraft-design-rust; repository-wide success is not claimed.

The next recorded comparison reproduced parent-variable leaks from subshell
redirect expansion: `( : ) <<<${x:=side}` incorrectly left x in its parent.
Six of ten initial cases failed. The maintained corpus now contains 38 native
Bash cases plus four recovery/validation tests. Subshell redirects are created
inside the installed child scope, with a distinct body continuation so redirect
cleanup and EXIT output finish before parent restoration. Child setup retains
its nounset context; monitored negation preserves the native failure status.

Snapshot format 137 validates these child/body/redirect relationships and setup
markers. The initial full run caught delayed pipeline EOF from retained redirect
backup aliases; whole-stage closure now accounts for the additional child frame.
The final local build/lint and all 3,964 tests passed, together with nine actual
Node-process restarts: child entry, arithmetic write, applied redirect, body,
child leave, foreground launch, monitored redirect, foreground join and EXIT.
Independent delivery is next. The standalone package remains unconnected to
Safe Bash consumers; the requested 96-hour window remains active.


The isolated subshell build/lint/test run and nine process restarts also passed.
An additional interruption regression then found that a failed-redirection marker
masked TERM delivered during file cleanup (reported 1 instead of 143). Unwinding
now clears that pending failure before restoring the parent. The focused test
passes with the file released; final isolated checks will cover all 3,965 cases.


Subshell redirect delivery is verified on remote main as ae49c9b91b85c8fd9584a2178bace00c67e9dd69
(local 9d92d2af57). The final isolated build/lint/test run passed all 3,965
cases without cache, followed by nine fresh-process recovery checks. Owning CI
51825076515 succeeded and published 0.0.190 (snapshot format 137).
Downloaded source revision and SHA-512 matched; all 59 files were permitted
runtime/metadata contents. The independent installation passed 83 tests plus
seven background and nine subshell redirect process restarts. Raw byte redirect
substitutions also matched uninterrupted and every-boundary runs, with one
effect and no parent-variable leak. Integrity:
sha512-C6BsA72fNZ4iVat0LULULPMLdsoXDQXzXt/gH9GM/+j1KlqWA2M7TeFinhXNzPiFm8z/O8HcYIq00kRgcejXYg==
The delivery worktree and installed consumer were removed. Root CI 51823685950
failed; latest root CI 51825076545 remains in progress. No repository-wide
success or full Bash compatibility is claimed. No consumer pins changed.
The 96-hour implementation/testing goal remains active through at least
2026-12-28 04:51:24 UTC.

Select loops now have resumable AST frames for expanded choices, menu rows,
prompts, nested reads, reply resolution, selected values, integer assignment and
body progress. Snapshot format 138 validates the new ownership relationships.
The implementation retains streaming input, early pipe closure, signal handling,
file-read continuations, deadlines, exported function bodies, raw byte labels,
and cumulative input-attempt limits. Isolated build/lint and all 4,091 tests
passed, followed by nine fresh Node-process restarts. Local efe9d259d7 is on
remote main as 00f1b0545b3e7039cce33b3c21173d3e81cfd708; owning CI 51828656333
passed and published 0.0.192. Downloaded source revision and SHA-512 matched;
all 61 tarball files were permitted. An independent installation passed the
108 select/menu/recovery tests, seven background process restarts and all nine
select process restarts. No consumer pins changed.

The expanded select comparisons also reproduced missing arithmetic error-token
text. The separate correction retains operator-specific source offsets and has
18 recorded diagnostic regressions. Local dbf49d8d43 delivered as remote
265fa1c5edb93bd6c67bddd15151e3dece309f40. Owning CI 51828468742 passed and
published 0.0.191. Downloaded source revision and SHA-512 matched; all 59 tarball
entries were permitted runtime/metadata files. An independent installation
passed all 18 regressions and seven background process restarts.

The next select correction replaces approximate Unicode character widths with
recorded GNU C.UTF-8 widths (glibc 2.39, Unicode 15.1). Twenty additional recorded
menu cases cover nonprinting/combining/wide characters, invalid bytes, and
extended UTF-8. They pass both uninterrupted and every-boundary restoration;
local and isolated build/lint and all 4,111 tests passed, with nine additional
process restarts. Local a442485874 delivered as remote main
7f68563b5e8cc7f36be6fc5804f2f0f1123aac91. Owning CI 51829458618 passed
and published 0.0.193. Downloaded revision and SHA-512 matched; all 63 files
were permitted. Its independent installation passed 64 menu/recovery tests,
seven background restarts and nine select restarts.

Two concrete follow-ups were reproduced during these comparisons:
- The top-level return diagnostic omitted Bash's quotes around `return`; four
  of 32 recorded select/errexit/negation/transfer probes reproduced the mismatch.
  Local e9e7f1ff70 corrects it. Build/lint and 80 focused control/function/signal
  tests passed, followed by isolated build/lint and all 4,143 tests. It delivered
  as remote main 1fdf4344b2673a53c1fb6f23f25d998977c30cfc; owning CI
  51829672002 passed and published 0.0.194. Downloaded gitHead and SHA-512
  matched; all 63 tarball entries were permitted runtime/metadata files. An
  independent installation passed 178 focused tests, seven background process
  restarts and nine select process restarts. Integrity:
  sha512-MFK5Kg61j/V5DBkLVI9YOwUNEOEBB5l5YR6GFoPvnRR0j8FoxKHn7GymSH5sbwFElSbrLxcc5BPFZPF20BpBXA==
- ANSI-C Unicode escapes currently decode without the parsing locale. In the C
  locale, Bash retains e.g. `$'\u0080'` as the literal `\u0080`, whereas the core
  emits its UTF-8 bytes. The menu tests use literal labels to isolate layout;
  the ANSI-C discrepancy remains to be corrected and is not claimed as passing.
  Twelve native probes also establish the parsing boundary: changing LC_ALL
  before a semicolon on the same line does not affect an already parsed quote,
  while changing it on a preceding line does. Functions retain their definition
  locale. A runtime-only decoder would therefore be incorrect. The recorded
  cases are now expanded in src/ansi-locale.test.ts (uncommitted), including
  eval, function-local locales, heredoc delimiters, surrogate and extended
  Unicode escapes. Eight of the 24 cases pass; 16 reproduce mismatches.
  The parser currently decodes ANSI-C escapes eagerly,
  before execution. Fixing this must also preserve definition-time decoding,
  here-document delimiter matching, and quote offsets through snapshots.
  Dynamic-source compilation also deduplicates by source text today; locale
  identity must be considered when the same eval/source text is parsed under
  different locales. Root construction currently calls parse() before execution,
  and restore reparses those same sources, so this needs retained parsing
  progress rather than re-executing earlier assignments. A source-input AST
  frame can retain the source cursor and compile the next complete input unit
  using its parsing locale; completed unit frames must never execute again.
  Compound commands/function definitions belong to one parsed unit even when
  their text spans lines, while a completed top-level newline starts another.
  Preserve event offsets against the original source and retain each unit
  identity/locale so restore only reconstructs syntax, not prior effects.
The 96-hour implementation/testing goal remains active through at least
2026-12-28 04:51:24 UTC.

Root CI 51828468809 was cancelled. Select root CI 51828656316 reported
failures in package-boundary lint and workspace groups 1 and 6; width root CI
51829458671 was cancelled. Return root CI 51829672163 remains pending and is
being watched. Owning package releases passed independently; no repository-wide
success or full Bash compatibility is claimed. The delivery worktrees and
installed consumers have been removed. The only pending package source is the
uncommitted ANSI-C parsing-locale regression suite described above.


2026-12-25 parsing-locale delivery and compound-function continuation:

- Local parsing-locale commit `a8259762ce` was delivered as remote main
  `b199652bbdcde98d3b1b3e7c0ec18e934e1b5c0e`. The independent package
  build, lint and all 4,230 tests passed both locally and in a clean checkout
  with exact published dependencies. Owning CI/publication `51833053384`
  and Pages `51833053355` succeeded. The delivery checkout was removed.
- Snapshot format 139 retains initial and dynamic parsing locales, source-unit
  cursors and owners, and deferred backtick syntax. `before-source-unit` pauses
  before parsing further input. Functions and `$(...)` retain their enclosing
  unit's decoding; backticks read units using the execution locale. Later syntax
  failures preserve completed effects and return status 2 in the affected scope.
  Shared source references avoid copying the entire script for every input unit.
- The 72 recorded Bash locale cases cover semicolons, newlines, comments,
  continuations, functions, eval, heredoc delimiters, C-locale fallback and
  extended/surrogate bytes. Fifteen input-unit tests cover errors, signal-driven
  locale changes, live pause, changed source files, original byte/UTF-16 offsets,
  forged owners/cursors, cumulative limits, and bounded checkpoint size.
- A fresh-process probe restarted 82 times, matched Bash output, retained the
  original command ceiling and invoked its tracked effect once. A 3,000-unit
  ad-hoc probe produced a 204,654-byte checkpoint for 19,889 source characters;
  local execution and restore took approximately 1.01 and 0.87 seconds.
- Independent verification of the newly published tarball remains outstanding.
  The shell lost its configured toolchain and GitHub credentials after the push.
  The public GitHub API confirms publisher success; GitHub Packages returns 401,
  authenticated gh is unavailable, and the SSH agent has no usable identity.
  The user was asked to restore gh authentication without sharing a token.
  Do not treat workflow success as independently verified artifact delivery.
- Cached Node 26.15.0 remains at
  `/home/kjopek/.npm/_npx/ee842cc2a0a6f564/node_modules/node/bin/node`.
  A temporary npm 12.2.3 tool installation in `out/durable-npm` restores the
  maintained package build/lint/test routes without changing package manifests.
- Next local atomic improvement `f577b80b7b` supports compound function bodies
  (`if`, loops, `case`, `[[ ]]`, arithmetic) with all three definition spellings.
  Thirty-eight new tests record Bash execution and declaration rendering, plus
  recursion, redefinition, eval, exported definitions, pipelines, EXIT traps,
  redirection lifetime and rejected non-compound bodies. Build, lint and all
  4,268 tests pass. Another fresh-process probe restarted 89 times, matched Bash
  and retained one effect. This commit is LOCAL ONLY until authentication returns.
- Root CI `51830347101` and `51829672163` failed. Available logs identify
  package-boundary lint and unrelated workspace failures including portable
  secret U+FEFF preservation, frontmatter parsing and Markdown section scanning.
  Current root run `51833053413` is still being monitored. No repository-wide
  green result or full Bash compatibility is claimed.

Next delivery actions: restore GitHub authentication; verify the exact published
parsing-locale artifact, SHA-512 and gitHead; run its focused recovery suites and
fresh-process probes; deliver `f577b80b7b` on top of current remote main with
appropriate checks; monitor and independently verify its owning publication.
The 96-hour implementation/testing goal remains active through at least
2026-12-28 04:51:24 UTC. Neither the missing artifact verification nor the
remaining shell-compatibility work is complete.

2026-12-25 command descriptor and shell path continuation (19:37 UTC):

- Local-only `aa463e12c6` exposes inherited `/dev/stdin`, `/dev/stdout`,
  `/dev/stderr` and `/dev/fd/N` to registered commands through a borrowed
  SafeFS device overlay. Stream reads/writes enter the durable invocation queue;
  regular-file opens acquire independent handles to retained inodes. Seek-end,
  readiness, append and metadata operations retain the backing capabilities.
  The earlier local hash `c53da44f9a` was amended before delivery to include the
  verified seek-end forwarding fix.
- Snapshot format 140 retains descriptor read sizes and descriptor numbers,
  partial writes and their existing quota charges. An individual filesystem
  operation can be cancelled without cancelling the invocation. Already written
  bytes remain settled; remaining queued bytes and abort listeners are retired.
  Snapshot announcement lists account for requests retired while paused.
- Build, lint/types and all 4,282 tests passed for the bridge. Three separate
  fresh-process recoveries at before-write, before-read and partial after-write
  produced `ABCDE` exactly once, with two original command calls, retained
  two-byte pipes and command budgets, and no leaked pipes. Explicit continuations
  restore opaque host code; arbitrary JavaScript frames remain host-owned.
- Local-only `b6f0f51b3d` adds shell redirection paths for inherited descriptors.
  Pipes retain bounded scheduling; regular files reopen the retained inode with
  independent positions, truncate/append/readwrite modes and noclobber checks.
  Renaming/replacing the original path cannot redirect the open. Acquired handles
  are released on failed truncation and can outlive the original descriptor scope.
- Existing device-read/mapfile tests revealed that host-supplied filesystem
  descriptors must remain accessible when the shell has no binding for that
  number. Shell paths now fall through to the supplied filesystem in that case;
  invocation overlays explicitly delegate unknown descriptor acquisition to the
  same supplied filesystem. Added a command regression using a supplied fd7.
  An initial full run hung on those device tests; that run was stopped, the
  regression was fixed, and the fresh complete run passed.
- The resulting build, lint/types and all 4,300 package tests passed. Three more
  fresh-process streaming recoveries included shell descriptor redirections.
  A separate file probe restarted 53 times, preserved independent `a`, `a`, `b`
  reads and the cumulative three-byte ceiling, and closed every file handle.
  Reissued asynchronous file reads are allowed to settle before another restart
  at the same start event, so the probe tests progress instead of repeatedly
  crashing the same unresolved external operation.
- Root CI `51833053413` failed package-boundary lint and package groups 0, 1,
  5 and 6. Public job metadata confirms these failures; authenticated job logs
  remain unavailable. The owning durable publisher `51833053384` succeeded.
  No repository-wide green result or new downloaded-artifact verification is
  claimed. GitHub authentication remains absent; the existing user request to
  restore it is still pending. All commits after `b199652bbd` are local only.

Next implementation work remains the full process-substitution lifecycle, not a
sequential approximation. Parsing must retain body scripts and original offsets,
word AST frames must stop before child creation, and both directions must use
concurrent child tasks over existing bounded pipes. Descriptor lifetime must
cover the consuming command (including functions, loops, redirections and exec),
child completion and `$!`/wait receipts, inherited endpoints, cancellation and
fresh-process recovery. Ordinary `yes | head` behavior already has streaming
coverage; the same early-close behavior must hold through substitutions.

A native Bash audit also reproduced an additional required pipe behavior:
reopening `/dev/stdin` backed by a pipe with write or readwrite access succeeds,
even when the original descriptor was read-only. Current in-memory input and
capture streams have their own fixed capabilities, but real pipe descriptions
need independently retained read/write endpoints for such reopens. Extend the
serialized endpoint ownership model before claiming that case. Preserve bounds,
EOF and SIGPIPE when newly acquired endpoints close, including an invocation
recovered in a fresh process. Do not hide the mismatch as a permission policy.

The descriptor overlay lists the invocation's inherited descriptors. Explicit
host-supplied descriptor paths remain accessible; audit merged directory
enumeration when extending the host descriptor interface. No process-substitution
syntax or task implementation has been committed yet.

Outstanding delivery: independently verify the parsing-locale release artifact;
deliver compound bodies `f577b80b7b`, descriptor bridge `aa463e12c6`, and shell
paths `b6f0f51b3d` onto current remote main with isolated checks; monitor each
owning publication and verify downloaded artifacts. The 96-hour goal remains
active through at least 2026-12-28 04:51:24 UTC.

## Process-substitution verification — 2026-12-25

Local commit `55d0984ddd` adds concurrent process substitutions with AST frames,
bounded pipes, scoped descriptor leases, persistent exec aliases, explicit
completion receipts and checkpointed cleanup. Format 141 includes those leases
and child origins. Build, lint/types and all 4,357 package tests passed.
A fresh-process probe restarted 167 times with Bash-matching output, one tracked
effect, retained budgets and no remaining pipes or leases. Three independent
command-continuation recoveries at before-write, before-read and after-write
boundaries each produced ABCDE once with two original command invocations.

The current work is streaming `source <(producer)`: execute complete input units
without waiting for the producer to close, retain partial syntax across pauses,
and preserve source locales, offsets, budgets and early-return cleanup. Filesystem
predicates on virtual descriptors, pipe reopening with changed access mode and
merged descriptor enumeration remain required follow-ups. The earlier paragraph
about uncommitted process syntax is superseded by this commit. Authentication
remains absent; this commit and the earlier undelivered commits are local only.

## Streaming source verification — 2026-12-25

Local commit `d51b07768b` adds checkpointed input and parsing frames for
`source <(producer)`, inherited descriptors and host device inputs. It executes
complete units before EOF, retains incomplete quotes/compounds/here-documents,
and uses existing scheduled file-read recovery for host streams. Format 142
retains byte source offsets, each unit's exact extent, parsing locale and
descriptor references. Source bytes are retained once in the source table; frame
prefixes and incomplete bytes retain the active input progress. Earlier ASTs
cannot change when another unit extends their source.

TDD reproduced the producer/consumer acknowledgement deadlock gap, blank-unit
reparse drift, multiline function-header rejection, locale selection before a
signal boundary, missing event source bytes, and repeated backtick source growth.
The final build, lint/types and all 4,399 package tests passed. The new suites
contain 15 parser cases and 27 streaming-source cases, including malformed UTF-8,
late syntax errors, temporary arguments, early return, host device cleanup, live
pause during pending device input, retained budgets and forged snapshots.
`out/durable-source-stream-fresh.mjs` restarted 176 times against the final build,
matched native Bash output, retained limits, counted its one effect once, and
left no pipes or endpoint leases.

Next required work: shell filesystem predicates on virtual descriptor paths. A
native Bash probe in `out/durable-descriptor-predicates-reference.log` confirms
both process directions satisfy `-e`, `-p`, `-L`, `-h`, `-r`, `-w`, `-O` and `-G`;
`-f`, `-d`, `-x`, `-s`, `-u`, `-g`, `-k` and `-N` are false. Aliases of one pipe
satisfy `-ef`; separate pipes do not. Current conditional lookup still uses only
the backing filesystem, so these cases require implementation and restoration
tests. Retained regular-file identity and explicit filesystem access authority
must be preserved. Changed-access pipe reopening and merged descriptor directory
enumeration also remain outstanding.

`gh auth status` still reports no authenticated host. No new remote delivery or
publication is claimed: `55d0984ddd`, `d51b07768b` and the earlier delivery queue
remain local. The prior authentication request is pending. Continue local work
and keep the goal active through at least 2026-12-28 04:51:24 UTC.

## Descriptor-predicate verification — 2026-12-25

Local commit `f7897d9e8e` makes shell filesystem predicates inspect retained
descriptors. Pipe aliases compare by their underlying pipe; regular descriptors
use retained inode metadata and filesystem access checks, including after rename
and pathname replacement. Descriptor-link tests and closed standard-link names
retain their separate existence behavior. Cancellation after an asynchronous
metadata read stops before reporting a successful predicate result. Format 143
saves virtual-stream creation times and creator identities and validates matching
pipe endpoint metadata. Native Linux pipe reads/writes were observed not to alter
the creation timestamps used for these virtual pipe predicates.

Build, lint/types and all 4,414 package tests passed, including 15 new descriptor
cases. The pipeline suite also passed after its forged orphan fixture was updated
to preserve otherwise-valid stream metadata. The fresh-process descriptor probe
restarted 104 times, matched native Bash output, counted its one effect once,
retained limits and released all pipe leases. Artifact:
`out/durable-descriptor-predicates-fresh.mjs`. No remote delivery or publication
has occurred; authentication remains unresolved and all delivery obligations in
earlier receipts remain active.

Next concrete gap is the command-facing filesystem descriptor view. A built-code
probe (`out/durable-command-descriptor-metadata-gap.log`) validated that two
stdout aliases fd3/fd4 compare unequal in `context.fs.sameInode`, and a process
pipe reports mode 010400 with absent uid/gid/timestamps despite creation under
uid42/gid17. The owning shell predicates now give correct retained identity and
metadata. Bring the registered-command view into agreement. Its descriptor
sources currently use a fresh identity object per fd. Sharing identities across
opposite pipe modes must be paired with changed-access reopening: the device
filesystem keeps the first source associated with an identity, so sharing an
identity without fixing open/read/write routing would use the wrong endpoint.
Regular aliases must also compare correctly with retained backing-file paths,
which the current SafeFS descriptor source interface does not directly expose.

Continue independently retained pipe read/write/reopen ownership, including EOF,
SIGPIPE, command cleanup and pending invocation recovery. Merged backing
descriptor enumeration remains required. Keep the standalone package unhooked
and the full 96-hour objective active through at least
2026-12-28 04:51:24 UTC.

## Shell pipe reopening and command metadata — 2026-12-25

Local commit `08a8784359` implements shell pipe reopening with separate retained
reader/writer ownership and format 144 read/write descriptors. Reopening can
restore a direction whose original endpoint has closed. Aliases, pipeline
inheritance, background tasks, function returns, subshell exit and streamed source
input retain the correct endpoint owners. Snapshot validation rejects a pending
stage/exec close when a read/write alias still references the endpoint. Three
forgery regressions accepted those snapshots before the validator fix. The
runtime releases all pipe descriptions, task leases and retained owners after
completion. Cancellation retires registered commands without destroying the
borrowed filesystem.

All 4,443 package tests, build, lint and source/test type checks passed. The
fresh-process probe `out/durable-pipe-reopen-fresh.mjs` restarted 150 times,
matched native Bash output, executed its one host effect once, retained budgets,
and left no pipe owners. It covers both reopened directions, read/write aliases,
EOF after closing the reopened writer, and declaration/read I/O through the
reopened descriptors. Retain this probe for downloaded-artifact qualification.

Local commit `29614a3de4` fixes command-facing identity for duplicated descriptor
bindings and reports retained stream timestamps and creator uid/gid. Pipe mode
and access checks report inode permissions independently of the inherited open
direction. Ten regressions failed before implementation; the separate-pipe
identity control passed. All 4,454 package tests, build, lint and both type checks
passed afterward. `out/durable-invocation-metadata-fresh.mjs` restarted 65 times,
executed four inspection commands exactly once each, and checked alias identity,
saved timestamps, permissions, uid/gid and cleanup after restoring process pipes.

No remote delivery or publication is claimed. `gh auth status` again reports no
authenticated host; the earlier authentication request remains pending. Both
commits join the undelivered queue recorded above. The package remains standalone
and unhooked. The goal remains active through at least 2026-12-28 04:51:24 UTC.

Required next work is command-owned pipe handles. Current command filesystem
opens still borrow the inherited descriptor direction and release no independent
lease. An explicit continuation must recover and close completed opens as well
as pending reads/writes; silently retaining orphan readers until command exit can
deadlock a producer. Extend serialized invocation receipts with owned handles
and scheduler operations for open/close. Expose existing handles to the explicit
continuation so it can resume I/O and close them without guessing that a new open
is recovery. Preserve cancellation cleanup, bounded admission, pre-operation
events and tamper validation. Avoid retaining live FUSE tokens in snapshots.

Opposite pipe directions still have different command-facing identities until
open routing is independent of the source selected by the device overlay.
Independently opened regular descriptors and backing paths also need inode
comparison support: SafeFS currently compares a virtual descriptor node unequal
to a backing node, and its descriptor source contract has no backing inode.

Enumeration investigation: installed SafeFS already merges backing and synthetic
directory pages for registered-command descriptor views, with paging and shadow
rules. Do not rewrite that without reproducing a failure. Shell glob traversal,
however, still resolves and enumerates only `this.#options.fs`; it does not see
the shell descriptor overlay. Validate shell `/dev/fd/*`, `/dev/*`, directory
predicates, byte paths and permission behavior before selecting the fix.

## Command handle publication — 2026-12-25

Local `55cd2ddd8b` adds scheduler-owned pipe handles and format 145. Open/close
requests have pause boundaries; explicit continuations receive completed handles
and pending-open results. Handle reservations survive restore and can be closed
at a full operation budget. Signal interruption releases handles without starting
deferred continuations. Concurrent reads and writes use separate pipe directions,
including inherited duplex stdin/stdout. Snapshot validation rejects mismatched
ownership, duplicate/unknown handles, wrong access and I/O issued after close.

A native Linux pipe probe also established that unread data survives closing the
last reader while a writer remains. The new regression initially lost `x`;
buffers now survive that interval and are cleared when both directions close.
The inherited-duplex regression initially deadlocked and now finishes normally.

All 4,475 package tests, build, lint and source/test type checks passed, both
locally and in the isolated delivery checkout with fresh published dependencies.
Authentication recovered during this work. The 15 queued scoped commits were
rebased and delivered to remote `main` at
`4589f50feebd9e8c0272a7ad97c59ba88b626f86`; ancestry in subsequent remote main was
verified. The delivery checkout was removed. This closes the earlier delivery
queue through local `55cd2ddd8b`; none of these commits remain awaiting a push.

Publisher 51847558462 succeeded and published **0.0.196** with that exact gitHead.
Downloaded SHA-512:
`00NPqKNH2IEGBf1U4wJ5qC7jbsP88yLPMrlgOal74stKhzFNIA8Q/Ct8KYBszViJD9iuDBaIgtoVDK23hkQDzw==`.
The 63-member tarball contained only runtime/declarations, manifest, README and
license. A clean consumer passed 229 public-package tests covering the queued
function, descriptor, process, source and handle work. Seven background recovery
cuts also passed. Six probes against the installed artifact passed **782 fresh
process restarts**: handles 44, pipe reopening/buffer retention 226, streamed
source 176, process substitutions 167, predicates 104 and metadata 65. Each
preserved its effect counts, budgets and cleanup. Pages 51847558444 passed.
Repository-wide CI 51847558453 was still running when this receipt was written;
retain its live watch and inspect any failures against current remote code.

The next validated core gap is shell descriptor-directory expansion. With a
backing `/dev/fd/backing` entry, registered-command enumeration returns open
descriptors plus `backing`, whereas shell `/dev/fd/*` expands only the backing
entry. Evidence: `out/durable-descriptor-glob-gap.log`. Regular-descriptor versus
backing-inode equality also remains unresolved. The new package stays unhooked;
the full objective remains active through at least 2026-12-28 04:51:24 UTC.

## Descriptor namespace traversal — 2026-12-25

Shell `/dev/fd/*` initially saw only backing entries. The new implementation shares
its descriptor filesystem view with registered commands and `cd`, closes the view
before each boundary, and keeps captured directory names in the existing AST glob
frame. Six new regressions cover restore equivalence, backing-name merging and
numeric shadowing, symlink/normalized aliases, raw bytes, directory resource
cleanup, denial, cumulative quotas and relative traversal. Root globs now include
virtual `dev`; recorded Bash fixtures use an ordinary fixture directory.

The first broader run exposed two SafeFS overlay defects: a successful short page
was lost when the next read failed, and valid byte arrays from another realm were
rejected. Both were reproduced before fixing them. Local `ecc06b2924` was delivered
as `07a29eea787ad1bca33908ca75e794f46622acfd`; 91 focused SafeFS tests, lint and both
type checks passed. SafeFS CI 51849651394 passed. The SafeFS job in release
51849651355 passed and published **1.0.913** at that exact revision. Its downloaded
303-member artifact passed integrity/content checks and fresh npm and Bun consumer
checks with independent caches and no credentials. SHA-512:
`PAXDLDrPkH+iwmePqUmgQL2lWyvn0nzDbmxRTAjctmSKrjPMurGPvQ/XH+DD7A6GF23GguYCGsm+fQPHDZvnPQ==`.
The paired Safe Bash job failed at the nested-runtime version assertion in
`shared-runtime-lock.mjs:78`; do not call the coordinated release successful.
Actions log access remains rate-limited; its response gives reset 21:39:34 UTC.
GraphQL check status/annotations and npm artifact reads remain available.

Updating the durable filesystem pin also reproduced a raw-byte path mismatch
between the old Contracts resolver and the new `BytePath` class. Filesystem helpers
now come directly from the same pinned SafeFS runtime. All **4,481 runtime tests**
passed after this fix. Type checks exposed nominal inode types from different
versions, requiring the dependency chain to be updated rather than cast away.

Contracts local `7d123f7f5e` was delivered as
`25594ffcde7ae7a3f7079473182e71bc53dce0ff` after an isolated build, lint, source/test
type checks and 731 tests. CI/publication 51850891621 passed; downloaded
**0.0.70** has that exact gitHead, verified SHA-512, and the explicit SafeFS 1.0.913
pin. The durable source build and 75 focused descriptor tests pass with this
release. Printf local `c66bb52752` was delivered as
`48155ac56944700429abac78a4127ff3fae45aba` after its normal build, Rust tests,
77 JavaScript tests, three WebAssembly integration checks, native/wasm clippy and
source/test type checks. CI/publication 51851409225 passed and published **0.0.44**; its downloaded artifact has the exact source revision and verified integrity.
All three delivered worktrees were removed after push verification.

Durable local `830cace82c` was delivered as
`f961ce80c690365f69b5d1b08002a7771ec159fa` and published as **0.0.197**.
Publisher 51852022271 and repository Package CI 51852022284 passed; Pages
51852022292 was cancelled. Build, lint, both type checks and **4,481 tests** passed
locally and in a fresh isolated checkout with forced Turbo execution. The remote
checkout retained its newer tsx 4.23.16 pin. All delivery worktrees were removed.

The downloaded 63-member artifact passed exact gitHead, allowed-content and
SHA-512 verification:
`VZXgrvu+9WCFla+5DNYLQagpvNsBUtK0QMz/YpOMfZgz/j32yXICuruyhM/JAz1771N63YCbcxS8QFLGay0a5Q==`.
**348 installed-package tests** across 11 suites and seven background recovery
cuts passed. The descriptor glob probe passed **57 fresh-process restarts**, kept
a listing after the backing namespace changed, invoked its effect once and
performed exactly four directory reads. The command-handle probe passed **44
restarts**, invoked its effect once and returned `A`. A strict installed TypeScript
consumer combining DurableExecution, Contracts, SafeFS and Printf passed without
casts or skipped declaration checks. Snapshot format remains 145.

The earlier paired Bash publication failure was a regex pin mismatch (selected
0.0.88, nl required 0.0.89), already corrected on remote main by
`bf2f397ed467f6510a63a8e1515d5f931f6b37d6`. Historical root CI failures do not
override the successful Package CI for this durable revision. The package remains
unconnected to consumers and the 96-hour objective remains active through at least
2026-12-28 04:51:24 UTC.

Remaining namespace work includes conditional metadata for virtual directories
and normalized/symlink descriptor paths, and regular descriptor/backing-file inode
comparison. These require coherent filesystem ownership; do not replace live
pipe descriptions with opaque file handles. Current remote auth-store already
preserves leading BOM bytes; validate current CI failures before changing it.


## Conditional descriptor namespace — 2026-12-25

Reproduced `[[ -d /dev/fd ]]`, relative directory predicates and normalized/symlink
aliases returning false. Conditional evaluation now resolves through the shared
descriptor view, preserves the owning filesystem for inode/access checks, and
releases every lookup and view before the completed boundary. Retained regular
inodes remain comparable after rename; stream identity stays in the serialized
descriptor table. Closed shell descriptor numbers do not inspect backing entries.
Standard stream links retain link existence when closed. Command-supplied host
filesystem descriptors remain supported, as required by the existing regression.

Five new tests cover straight-through/restore equivalence, directory access,
normalized and symlink aliases, dangling links, trailing slashes, renamed-file
identity in both operand orders, closed numeric shadowing, and closed standard
aliases. All **4,486 tests**, build, lint and both type checks passed locally and
in a fresh isolated remote-main checkout with forced Turbo execution. Local
`0430a5f399` was delivered as `2f10a10ec1eda9f7ae9d271983be6fe70c3933e9`.
The delivery worktree was removed after verified remote-main ancestry.
Publisher **51853759135 passed**, publishing **0.0.198**. Its downloaded
63-member archive matches the exact gitHead and permitted package contents, with
SHA-512 `Ck/DU+Xyb2ZEazINh1pdUeV2Oljwqg8LXKH9O07UbrI5j7jdTP2+6vJDLlKM1+WOnYzh+S+Uwtdd0FC5kieU/Q==`.
**203 installed tests** across 11 suites and all seven background recovery cuts
passed. Root Package CI 51853759287 is still running; Pages 51853759209 was
cancelled.

A fresh-process probe passed **94 restarts**, preserving a live process-substitution
pipe and byte `A`, invoking the effect once and reading the predicate's alias
exactly once. The host changes that alias immediately after the completed
predicate. Temporary filesystem references were zero at every checkpoint, and
the command ceiling survived attempts to raise it on restore. The same **94-restart probe passed against the downloaded 0.0.198 artifact**.

The previous verification receipt local `3ff9d9f033` reached remote main as
`28ed2f6040bfeb508032ccc321cba35b6f31f086`. Its Pages run 51853051132 was cancelled;
root CI 51853051239 failed; the specific failures are recorded below. Recorded prior artifact consumers
and receipt files were purged; reusable recovery probes remain in `out/`.

Next validated gap: redirection and `source` still recognize exact descriptor
spellings only. With `/devices -> /dev`, both `/dev/./stdin` and `/devices/stdin`
return ENOENT for `read` redirection and `source`, even with supplied input, while
exact `/dev/stdin` works. Evidence is `out/durable-descriptor-routing-gap.log`.
Resolve aliases before selecting the durable stream scheduler; do not open pipes
as opaque host files. SafeFS's public `resolveFusePublicationTarget` can resolve
existing or missing final aliases without creating them; evaluate it for preserving
closed-descriptor routing and normal file creation, with cleanup/error tests.
The package remains unhooked and snapshot format remains 145. The 96-hour goal
remains active; this receipt does not declare full coverage or completion.


Current repository CI investigation: receipt run 51853051239 has failed jobs for
markdown-reader's relative import of toolcraft-design's private parser,
frontmatter-rust cyclic YAML aliases, auth-store-rust portable BOM preservation,
and markdown reader/Toolcraft heading parity. Full job logs are retained as
`out/durable-conditional-root-<job>.log` (160311535994, 160311536357,
160311536393, 160311536439). The BOM failure is specifically the Rust package's
JavaScript portable implementation (`src/index.browser.js:54`), whose decoder
still omits `ignoreBOM`; the TypeScript auth-store implementation already has it.
These failures are outside the isolated durable package checks; do not report
repository-wide CI as successful. Validate current remote sources before fixes.

Descriptor routing follow-up must also preserve explicit host descriptor inputs:
`source-stream.test.ts` already covers `source /dev/fd/7` and redirection from a
host-supplied descriptor overlay. Do not eliminate fallback to that borrowed
filesystem when extending normalized/symlink routing.


## Descriptor routing — 2026-12-25

The four recorded normalized/symlink source and redirection failures were
reproduced with eight new tests before implementation. Redirections and source
input now resolve descriptor aliases through the namespace, then use the existing
scheduler for shell streams and retained-inode opening for regular descriptors.
The source search still advances across missing PATH candidates. Borrowed host
descriptors remain usable through normalized paths and symlink aliases.

The initial broad run caught an added metadata lookup and noclobber cleanup
precedence. Ordinary source acquisition now inspects names once for namespace
routing and once for opening; completed checkpoints repeat neither. The raw-name
regression explicitly accounts for both operations. Existing regular files are
rejected by noclobber during namespace resolution; if cleanup also fails, the
original EEXIST remains primary and execution fails without continuing. This
preserves the existing cleanup-failure regression rather than weakening it.

Eleven new routing tests and three extended host-source cases cover one-byte
streaming, restore at every event, retained regular inode positions after rename,
source search, exact raw path bytes and fatal cleanup before effects. Build, lint,
both type checks and **4,500 tests passed** locally and in a fresh isolated
checkout using forced Turbo execution. Local `922079da1c` reached remote main as
`f84aab43bba8f0e81bd6ca03ce2fceb07b99ff37`; its delivery worktree was removed.
Publisher **51855453213 passed**, publishing **0.0.199**. The downloaded
63-member artifact matches the exact source revision and permitted package
contents. SHA-512:
`O+tgvLfEHODgnIqYwwXB2ODJB8pZ1PIIt9Nz0b8wk7P7OTrez5DK6wtIeFDj/Jq7AaOUBZN4rjIs/rPi89F+cA==`.
**170 installed tests** across 11 suites and all seven background recovery cuts
passed. Repository CI 51855453243 remains pending/running; Pages 51855453134 was
cancelled. Do not conflate successful package publication with repository CI.

The local fresh-process routing probe passed **75 restarts**, produced byte `A`
from a live process-substitution pipe, executed the sourced command once and
returned output `B`. It changed `/alias` immediately after descriptor selection;
restoration retained the selected endpoint and did not read the alias again.
Temporary filesystem references were zero at each checkpoint. The original
one-byte pipe ceiling and command ceiling survived attempts to raise them.
The downloaded **0.0.199 artifact passed the same 75-restart routing probe** and
the **94-restart conditional probe**, both with one effect and one alias lookup.
Published-artifact consumers and logs can now be purged after retaining these
receipts; preserve the reusable fresh-process probes and unresolved CI evidence.

Prior receipt local `cf4cd17f6e` was delivered as
`9bbe8afeb80384eb22f52be14a3dbd12c2125063`; Pages 51854314162 passed, repository CI
51854314226 failed in repository-wide checks. The implementation's earlier repository CI
51853759287 failed in the same external parser/auth-store groups. Its additional
Toolcraft Rust failures include URL scheme sanitization, lazy blockquotes and
Setext heading parity (full log: `out/durable-routing-root-package5.log`).
Coordinated Safe release **51851725444 completed successfully**, including SafeFS
and Safe Bash publication/anonymous receipt verification after the regex-pin fix.

Next validated core gap: command filesystem `sameInode` reports false for both
`/dev/fd/3` versus `/retained` and versus a newly created `/file` after opening
`/file` and renaming it. The first comparison must be true. Reproduced while
restoring every boundary; evidence is `out/durable-command-inode-gap.log`.
Shell conditional equality already handles this correctly. SafeFS's descriptor
source currently carries only a synthetic identity; it cannot express the
retained backing filesystem/inode. Add a real ownership proof and test same-view
and cross-view comparisons, aliases, rename/replacement, live-reference validity,
unknown identity and cancellation. Preserve synthetic pipe identities and avoid
inferring identity from metadata or reopening a path. Publish dependencies before
updating the durable package's exact pins.

The new package is still unconnected to consumers. Snapshot format remains 145;
the active 96-hour objective is not complete.

## Retained descriptor identity — 2026-12-25

SafeFS now accepts a borrowed `{ fs, ino }` backing proof on descriptor sources.
Same-view and cross-view comparisons use that owning filesystem's identity
operations, preserve `undefined` when comparison is unavailable, honor
cancellation (including property-getter cancellation), and reject released
references. Synthetic pipe identities are unchanged. Six new tests first exposed
three comparison failures and a cancellation failure; the final focused check
passed 118 tests across 12 suites, lint and both type checks.

SafeFS local `1527e2d104` reached remote main as
`11eec97946a71b752a0b5e28525fe683685a79f6`. Package CI 51856944390 passed.
Superseding coordinated run 51857018084 published SafeFS **1.0.916** from
`50ef6cb9dceaaf1c8d4ab4ee99eaf29dc14d6389`, which includes that fix. Its
303-member tarball includes the backing proof declaration; downloaded anonymous
npm bytes exactly match the qualified artifact. SHA-512:
`0mjFmE8PyK+aRucFSqMhVM/Ir6dGcddSLAYPBEEUq6W9P8yJgKkxlPy5GhcaTHyrDXxqRxgz79Y/ztwEEwrpFA==`.
Separate empty npm and Bun consumers with fresh caches and no credentials passed
retained identity, aliases, rename/replacement, hard links, scoped comparisons,
cancellation and no-reopening checks. The paired Safe Bash release failed in
shared-runtime lock validation: zcmp's nested compression engine is newer than
the aggregate's selected pin. This is not a successful paired release. GitHub
status observation was interrupted by API rate limiting at 22:33 UTC; public npm
receipt and exact tarball identity were independently verified.

Contracts local `63678033f7` reached remote main as
`1709acf2a11516476b21b30d02e8b88fa0480d3c`; published **0.0.71** was downloaded
and verified with its exact SafeFS 1.0.916 dependency. Isolated forced build,
lint, source/test types and **731 tests** passed. Updating Printf exposed an older I/O
engine Contracts/SafeFS nominal type mismatch. Updating I/O in turn exposed its
regex-engine test dependency's older ShellValue contract. Publish this dependency
chain in order, without casts or installed-manifest patches. Regex local
`13ff9f04ec` reached remote main as
`5d6997deb06d39d91edfc1fe23d779c0ce0edc8e` after isolated forced build, lint,
source/test types and **1,397 tests** passed. Its published **0.0.90** tarball was
verified. Publisher 51858591874 passed; Contracts publisher 51858150945 also
passed. The SafeFS job in coordinated run 51857018084 completed successfully;
the run failed only in the paired Bash job.

Additional reproduced follow-ups: `trap -l` throws `Unsupported trap signal
listing` instead of listing signals (`out/durable-trap-signal-list-gap.log`).
Comparing a host descriptor 7 with its command-facing wrapper reports false
(`out/durable-host-descriptor-identity-gap.log`); the wrapper currently fabricates
a synthetic identity. Preserve borrowed descriptor reads while repairing its
identity proof. These are not fixed by the shell-file binding change.

I/O engine local `408fadd2da` reached remote main as
`ca12ffca5b37a555e51f825dfd721a0014e74646` after isolated forced build, lint,
source/test types and **549 tests** passed. Its exact pins are Contracts 0.0.71,
SafeFS 1.0.916 and regex engine 0.0.90. Published **0.0.117** was downloaded
and verified; publisher 51858847135 passed.

Printf local `212fe1a157` reached remote main as
`803c6aea166468a44d33fbceb9a6b8f6e3e63695` after isolated forced build, lint,
source/test types, **25 Rust tests**, **77 JavaScript tests** and **three installed
runtime tests** passed. It pins Contracts 0.0.71, SafeFS 1.0.916 and I/O 0.0.117.
Publisher 51859107003 passed; published **0.0.45** was downloaded and its
source revision and SHA-512 verified.

The durable fix local `41ae85e711` reached remote main as
`dea8b95fde350015d6ea5452065ac25b7ef669c2`. All **4,503 tests**, build, lint
and both type checks passed in a fresh isolated checkout with forced Turbo.
Local focused checks passed **60 tests** and build. The fresh-process inode probe
passed **42 restarts**, one effect and one inspection, comparisons
`[true, true, false]`, no comparison opens and no final file bindings. It retained
the original command ceiling despite larger limits supplied on restore.
Publisher **51859444958 passed**, publishing **0.0.200**. The downloaded
63-member tarball matches the exact source revision and allowed contents. SHA-512:
`UjljC39QE465FGBnWvC20vD8o2N4+dr2z8e28n+SaYrJdnF/MWYbFc/Ol+/1up9Q9amakbip4qK9j5Za+zvfMA==`.
**90 installed tests**, all **seven background-recovery cuts**, and the same
**42-restart inode probe** passed against the downloaded package. Root CI
51859444977 is pending and Pages 51859444919 is running at 22:49 UTC. Earlier
receipt root CI 51856073201 is still running; its watcher exited on API rate
limiting, which did not establish CI failure. The delivery worktree was removed.
Snapshot format remains 145. Consumers remain unconnected and the 96-hour goal
is still active. Completed consumers, tarballs and logs can be purged; preserve
the reusable inode probe and evidence for unresolved follow-ups.

## Borrowed host descriptors — 2026-12-25

The remaining host-descriptor gap was reproduced by three durable tests before
implementation: a command wrapper could not prove equality with host descriptor
7, and two selections before/after host rebinding incorrectly compared equal.
The existing wrapper created and cached a new synthetic source instead of
retaining each selected host lookup. The prepared durable implementation removes
that fallback and requests explicit delegation when no shell binding exists.
Shell-owned files still supply their retained inode proof, and shell streams
still use the scheduler. No snapshot format changes are planned.

SafeFS descriptor tables now distinguish a supplied source, `undefined` (hidden),
and `null` (borrow the host endpoint). Delegated lookup owns its complete lower
lookup chain; reference retirement and view destruction release that chain even
when cleanup fails. Standard aliases use the same delegation, directory listings
merge canonical host descriptors once, and hidden or noncanonical numeric names
remain hidden. Each selection survives later host rebinding and relative symlink
resolution retains the selected parent through a directory replacement.

Eight new filesystem tests cover these cases, falsy cancellation, no accidental
opens, independent handles, automatic cleanup and cleanup failure. Four initial
tests failed before implementation; a later listing test caught exposure of raw
`007` entries. Final focused checks passed **230 tests across 19 suites**, lint,
source types and test types. SafeFS local `ac88524c15` reached remote main as
`85b59b29b1303676b83db5d6bbf81257d8a700d1`; CI **51861534052 passed**.
Publication **51861534039 reached public SafeFS 1.0.919**, after coordinated release 51859542544
successfully published SafeFS/Bash 1.0.918 from `afc9b9b470f9e623f974894283cf15ea4c653d3e`.
That earlier version does not include this fix. Observe the exact new release,
verify its artifact, then update Contracts → regex → I/O → Printf → durable pins.
Do not use casts or installed manifest edits to hide nominal dependency conflicts.

The durable source and three regression tests are dirty and must wait for those
published dependencies. Evidence: `out/durable-host-core-red.log`. The prepared
`out/durable-host-fresh.mjs` currently fails against 0.0.200 because host entries
0 and 7 disappear from the command directory listing. Its initial resource
counter was corrected to count only inspection lookups, excluding file creation;
the recorded red result now comes from the directory-list assertion on Node 26.
It must pass against source and the eventual downloaded durable artifact before
claiming fresh-process recovery. The SafeFS delivery worktree was removed.

Prior inode implementation Pages 51859444919 passed; receipt Pages 51859934222
was cancelled. Receipt root CI 51859934399's watch exited 1; recheck the actual
conclusion before categorizing it. The 96-hour goal remains active.

The downloaded **SafeFS 1.0.919** matches source
`85b59b29b1303676b83db5d6bbf81257d8a700d1`, has 303 allowed package members,
no external runtime dependencies, and the nullable descriptor table declaration.
SHA-512: `EGBiInGYdsM9pAnwgdKwtu7EW7GWhN+xNNIotejQjWGu+/11NCChFSzWhQSWZOJ2DCw3VMV65K6U80xlToModQ==`.
Separate empty npm and Bun consumers, fresh caches and no credentials passed
identity, rebinding, aliases, listing, cancellation and retained-handle checks.
The registry briefly exposed metadata before its tarball; the exact tarball was
retried and verified before changing any consumer pin. The paired release's
final conclusion remains to be observed. GitHub API rate limiting can stop a
watch without establishing a terminal workflow state.

Contracts local `6380a406ba` reached remote main as
`9946c3f1d51a4175f965be92ef5227b59c7a0214`, after forced isolated build, lint,
types and tests passed against SafeFS 1.0.919. Its publication is being observed
through the package registry. Continue with regex, I/O, Printf and durable pins.
Prior receipt root CI 51859934399 is confirmed failed: checks job 160336988902
and package jobs 160336989403, 160336989415, 160336989424, 160336989518. Fetch
current job logs when rate limiting clears; do not label repository CI green.


### 2026-12-25 23:26 UTC: descriptor enumeration cancellation

Contracts 0.0.72 and regex 0.0.91 were verified against their published tarballs
(source commits `9946c3f1d51a4175f965be92ef5227b59c7a0214` and
`828ddf89653ad0b6220719ff111940811adff0dd`). Further public-artifact probing
found callback-triggered cancellation returning successful descriptor listings
in SafeFS 1.0.919, so consumer upgrades stopped before I/O, Printf and durable.

Twelve new cancellation regressions cover delegated/hidden backing entries,
unavailable aliases, iterator exhaustion and creation, stale cursors including
zero-length reads, and revalidation after successful/failed attributes. The
original ten-case matrix failed against the delivered implementation; iterator
creation found another callback after cancellation. All 286 tests across 12
focused suites now pass, with lint and source/test type checks. Local commit
`453e292684` reached remote main as
`d25ee1904079af5a01e3edfa91bfe51da938787a`; ancestry was verified and the delivery
worktree removed. CI 51863920414 is running; coordinated publisher 51863920246
is pending behind 51861534039. Public artifact verification is running with the
new callback-cancellation probe. Do not advance pins until it succeeds; then
update Contracts and regex again before I/O → Printf → durable.

Root CI failure logs remain unavailable due GitHub API rate limiting (HTTP 403);
its failed conclusion remains recorded, not waived or counted as passing.


### 2026-12-25 23:36 UTC: verified cancellation artifact and signal spellings

SafeFS **1.0.920** downloaded tarball matches `d25ee1904079af5a01e3edfa91bfe51da938787a`;
303 members, no external runtime dependencies, fresh credential-free npm/Bun
consumers pass identity, rebinding, aliases, listing, callback cancellation and
stale-cursor precedence. SHA-512:
`bO0aA3hX0DsKmrOZdz/PV9BST7vPEN0tTD1++TzsOBI+x3rM78JS4hfeL33s5BFftKyWeslnGr2B1LIxmdGa1w==`.
The expanded consumer probe fails on the previous downloaded 1.0.919 tarball.
CI 51863920414 succeeded; paired release 51863920246 is still being watched.

Contracts local `cd8a708f32` reached remote main as
`dde25ebf69a882b44b200077c12d2eb2970b8699`, after 731 tests and build/lint/types.
Published **0.0.73** tarball source and SHA-512 were verified. Regex's matching
dev pin passed its full selected checks; local `0af10c253b` reached remote main
as `cf5cbea17bbe1b0b65cf07c51411f82f56eb1fb3`. Publication is pending observation.
Continue I/O → Printf → durable with these final dependency versions.

An independent Bash reference check found ASCII signal case variants rejected
and prefixed numeric/EXIT operands incorrectly accepted. Ten of sixteen new
checkpoint tests failed first. Signal-name normalization now accepts `term`,
`sigterm`, `SigUsr1`, `exit`, and numeric aliases, while rejecting `SIGEXIT`,
`SIG0`, `SIG15` and Unicode lookalikes. All **4,519** durable tests, build, lint,
and both type checks pass in an isolated checkout containing only this change.
Local `59e079b127` reached remote main as
`0e96810c3c9f6e7bcfd4acb63a9490357c256bdc`; observe its publication and test the
downloaded artifact. This does not implement the separate pending `trap -l` gap.

Root CI logs were finally retrieved for 51859934399. They confirm markdown-reader
Setext/Unicode navigation, Toolcraft Rust quote/Setext/URL handling, frontmatter
Rust cyclic aliases and auth-store Rust leading-BOM preservation failures, plus
root validation. No repository-wide green claim is justified.


### 2026-12-25 23:50 UTC: borrowed descriptor delivery

Dependency chain is delivered and its publishers are green:
- Contracts **0.0.73**, CI 51864855439, remote `dde25ebf69a882b44b200077c12d2eb2970b8699`.
- Regex **0.0.92**, CI 51865130039, remote `cf5cbea17bbe1b0b65cf07c51411f82f56eb1fb3`.
- I/O **0.0.118**, CI 51865365760, remote `9b9d232996e203959948a2dc944535a325cc7054`
  (local `37a41898d3`, 549 tests plus build/lint/types).
- Printf **0.0.46**, CI 51865719896, remote `ce4f1d54b13772b9c330e033aac0ddf5f4fd0400`
  (local `73b183813b`, 25 Rust tests, 77 JS tests, three script tests and build/lint/types).
All four downloaded tarball source revisions and SHA-512 values were verified.
Printf's cherry-pick preserved concurrent numfmt, protocol and iconv upgrades.

Signal spelling release **0.0.201**, publisher 51865105379, passed 37 installed
trap tests and all seven background recovery cuts. Tarball has 63 allowed files;
SHA-512 `C8oH+gDZ4ebA/K/upQPcQOBDy+yTZblch3GSPbrJ8ujw19CtMAYu6x/clhllBT1FqEoy/PqkFFSRSby0sM6ISw==`.
Registry metadata download initially failed with an incomplete response; the
successful check reused the verified exact-version metadata and downloaded,
hashed, and installed the tarball. npm 12 also required the explicit remote
package setting already used in isolated builds.

The durable install initially retained SafeFS 1.0.916 because isolated preparation
preceded manifest edits. Re-running the maintained preparation after the pin
updates fixed its lock and installation; the installed version/revision were
explicitly checked as **1.0.920 / d25ee1904079af5a01e3edfa91bfe51da938787a**.
Prepare after editing pins. Earlier local Contracts next-version checks had also
prepared before editing; its successful owning CI validates the final published
pins, so do not treat the earlier local installation as separate version proof.

Full verification exposed temporary descriptor backup 10 leaking into ordinary
command contexts. Recorded Bash checks confirm external commands exclude it,
while hosted builtins may use it. Added two regressions; the external case
failed first. Invocation capture now removes those backups for external commands
and retains builtin behavior. Together with borrowed endpoint delegation,
retained identity, canonical listings and rebind tests, **4,524 tests** now pass,
plus build, lint, source/test type checks. Snapshot version remains **145**.
Final source fresh-process probes passed: **27 host, 42 inode, 75 routing, 94
conditional-descriptor restarts (238 total)**, exactly-once effects and original
command ceilings. Host comparison opens remained zero and temporary lookups were
released.

Local `2dc4f64987` was rebased after a concurrent-main push rejection and delivered
as `4cafca36cd03888719b40ac23c6845bf1f31296e`. Remote ancestry and identical tested
package contents were verified; delivery worktree removed. Publisher and artifact
qualification are now pending. The monitored SafeFS/Bash coordinated release
51863920246 is still waiting for the Bash public receipt. Do not mark the 96-hour
goal complete. `trap -l` remains a confirmed gap.


**Published artifact qualification, 23:53 UTC:** owning CI **51866505092 passed**
and published durable **0.0.202**, source
`4cafca36cd03888719b40ac23c6845bf1f31296e`. Downloaded tarball contains 63 allowed
files, with SHA-512
`Hqh0+SsRd7HcPp3BQG4akxikyJa01Xei5q/ZRn+X01RyubUkDmMwNKDYCAzT0TbZ3IBVKMTYAg9xvaylRTZl6w==`.
All **100 installed descriptor tests**, **seven background recovery cuts**, and
all **238 fresh-process restarts** passed against that artifact. The host scenario
retains exactly one effect, two inspections, comparison rows
`[true, true, false, true, true, false]`, zero descriptor opens and the original
command ceiling. Installed source/output/status behavior matches the source checks.
Root CI **51866505170** is still running; Pages **51866505145** was cancelled.
SafeFS/Bash coordinated publication **51863920246** still awaits the public Bash
receipt. Those are separate from the successful durable publisher and artifact
verification. Existing goal was read and remains active; it was neither recreated
nor marked complete.


### 2026-12-26 00:06 UTC: resumable signal catalog

The coordinated SafeFS/Bash release **51863920246 succeeded**, including its
final anonymous npm verification. This closes the outstanding 1.0.920 release
monitor from the descriptor work. Descriptor receipt local `4078707afd` reached
remote main as `6a1d2e1ebfa1820ab9531eddcbdd6cb7c73ddc50`; its sparse delivery
worktree was removed. Root implementation CI **51866505170 failed** and receipt
CI **51867064621** was still running when last checked; Pages receipts were
cancelled. Do not treat package publisher success as repository-wide success.

Implemented the confirmed `trap -l` gap with an explicit `signal-list` AST frame
and `before-signal-list` boundary per catalog entry. A recorded C-locale Bash
listing supplies all 62 Linux signal names/numbers; every advertised signal is
accepted. The cursor survives queued writes, bounded pipes and early reader exit.
`-lp`/`-pl` preserve handlers and ignore trailing operands like Bash; bad options,
closed output, pattern ceilings and forged frame metadata fail explicitly.
ASCII signal case behavior is preserved; numeric real-time `RTMIN+n` operands
resolve to canonical names. Untrapped host-delivered CHLD/URG/WINCH are ignored.
This does not yet emit CHLD automatically for child completions.

The initial 13 cases failed before implementation. Three additional real-time
alias tests failed before their parser correction. Final tests include live pause
at RTMIN, aborting the old instance, restoration and a handler that runs once
without repeating completed catalog output. Source snapshot format is now **146**;
145 snapshots are deliberately rejected. All **4,551 package tests**, build,
lint and source/test types passed through forced isolated Turbo checks. Source
fresh-process verification passed **78 normal restarts** (62 catalog entries,
one external effect, status 0) and **34 early-reader restarts** (one effect,
status 141), retaining original command and pipeline limits.

Local `2e63612846` reached remote main as
`aa8cc066128ea86e9e5e838c0a9899c02ad6688a`. Ancestry and identical tested package
contents were verified and the delivery worktree removed. Publisher
**51868158416** is running; root **51868158400** is pending and Pages
**51868158287** is running. Registry monitor writes
`out/durable-host-trap-listing-metadata.json`; it is not yet a release receipt.
After publication, run the downloaded artifact's trap suites and
`out/durable-trap-signals-fresh.mjs`, then update this record and clean consumers.

**Next validated gap:** `trap 'record child' CHLD; : & wait; record done` completes
with only `done` in the durable core; the equivalent recorded Bash script prints
`child` then `done`. Evidence: `out/durable-chld-gap.log`. Investigate child/job
completion scheduling and durable notification ownership; no production change
for this gap has been made. The 96-hour goal remains active through Dec 28 04:51 UTC.


**Artifact qualification:** publisher **51868158416 succeeded** and published
durable **0.0.203**, revision `aa8cc066128ea86e9e5e838c0a9899c02ad6688a`.
The downloaded tarball contained 63 allowed files; verified SHA-512:
`sl+K4ciW4P2wLeD53zn4J089VaXcIqKccmkyDmWGGq05SlgtKc4fd8XSkCoRx3IM5d9hb2yBJsfa/Wz7FlsgtQ==`.
All 64 installed trap tests, seven background recovery scenarios, and 112 fresh
process restarts (78 normal, 34 early-reader) passed. Effects remain once and
original command/pipeline limits survive. Pages **51868158287 succeeded**; root
**51868158400** was still running at verification.

Automatic CHLD implementation is now in progress. Recorded Bash comparisons
cover background jobs, each pipeline process, foreground external commands,
subshells, command/process substitutions, waits and handler recursion. Initial
23 tests had 22 failures. The first implementation exposed lost completions
during another handler and duplicate pipeline coordinator notifications; both
were corrected. Thirty focused tests now pass, including saved parent scopes,
independent child handlers, statuses, limits, malformed counts and live pause.
Snapshot format advances to 147. Final isolated checks, delivery and publication
remain pending. Local checkout lint found older SafeFS declarations; final checks
will install the exact manifest pins in the isolated delivery checkout.


**Isolated verification:** exact SafeFS **1.0.920**, source
`d25ee1904079af5a01e3edfa91bfe51da938787a`, installed before forced Turbo checks.
All **4,581 tests**, build, lint and both type checks passed. The stale local
installation produced four descriptor failures and one type failure; all five
pass with the pinned dependency. Fresh-process validation passed **315 restarts**:
92 background/pipeline, 69 monitor, 87 nested scope, 67 handler-recursion.
Handler counts are 5/3/4/1, each scenario has exactly one external effect, and
original command/pipeline limits persist. Local implementation commit
`3c5f1a4008` is prepared for remote delivery. The 0.0.203 artifact consumer was
removed after qualification. Root CI **51868158400 failed** in root lint and
package batches 0/1/5/6; detailed log retrieval hit GitHub API rate limiting.
Do not report repository-wide checks as green.


**Automatic CHLD delivery:** local `3c5f1a4008` reached remote main as
`5103a3cd982a89072ab18c554f4cb7dcb78321c1`; ancestry and identical tested package
contents were verified and delivery checkout removed. Owning CI **51869729853
succeeded**, publishing **0.0.204**. Verified its exact revision, 63 allowed
tarball members and SHA-512
`1c4WFE6PSLnvv+NCK94mJfhLkQmnvI8bRTACy9RIbya3xSU63dWHq0Jd3tL9wZ0MGJ/jDhSxe0LH7HL+AGWDdQ==`.
All **80 installed tests**, seven background recovery cuts and **315 fresh-process
restarts** passed. Root **51869729797** remains running; Pages **51869729759**
succeeded.

Follow-up regressions validate failed external lookup/redirection notifications
and handler descriptor cleanup. A Bash reference corrected an initial test
assumption: closing a readonly named descriptor succeeds without assignment;
that fixture was removed. The remaining 25 cases exposed 16 failures before
fixes. Fifty-five combined CHLD tests now pass. The handler waits for command
redirection cleanup while preserving surrounding group redirections. No snapshot
format change is needed for this correction. Full isolated verification remains
pending.

Next confirmed boundary: `set -e; trap 'echo child' CHLD; trap 'echo exit' EXIT;
external-failure` must deliver CHLD before EXIT. Current unwind handling defers
it and needs a durable cleanup phase. This is not yet implemented.


### 2026-12-26 00:31 UTC: child cleanup and batched delivery

The failed-launch/descriptor correction passed **4,606 package tests**, build,
lint and both type checks using the exact pinned dependencies. **135 source
fresh-process restarts** covered successful external redirects (24), monitored
commands (32), failed redirection (24), failed lookup (23) and redirected groups
(32). Each has one handler; successful commands have one effect and failed
commands have none. Descriptor receipts are rebuilt by the host without repeating
truncation or completed effects.

Local `545226b165` reached remote main as
`fafa911af66449c6bd40c0aee9a5ce7cf17de24f`; tested package contents and ancestry
were verified and the delivery checkout removed. Publisher **51870625965 passed**
and published **0.0.205**. Its downloaded artifact passed **69 installed tests**
and seven background recovery scenarios. Its 63-file tarball matches the exact
source and SHA-512
`p6SyI01oTViKZqpErTrq+CKCJiU3dF7BC1nNIKGfMbUzVfh5rBROV7t2TSI5WLJyGSge8nlf7DGgGNRus+xNiA==`.
Installed fresh-process verification is running. Root CI **51870626045 passed**,
and Pages **51870626026 passed**. This supersedes the earlier failing root run
51869729797 for current delivery; prior root failures were not repaired by this
package change.

Shutdown reference checks exposed a prerequisite batching rule: Bash captures
one CHLD action for a batch, even when the action unsets/replaces itself. The
first handler sees the interrupted status/PIPESTATUS; later handlers see the
previous handler's results; the full batch restores the original pipeline.
Seven new tests failed before adding selected batches to signal AST frames.
Eight focused batch tests now pass, including malformed progress and live pause
after the first effect with retained command ceilings. Snapshot version is 148;
147 is rejected. Full isolated verification and six source restart scenarios are
pending. CHLD-before-errexit remains the next implementation task.


**0.0.205 installed fresh verification passed:** all 135 restart scenarios match
source effects, stdout and retained file contents. The artifact consumer was
removed.

**Selected child batches:** four additional Bash comparisons showed that exit
and errexit inside a CHLD handler retain the interrupted status (even explicit
`exit 9` after status 7 exits 7); `return 8` from an inherited function remains 8.
Four new tests failed, then passed after applying the saved batch status during
exit unwinding. KILL remains 137 and skips handlers. Final isolated checks passed
**4,619 tests**, build, lint and both type checks. Fresh-process source checks
passed **535 restarts**: selected handler 82, pipeline statuses 57, children 89,
monitor 68, scopes 87, handler recursion 67, explicit handler exit 40, handler
errexit 45. The final two probes followed the exit-status correction; the first
six cover unaffected normal batch paths. Local commit **`a1f8c05f93`** is prepared
for delivery. Format is **148**.

For the next CHLD-before-errexit fix, preserve function locals and surrounding
redirections when draining child handlers. Recorded evidence is in
`out/durable-child-errexit-reference.json` and
`out/durable-child-errexit-descriptors-reference.json`. A function redirected to
a file sends its child handler there, while EXIT runs after function cleanup.
A direct external command's own redirection must be cleaned before CHLD.
Do not simply drain after all frames unwind: that loses locals and group fds.
A candidate is an initial cleanup phase on the existing unwind frame: release
only the failed command's completed simple frame and matching redirect scope;
then admit the selected child batch before continuing ordinary unwind. Snapshot
validation must permit only that specific signal/unwind nesting. Handler return
can replace the pending exit; handler exit must preserve the original batch
status, and KILL must still bypass handlers. No production code for this phase
has been written yet. The 96-hour goal remains active through Dec 28 04:51 UTC.


### 2026-12-26 00:47 UTC: fatal child cleanup

Selected batches local `a1f8c05f93` reached remote main as
`f69ae4eff867fe01454578b9b05de3ee8143c59c`; package equality and ancestry were
verified and checkout removed. Publisher **51871820796 passed**, publishing
**0.0.206**. Exact source, 63 tarball files and SHA-512 were verified:
`/UIN8xI7KJx7KU2kwoCPATFZNZ57xr9ZvSigyRzDc8FCPGInrOTc4GlDYO+ClFgrXJ2Yf45+YvkyrgAAxde4WQ==`.
The downloaded artifact passed **82 tests**, seven background recovery cuts and
all **535 fresh-process restarts**. Consumer removed. Pages **51871820653 passed**;
root **51871820767 failed**, so the preceding successful root run does not cover
this latest revision.

Fatal child cleanup implementation is underway. Fourteen recorded cases failed
first, including CHLD before errexit, local/descriptor scope, control transfers,
function-context explicit exits and EXIT override. An explicit `exit 9` in CHLD
keeps 9 when a function context is active; outside functions it retains the
interrupted status. An EXIT trap can still override either result. This corrects
the overly broad exit rule from 0.0.206.

Unwind frames now have an initial `children` cleanup phase. Only the failed
command's completed simple frame and its own redirect scope are cleaned before
CHLD runs; locals and surrounding scopes stay active. Saved exit-status selection
prevents function unwinding from changing the selected explicit-exit result.
Version **149** includes this state. Snapshot validation admits the precise child
signal/unwind nesting, rejects malformed phases/counts/status-selection flags,
and rejects format 148. Live pause and KILL cleanup regressions pass.

The new group test exposed three incorrect older reference expectations. A fresh
12-case Bash 5.2.21 comparison (`out/durable-errexit-current-reference.json`)
confirms root compound redirects restore before EXIT; compound context inside
a function remains different. Corrected those three assertions first and
observed failure before fixing root descriptor restoration. **99 focused tests**
now pass. Full isolated checks and new fresh-process scenarios are pending.


**Fatal cleanup verification:** full checks initially exposed two more outdated
root-pipeline/source EXIT descriptor expectations. Native Bash comparisons
confirmed EXIT restores those root descriptors too; corrected the assertions
and added the resulting stdout assertions. Final isolated build, lint, source/test
types and **4,636 tests passed**. All **450 fresh-process restarts** passed:
root 45, locals 57, group 50, pipeline 68, failed redirection 44, function handler
exit 61, return 63, handler failure 62. Failure invocations occur once (zero on
redirection failure); retained files, handler output/status, original budgets and
released descriptor receipts match the reference. Snapshot version is **149**.
The current implementation and this accumulated progress record are ready for
commit/delivery; publication is not yet claimed.

Root CI **51871820767** logs are now available. The only failing rule is
`no-cross-package-relative-import` for the remote-only
`packages/markdown-reader/src/core/lazy-blockquote.test.ts`: its Vitest mock
dynamically imports `../../../toolcraft-design/src/terminal-markdown/parser.js`.
It deliberately bypasses the pinned public dependency to exercise current source.
A correct fix needs the intended published parser/pin or a maintained test resolver;
blindly replacing it with a self-mock or deleting coverage would not establish
that the consumer uses the fixed parser. No markdown-reader change was made.

### 2026-12-26 01:02 UTC: stopped-child notifications

Fatal cleanup local `b9ff56d3e8` reached remote main as
`7cb24031f1bf689711e419d9f2804b6f13d5a0fb`; tested package equality and remote
ancestry verified, delivery checkout removed. Publisher **51873736470 passed**,
publishing **0.0.207**. The actual 63-file tarball's source and SHA-512 matched:
`ZpEZibn4Nf3y2dAFTQWGfahuDDvkh+nDjGnpKiColQVr5Vlvp1+Xh79goB26ZaCK9odFFucvzdF4w882i5kCmw==`.
Downloaded artifact passed **112 tests**, seven background recovery scenarios
and all **450 fresh-process restarts**. Consumer removed. Pages **51873736374
was cancelled**. Root **51873736440** has failed jobs; log access was rejected by
GitHub's API rate limit, so no new root-failure cause is claimed.

Native Bash comparisons establish that child stops notify CHLD only while the
owning shell has job control enabled. Each pipeline stage notifies independently;
CONT does not notify. Changing monitor mode before the stop changes admission.
Eight new cases failed before implementation. The existing job-stop update now
queues a notification for an actual child transition, excluding the pipeline
coordinator. It uses the original owner's environment and the child's originating
frames, preserving nested-shell ownership and recursive-handler suppression.
The existing serialized count is sufficient; format remains **149**.

All **127 focused tests** passed, including STOP/TSTP/TTIN/TTOU, enabled/disabled
monitor mode, stages, saved parent scopes, waits, caught/ignored stops, KILL,
recursive CHLD suppression, and live pause with retained limits. Full isolated
build/lint/types and **4,660 tests passed**. All **346 fresh-process restarts**
passed: plain 26, monitored 36, pipeline 45, monitored pipeline 57, killed 27,
monitored killed 38, killed pipeline 51, monitored killed pipeline 66. Every stop
crossed a process boundary before CONT/KILL; commands ran once or zero times on
termination, and original quotas survived. This change is ready for delivery;
its publication is not yet claimed. The 96-hour goal remains active.

### 2026-12-26 01:08 UTC: stop release and root parser correction

Stopped-child local `73847da6bf` reached remote main as
`966b4601faafceb5cdf2a021a4bd65af0a75b5eb`; package equality and remote ancestry
verified, checkout removed. Publisher **51874703405 passed**, publishing
**0.0.208**. Source and SHA-512 of the downloaded 63-file artifact matched:
`y0HwVaE6hiXNdZXp58Loyh3FBaD95bxs+5soLcDCr05UzWQZP3CXBcF35QkGv6argpyRz5WwTZ+LJztilW2rlg==`.
Its **127 tests**, seven background recovery scenarios and all **346 fresh-process
restarts passed**. Consumer removed. Root **51874703385** and Pages **51874703435**
were still running at this record.

Root **51873736440 failed**. Downloading individual job logs with
`gh api .../actions/jobs/<id>/logs --allow-escape-sequences` worked after the
whole-run log download was rate-limited. Confirmed failures: Markdown-reader's
cross-package mock and stale parser pin; auth-store-rust UTF-8 BOM preservation;
frontmatter-rust cyclic YAML diagnostics; toolcraft-design-rust URL controls and
lazy blockquote behavior. These latter Rust implementation failures remain open.

Markdown-reader's installed parser 0.0.2 reproduced **five failures** locally.
Removing its source mock exposed **two more**, confirming that simply deleting
the mock would not be a fix. Pinned only that consumer to published
**toolcraft-design 0.0.42** (source `fdb43f931e2971eac8e639dc6ea3b24019c4b968`,
containing the parser fixes), regenerated the root lock and removed the mock.
Build closure, ESLint, repository cross-package-import rule and all **81 tests**
passed; maintained coverage gate passed with **91.3% lines**. No rendering source
or visual behavior was changed in the CLI. Root parser local worktree commit
`f0e876fd20` reached remote main as `6e7c021d8bb232a8468f260e94eddb4c95b1dabf`;
consumer package equality and remote ancestry verified. This does not claim
success for the unrelated Rust parity failures or the repository-wide CI run.

### 2026-12-26 01:18 UTC: overlapping child handlers

Bash comparisons reproduced suppression of an existing child's completion while
its CHLD handler is running. A long handler and a handler that waits for the child
both receive one callback; a short handler can return before the child completes
and receive a second callback later. Two new stop/resume/termination regressions
failed first with duplicate callbacks. The owner-environment lookup now suppresses
new transitions during that environment's selected CHLD signal/handler frames.
Already selected batches remain intact. Other signal handlers and nested shells'
independent CHLD handlers remain independent. Checkpoint format stays **149**.

Updated exact counts in the concurrent fixtures: their cooperative schedule places
later completions inside the first handler. Added a serial `: & wait; : & wait`
fixture to require two notifications when the first handler has returned. Kept
explicit assertions for pending stop counts, nested owner scope, invocation counts
and budgets. All **133 focused tests** passed. Full isolated build, lint, types
and **4,666 tests passed**. All **282 fresh-process restarts** passed: normal
completion 50, termination 50, later notification 72, nested shell 66, unrelated
signal handler 44. Effects run once (zero on termination), handlers and statuses
match the expected scope, and saved limits survive every process restart.

Stop-release Pages **51874703435 passed**, root **51874703385 failed**. Parser-fix
Pages **51875265507 passed**. Parser-fix root **51875265720** remains running and
has an auth-store-rust failure. That implementation still uses a BOM-stripping
TextDecoder for decrypted plaintext; investigation is continuing separately.

### 2026-12-26 01:22 UTC: overlap artifact and remaining root CI

Overlap local `fa00718b95` reached remote main as
`73143ae9a8e4780b8246c0ff682d799fc3925341`; package equality and ancestry verified,
checkout removed. Publisher **51876408428 passed**, publishing **0.0.209**.
Exact revision, 63-file tarball contents and SHA-512 verified:
`xkOvPyrdVkiqdqSorNlTP7L+BTXaevIz313/tuEwve6q/p6n2C8ioZ6IVe6IqcPn6upyte9y+Td05uh868HPEQ==`.
Downloaded artifact passed **133 tests**, seven background recovery scenarios and
all **282 fresh-process restarts**. Consumer removed. Pages **51876408459 passed**;
root **51876408481** is still pending/running.

The BOM defect reproduced as **four failures** against the built auth-store-rust
wrapper. Preserving the BOM in decrypted plaintext (`ignoreBOM: true`, with strict
UTF-8 retained) passed isolated build/lint/types, **109 reference tests**, **45 Node
tests**, and **16 Rust tests**. Local worktree commit `a658dba8c4` reached remote
main as `9c39b0435b7b65278c5ef3a3e379bdf78c390390`; ancestry verified and checkout
removed. Root **51876552809** is still running. No package publication is claimed.

Parser-fix root **51875265720 failed** in auth-store-rust and frontmatter-rust.
The latter has now reproduced **six reference failures** plus a new Rust failing
test: the YAML engine correctly rejects cyclic aliases, but the frontmatter API
returns the engine's configuration-cloning message instead of `Cannot parse
cyclic frontmatter.`. A focused mapping preserves the body and returns the
contract's diagnostic without a syntax position. Its full selected checks are
running in `out/durable-root-cycles-check`; this correction is not yet committed.
The 96-hour durable-core goal remains active, with no consumer integration.

**Cyclic diagnostic delivery:** selected build closure and lint passed, followed
by the maintained unit route: **9 Rust**, **10 Node**, and **26 reference tests**
passed. Local/delivered commit `c9a95554b8bde23244505c90b92d3e4d1ef9fe37` is verified
on remote main; checkout removed. Root **51877111472** and Pages **51877111491**
are pending/running. BOM Pages **51876552768 passed**; its root run remains active.
Overlap root **51876408481 was cancelled**, so its publisher/artifact evidence
must not be presented as a successful repository-wide run.

### Next durable implementation: script-driven job signals

The core currently lacks the shell `kill` builtin. Added
`src/kill.test.ts` with **16 failing cases** before implementation: signal listing,
option diagnostics, builtin/command resolution, TERM/KILL/USR1 delivery to virtual
background jobs, and signal-zero probes, with restore at every boundary. This
new file is uncommitted and intentionally red; no production kill implementation
has been written yet. The already-published 0.0.209 still has its 4,666-test gate.

Recorded Bash option behavior in `out/durable-kill-options-reference.json`.
`-s` and `-n` accept names or numbers and attached operands; `-l`/`-L` share the
existing catalog layout, while operands map names to numbers and numbers/statuses
to names. Invalid list operands do not prevent subsequent operands. `kill -0`
checks existence. No actual host processes should ever be signalled by the core:
all targets are the execution's logical tasks/jobs. Group delivery needs its own
saved cursor and a boundary before each target; completed deliveries must not
repeat after restore.

Additional reference `out/durable-kill-reserved-reference.json`: Bash accepts
numeric trap signals 32 and 33, prints them without a SIG prefix, rejects SIG32,
and omits these two entries from the signal catalog. `kill -l 32 33 160 161`
succeeds without output. Current `signalName` does not support them. Account for
this when implementing numeric signals rather than silently misclassifying them.
The current snapshot format remains 149; new command frames will need validation
and a format revision. Inspect `#selectJob`, `#jobGroup`, and job `processes`:
a pipeline's coordinator is an implementation task, while the listed leader and
`$!` use stage IDs. Group signalling must preserve stage handlers and avoid
coordinator-induced duplicate/cancelled delivery. The 96-hour goal remains active.


### Virtual kill delivery (2026-12-26)

Implemented the pending signal builtin using AST frames. Each operand has a
`before-kill` boundary; each selected virtual target has a
`before-kill-delivery` boundary and a saved cursor. Completed deliveries are not
repeated after restore. Controlled jobs include nested group members; pipeline
coordinators are excluded so stages retain their handlers. Descendants are
selected before owners, and the sender comes last. Signal-zero probes, numeric
and named options, listings, partial success, STOP/CONT, reserved numeric signals
32/33, and builtin resolution follow the recorded behavior. Snapshot format is
now **150**. No host process signalling or consumer integration was added.

TDD reproduced missing behavior, incorrect group selection, omitted nested
members, invalid saved targets and numeric operand parsing before their fixes.
The isolated exact-dependency build, lint, both type checks and **4,722 tests**
passed. The new kill suite has **56 cases**, including every-boundary restore,
bounded catalog streaming, live pause between stage deliveries, malformed
snapshots, and cumulative quotas. Five fresh-Node scenarios passed across
**520 restarts** (26 single-task, 199 pipeline, 207 group, 42 STOP/CONT, 46 partial
success), preserving outputs, statuses, delivery order and restored ceilings.

Local commit **62be96903c** was delivered as
**f79bf419bfed069326217cd1b4bb2a4b88c870e0**. Remote-main ancestry and package-tree
equality were verified, then the delivery worktree was removed. Owning publisher
**51879793291 passed**, publishing **0.0.210**. Downloaded-artifact qualification
is running; publication alone is not its result. Root **51879793250** remains
pending/running and Pages **51879793170 was cancelled**.

The prior BOM root **51876552809 passed**. Follow-up Pages **51877998281 passed**;
its root **51877998419 failed** in the actionlint download (XML response executed
as shell) and toolcraft-design-rust parity (URL controls, lazy blockquotes,
setext heading indentation/multiline content). These failures are captured and
remain follow-up work; no correction is claimed here. The 96-hour goal remains
active until at least 2026-12-28 04:51:24 UTC.


**0.0.210 downloaded-artifact qualification passed:** the installed tarball
matches the exact source revision above and SHA-512
`GhstLWwoiRm0FOSD6gJTnUYYt2XtoJdLWuQ06UG9BNLU8G4j5FXBqflgdYZA6BvE7GOPUCtal+yELan3y9xPMQ==`.
Its 65 members contain runtime output, manifest, README and license only.
**116 installed tests**, seven background-recovery scenarios, and the same five
signal scenarios across another **520 fresh Node restarts** passed. The installed
consumer and delivery worktree were removed after verification. No broader
repository CI success is claimed; root **51879793250** was still running at
01:54 UTC. Next work includes those reported CI defects and further command/job
recovery coverage. The standalone package remains disconnected from consumers.


### Child exit and deferred signals (2026-12-26)

Host-command follow-up reproduced **12 failures**: a caught signal deferred by a
running command could execute after fatal child termination. It affected
background jobs, pipeline stages, subshells, command substitutions and process
substitutions. Three native Bash recordings terminated on TERM without running
the queued USR1 handler. Five additional regressions showed the same reentry when
a queued signal was restored at an already-completed child boundary. Signal
selection now suppresses caught handlers while the child scope closes, retaining
default termination at cleanup boundaries and preserving the parent's saved
signals. Snapshot format stays **150**; the guard also covers already-saved
cleanup frames. Caught/ignored signals still let live host commands finish.

The exact-pin isolated build, lint, types and **4,753 tests** passed. **31 new
recovery tests** cover cancellation, deferred handlers, ignored signals and late
cleanup delivery. Fresh-process proof covered five child-scope types with
**131 restarts** (20 subshell, 21 substitution, 32 pipeline, 28 background,
30 process substitution).

Local **8aab7e1f54** reached remote main as
**56555d16653e9043a5e18f16c73a783b1da5ed35**; ancestry and package-tree equality
were verified and the delivery worktree removed. Publisher **51881366577 passed**
and released **0.0.211**. Its downloaded 65-member tarball matches that revision
and SHA-512
`YpDJV07exX0iWABclF+2ClOZqr7wse2sj1MrB4TEbDXOMtgx6fcuZpyUn/vBwEAsqIPQEjxbmXwpYliDAxWmpQ==`.
**123 installed tests**, seven background-recovery scenarios, and another **131
fresh-process restarts** passed. The installed consumer was removed. Root
**51881366579** is still pending/running; Pages **51881366567 was cancelled**.

Root **51879793250 failed** in toolcraft-design-rust Markdown parity; its workflow
checks passed, so the actionlint download failure did not recur there. Root
**51880434641** remained active at the last poll; Pages **51880434540 was
cancelled**. The HTML subset reproduced **six failures** against current source
in `out/durable-root-html-check`. A candidate URL-control correction passes the
selected build closure, lint, **13 native HTML tests**, and **29 reference HTML
tests**. It pins only that package's development reference to verified published
`toolcraft-design@0.0.42` (source `fdb43f931e2971eac8e639dc6ea3b24019c4b968`);
the root reference pin remains unchanged. Its broader maintained unit route is
running; the correction is not yet committed or delivered. Lazy blockquote and
setext parity remain follow-up work. The 96-hour durable-core goal stays active.


**HTML correction delivered:** worktree commit **939632738c** reached remote
main as **a17a93900d5bba8286963fb7849ccb4f32807646**; ancestry verified and checkout
removed. The selected build closure, Rust/binding lint, type checks, **13 native
HTML tests** and **29 HTML reference tests** passed. The updated native reference
also exposed three test-loader import failures: inline helpers exported through a
data URL could not resolve `entities`. Their existing AST-based import rewriting
now resolves dependencies relative to the published reference; all **13 inline
helper/scanner tests** passed. The root development reference pin was unchanged.
No package publication is claimed for this repository correction.

The broader maintained unit route passed **19 Rust tests** but stopped with
**405/410 native cases passing** before the import fix. Three failures were those
now-corrected loader failures; two were Markdown block-body comparisons that
remain open. The root SDK suite also reports lazy blockquote continuation and
setext heading parity gaps. Reproduce these in a fresh remote-main checkout,
then fix each concrete behavior with the existing reference cases. Do not
present the HTML-focused gates as a green full toolcraft-design-rust suite.


### Repository Markdown parity and durable option flags (2026-12-26)

Reproduced the remaining native Markdown block failures on fresh remote main.
Setext recognition now happens while consuming a paragraph, retaining multiline
inline content, hard breaks and byte ranges, while respecting code indentation.
The regression matrix covers LF/CRLF/CR, Unicode, nested blocks and fractional
source offsets. Local worktree commit **67a2820c87** was delivered as
**fbd27890b95ce899a8ce0fe4f2fb3316eeeb25ba**. The selected native comparisons,
**25 SDK tests**, types and package lint passed before delivery.

A second failing matrix reproduced unmarked blockquote continuation. The Rust
parser now tracks unmarked line positions: only an open paragraph may consume
them, nested quotes decide their own continuation, and other blocks stop before
an unmarked line. An explicitly marked underline may complete a heading after
lazy paragraph text. Commit **f88e88531e38b089e0bd29ce5ae443aa24a179f9** is verified
on remote main. All eight native block groups, including **500 seeded block
combinations**, passed. The full maintained owning-package route passed **422
native tests**, **2,066 SDK tests**, Rust tests and types; package lint passed.
Before/after terminal screenshots confirmed heading styling and both quote levels.
Both delivery checkouts and temporary screenshots were removed. These are private
repository corrections; no package publication is claimed for them.

The earlier child-exit root run **51881366579 failed** in the HTML and Markdown
comparisons addressed by these corrections and the previous HTML fix. Receipt
root **51882687385 also failed** in the same package shard. Root **51883953511**
is still running; its completed jobs are green. Pages **51883475531** and
**51883953470 passed**.

The durable core now supports `$-`, `${-}`, `${#-}`, and flag-parameter operators,
using the current saved shell options in Bash order (`aefmuBCP`). No duplicate
flags state was added. Coverage includes default and null semantics, named
options, indirect references, splitting, arithmetic, conditionals, function-local
option scopes, substitutions, pipeline stages and background jobs. Selected
transform operands survive a signal changing the options before restoration.

TDD first reproduced **18 failures**. Native comparisons then exposed direct
`${-^}`, `${-^^}`, `${-,}`, and `${-,,}` as bad substitutions, while `${-@L}` and
indirect case modification remain valid. Four additional failing tests established
that the invalid forms must skip their operand effects and unwind through EXIT.
Bad-substitution frames now support ordinary source ownership as well as expanded
reference ownership. Snapshot format is **151**; forged source, reference and old
format receipts reject. The previous unsupported `${#-}` assertion was replaced
by the new supported behavior coverage.

All **24 option-flag tests**, the full **4,777-test** package suite, exact-pin build,
lint and both type checks passed. All eight success fixtures match native Bash
recordings (with Bash's unsupported-in-this-core hash option disabled and no
`-c` invocation flag). Ten fresh-Node scenarios passed across **335 restarts**:
9 basic, 25 empty/default, 49 operators, 35 indirect, 29 splitting/arithmetic,
41 function/subshell, 34 substitution, 68 pipeline/background, 23 signal and
22 bad-substitution cleanup. Saved command and pipe ceilings survived restoration
with larger requested ceilings.

Worktree commit **f53a603920** was delivered as
**11c1f0b3d6d8f087185fab054bcce40678757ade**. Local main commit **9f7cbdf510**
contains the same package tree; equality and remote-main ancestry were verified.
The delivery checkout was removed and unrelated staged files preserved. Publisher
**51884906762**, root **51884906882**, and Pages **51884906609** remain pending or
running. Publication and downloaded-artifact qualification are not yet claimed.
The standalone package remains disconnected from consumers. Continue implementation
and testing; the 96-hour goal remains active until at least **2026-12-28 04:51:24 UTC**.


**0.0.212 publication and downloaded-artifact qualification passed.** Publisher
**51884906762 succeeded**, publishing source
**11c1f0b3d6d8f087185fab054bcce40678757ade** with SHA-512
`hOxFhB9P6K1S3cMazR2M1UJjeIV+Cof7z5qqN7VCiMkt2xnlM+CZor72PJGMqiDfPlCDOaFSgjhCEvOQeOtdkQ==`.
The downloaded 65-member archive contains runtime output, manifest, README and
license only. **121 installed tests**, seven background-recovery scenarios and
the same ten flag scenarios across another **335 Node restarts** passed. The
installed consumer was removed. No consumer pin was changed.

Root **51883953511** now confirms toolcraft-design-rust's full suite passes. Its
package shard subsequently failed in **toolcraft-schema-rust**, with four
reference test files failing: JSON Schema suite anchors, meta-schema identifiers,
meta-schema anchors/nested schema keywords, and remote/arbitrary-key pointers.
A fresh checkout at `out/durable-schema-check` is reproducing these before edits.
The Rust built-in meta-schema currently omits the reference's ID/anchor constraints
and schema-child traversal; its resolver only finds precompiled pointer targets.
These are follow-up hypotheses, not completed fixes. The durable package root
**51884906882** remains pending/running. The 96-hour goal remains active.

**Meta-schema correction delivered:** current remote source reproduced **66
failures** across the three targeted reference files. The Rust built-in 2020-12
meta-schema now enforces string IDs with empty-only URI fragments, valid anchor
names, and recursive validation through schema-bearing keyword values, including
legacy `dependencies` arrays. Draft-07 keeps its previous rules; instance data and
unknown-keyword payloads are not treated as nested schemas.

Commit **12f58685dff4638796e6b3dbbbe7efd7ee77bfac** is verified on remote main.
Its selected build, package lint, **2,291 focused SDK cases**, **69 native tests**,
Rust tests, TypeScript declarations and six original type-reference fixtures
passed. The broader package route now has **2,730 SDK tests passing and 19
failing**, all in `remote-pointer.test.ts`. No complete package-suite success is
claimed. The checkout was removed after delivery. This is a private repository
correction; no separate publication was requested.

Next concrete work: implement reference-driven compilation of schema targets
under arbitrary keys in `packages/toolcraft-schema-rust/src/compile.rs`. Preserve
the nearest indexed schema's base URI and resource scope, ignore IDs in unknown
containers, decode percent escapes before JSON Pointer escapes, accept canonical
array indices only, resolve newly reached references before compilation finishes,
and charge those nodes against the existing evaluation budget. Retain original
source only during compilation without multiplying entire subtrees per node;
keep the runtime graph shallow. The existing 19 failing cases cover these
requirements. Consult the TypeScript resolver in
`packages/toolcraft-schema/src/json-schema/compiler.ts` and reproduce on fresh
remote main before editing. Root **51883953511 failed** in that schema package;
its Markdown package passed. The 96-hour durable-core goal remains active.

### Reference pointers and pipeline recovery follow-up (2026-12-26)

Reproduced all **19 pointer failures** on fresh remote main. Reference resolution
now traverses arbitrary object keys and canonical array indices, decodes URI
fragments before pointer escapes, and compiles only reached schema targets. It
inherits URI/dialect/vocabulary scope from indexed schemas and resolves newly
reached references in previously visited documents before returning a validator.
Evaluation and nesting limits still apply. Original documents are shared once
across dialects for public property annotations; execution nodes remain shallow.
The native projection contract required retaining those originals beyond compile,
so the earlier compile-only retention proposal was adjusted. A regression first
reproduced **21 retained payload copies** and now requires one execution payload
plus one original document, independent of nesting depth.

Worktree commit **32e5f40a44** reached remote main as
**0f9bc019dbd3d4c5996ba917b6e3da840cf3a5db**. Ancestry and package-tree equality
were verified; the delivery checkout and earlier receipt checkout were removed.
Selected build, Rust/binding lint, Rust tests, **73 native tests**, **2,749 SDK
reference cases**, TypeScript declarations and six type-reference fixtures passed.
This private repository correction has no separate publication. Root
**51886800499 remains pending**; Pages **51886800430 was cancelled**. Earlier
root **51884906882 failed** in the schema cases addressed by this and the already
delivered meta-schema correction. No green repository CI result is claimed.

A fresh durable-core check passed **86 tests** covering streaming pipelines,
background descendants, live invocation transfer, external recovery, signal
cancellation, retained descriptors, pipe backpressure, and `yes | head -1`.
The package remains standalone at verified release **0.0.212**; this follow-up
changed no consumer pins. Continue monitoring CI and implementing/testing the
core through at least **2026-12-28 04:51:24 UTC**. The goal is still active.


### Current-shell pipeline stages (2026-12-26)

Root CI **51887093366 passed** for the pointer-resolution receipt. Lastpipe
implementation commit **1352e60f05** reached remote main as
**b5e6713f346178e5e2f36ca8086960ffb80d7ae9**, with ancestry and package-tree
equality verified. Delivery checkout removed. The package remains standalone;
no consumer was changed.

Snapshot format **152** retains current-shell final-stage AST frames, stdin
restoration and producer ownership after function return or ordinary exit.
Preceding stages still stream concurrently. Native recordings distinguish return
(which lets the caller proceed) from break/continue (which wait). Endpoint,
redirection, signal and nested-scope cleanup survive every-checkpoint restoration.
The exact dependency lock now matches its already-declared published pins.

**4,832 package tests**, lint, both type checks and build passed. Eight scenarios
passed **578 fresh Node restarts**, including two-byte partial pipes and retained
budgets. Publisher **51889599611 passed**, releasing **0.0.213** from the remote
commit above. Downloaded SHA-512:
`ixJ0dsuw2b02NgzRS7WchJHwn3AQY48HpWljLx4SM9NsJ/7tjaNUQ2cQGR8TnyiJ8yVxTDEemqaF210Da4N52A==`.
The 65-member archive contains runtime output, manifest, README and license.
Fresh-cache installation passed **115 installed tests** and the same eight
scenarios across another **578 Node restarts**. The consumer checkout was removed.
Root **51889599820 passed**.

Follow-up native comparisons exposed producer job visibility: `jobs` can list
lastpipe producers during the final stage and after return; explicit `wait %1`
waits for them, while plain wait and wait-next skip them. Four tests reproduced
missing receipts before the current uncommitted correction. Expanded checks also
cover all-stage statuses, signals after the first stage exits, and a signal
handler consuming job capacity between stage-admission events. That capacity
case reproduced an invalid snapshot before adding the runtime quota check.
Format **153**, fresh-process recovery and full verification are now delivered below.
The 96-hour goal remains active through **2026-12-28 04:51:24 UTC**.


### Producer job receipts and extended-pattern follow-up (2026-12-26)

Job-receipt commit **4858ffecbc** reached remote main as
**6ad9131505de4b0cf2206946410c6a63c77b7106**, with ancestry and package-tree
equality verified. Delivery checkout removed. Lastpipe producers appear in jobs
without becoming the current background job; explicit waits observe their saved
statuses and pipefail rule. Whole-job signals reach remaining stages after the
first exits. Nine focused tests cover listings, waits, status aggregation, forged
receipts, signal cleanup, quota races and command-substitution ownership.

**4,841 package tests**, lint, both type checks and build passed. Nine scenarios
passed **707 fresh Node restarts**. Publisher **51890732405 passed**, releasing
**0.0.214** from the remote commit above. Downloaded SHA-512:
`R9Zi0st/QzpzsQynjI/WpHvzvow4nrun+NWtKKXc4fJj62uvD6Hn5Me0sEsD8qe1f7so22HPxUkqZl+oVsQ2jA==`.
The 65-member archive contains runtime output, manifest, README and license.
Fresh-cache installation passed **124 installed tests** and nine scenarios across
another **707 Node restarts**, retaining limits and exact host-effect counts.
The consumer directory was removed. Root **51890732744** is still running with
no failed job observed; publication success does not establish root CI success.
No consumer pin was changed. The 96-hour goal remains active.

Next validated gap: general extended glob patterns. Added uncommitted
`src/extglob-recovery.test.ts`, with **32 failing tests** from 16 compact Bash
recordings, each uninterrupted and restored after every event. Cases cover
prefix/suffix removal, replacement, empty matches, nested alternatives, case
selection/conversion, quoted operators, option scope, pathname expansion and
hidden files. No implementation changes yet. Reference recordings are temporarily
in `out/durable-extglob-reference.json` and `out/durable-extglob-path-reference.json`;
fixtures are already embedded in the test file. Purge the recordings after use.

Implementation should extend the existing matcher and AST parser, retain extglob
in shell environments and per-source parsing metadata (including streamed source),
and retain it in glob frames. The next snapshot version is **154**. Preserve
Bash's parse-time grammar selection separately from runtime matching: `shopt -s
extglob` affects following input units, while an already-parsed function's patterns
use the option current at execution. Conditional comparisons retain their implicit
extended matching. Reuse the matcher endpoint sets for leftmost-longest replacement
without replay or unbounded backtracking; keep all work charged to pattern limits.

Pathname period rules need branch-aware matching: `@(.hidden|*)` includes `.hidden`
and ordinary files but excludes `.other`; `?(a).hidden` and `*(a).hidden` can match
`.hidden`; `!(a).hidden`, `*@(a|.hidden)` and `[.]hidden` cannot. Quoted fragments are
already escaped character-by-character in `parse.ts` expansion. Do not add a loose
"pattern contains dot" shortcut. Add tests for those period rules, malformed and
oversized nesting, signal option changes after glob selection, sourced/evaluated
input and fresh-process restore before delivery.

### Extended patterns delivered; ignore-filter recovery (2026-12-26)

Local commit **2171e21095** reached remote main as
**df61aa949af7a8a441ad29b839835ad4d7177ee8**. Ancestry and package-tree equality
were verified, and the delivery checkout was removed. Snapshot format **154**
retains extended-pattern parsing and matching selections, including streamed
source, case/removal/replacement patterns and pathname period rules.

**4,881 package tests**, lint, both type checks and build passed. Nine scenarios
passed **341 fresh Node restarts**. Publisher **51892605377 succeeded**, releasing
**0.0.215** from that remote revision. The downloaded 65-member archive contains
runtime output, manifest, README and license; verified SHA-512:
`9IOF6es1Dzw6lvmc2+GWFDK3Xm7qzlcApVb9QkCFCOH3X0YIrYYRW98OphTxSdwjYS097xm325zoDRAGepPpww==`.
Fresh-cache installation passed **147 installed tests**, seven background-recovery
scenarios and the same nine extended-pattern scenarios across another **341 Node
restarts**. Root CI **51892605401 passed**. No consumer pin changed.

The next validated gap was `GLOBIGNORE`: all 30 initial native-recorded cases
failed before implementation. The current correction retains the selected ignore
patterns separately from variable values, covering Bash's special-variable
refresh rules, dotglob changes, scoped restoration, raw bytes and signals during
pathname walks. Additional recordings reproduced local nameref restoration,
wait-publication caching and repeated trailing separators. These are covered by
**86 focused tests**, now passing; final full-suite, fresh-process and publication
verification follows before claiming delivery. Snapshot format **155** is pending.
The 96-hour goal remains active through at least **2026-12-28 04:51:24 UTC**.

### Ignore filters and replacement interpretation verified (2026-12-26)

Ignore-filter commit **1a05394102** reached remote main as
**5729fdca7ad705e44466e9881edd3baa2dd8b7b6**. Its package tree and remote ancestry
were verified, and the delivery checkout was removed. Format **155** retains
cached `GLOBIGNORE` patterns, including variable-refresh behavior, dotglob changes,
function restoration, child isolation and per-expansion selection. Native
comparisons also corrected trailing separator collapse before filtering without
changing a globstar's retained directory prefix.

**4,967 package tests**, lint, both type checks and build passed. Twelve scenarios
passed **477 fresh Node restarts**. Publisher **51894291911 succeeded**, releasing
**0.0.216**. The downloaded 65-member archive passed SHA-512 verification:
`U1PLITwwWyO5kMk1/EnFcWMh3BKa8u3mUWgxGrq6nZU9GLAJX8fdxoQZaOuhF9ABLRKaJQ2tgmxQ+z+dLhv6Jg==`.
Fresh-cache installation passed **227 installed tests**, seven background-recovery
scenarios and the twelve ignore-filter scenarios across another **477 Node
restarts**. Root **51894291980 passed**. The installed consumer was removed.

Replacement-option commit **77ce23ac45** reached remote main as
**c73f9bf802b766a75cfd7c99b6d912b2e5945b74**, with package-tree equality and remote
ancestry verified. Its delivery checkout was removed. Format **156** saves
`patsub_replacement` in every shell environment and uses the existing expansion
mode to retain literal versus matched-text-reference interpretation. Signal
changes cannot reinterpret a prepared replacement; quotes, expanded backslashes,
raw bytes, arrays and child scopes retain Bash's behavior.

**4,987 package tests**, lint, both type checks and build passed. Seven scenarios
passed **217 fresh Node restarts**. Publisher **51894844549 succeeded**, releasing
**0.0.217**. The downloaded 65-member archive passed SHA-512 verification:
`ZieM3E16TxVjsFhzfUj9uFGIMQPGkKq67kNUHcCVNH5sIKME8qTo2porC5BG59DNMNyKh91sHu2qvU/T8RFjhA==`.
Fresh-cache installation passed **152 installed tests**, seven background-recovery
scenarios and the seven replacement scenarios across another **217 Node
restarts**. Root **51894844545** and Pages **51894844428 passed**. No consumer pin
changed. The package remains standalone, and the 96-hour goal remains active.

### Extended-pattern endpoints verified (2026-12-26)

Local commit **3202d93e0a** reached remote main as
**58268f5603797e738aca45ec52513c31036bc0ea**. Package-tree equality and remote
ancestry were verified; the delivery checkout was removed. The matcher uses an
explicit stack of memoized range queries, preserving Bash's ordinary-star scans
before extended groups and its byte/multibyte replacement admission. Snapshot
format remains **156**; no saved state changed.

The original ten regressions failed before implementation. **5,003 package tests**
passed, followed by **18 focused tests** after adding two raw-byte recovery cases.
Lint, both type checks and build passed. Native comparisons passed all **6,272**
direct/replacement cases, plus **5,376** subsequent prefix/suffix-removal cases.
Six scenarios passed **179 fresh Node restarts** with retained budgets and signals.
Publisher **51896633731 succeeded**, releasing **0.0.218**. The downloaded
65-member archive passed SHA-512 verification:
`aTnm27aOSsP73OOXWIW7D93pMIVegcfEmLCjEe3Vzx6zBcWYxJzdksOhR3vkF95laoxV+xtqTko4rU4Z8nCrdA==`.
Fresh-cache installation passed **164 installed tests**, seven background-recovery
scenarios and another **179 Node restarts**. Root **51896633822** and Pages
**51896633768 passed**. No consumer pin changed.

### Collating symbols verified (2026-12-26)

Local commit **339ef5cfbf** reached remote main as
**a62efc17f038379bb408641f2fd9a5b0742ff5c0**. Package-tree equality and remote
ancestry were verified; the delivery checkout was removed. Collating symbols,
portable names and range endpoints preserve byte/Unicode modes, malformed input,
case folding and selected pathname/parameter operands. Format remains **156**.

The initial ten tests from five recordings failed before implementation.
**30,964 text comparisons** and **7,140 raw-byte comparisons** passed, including
invalid endpoints whose adjacent characters fold into matching ranges.
**5,021 package tests**, lint, both type checks and build passed. Six scenarios
passed **148 fresh Node restarts**. Publisher **51897931587 succeeded**, releasing
**0.0.219**. The downloaded 65-member archive passed SHA-512 verification:
`V/xAXmZ7cLWKQzs+7WKIzUT/IUVFd7uWvg/i55xIHvTwy2oUnQhB7T5uStcZkHDcdL/WYcWUr6DYIbdY16M8tw==`.
Fresh-cache installation passed **160 installed tests**, seven background-recovery
scenarios and another **148 Node restarts**. Root **51897931580** and Pages
**51897931544 passed**. No consumer pin changed.

### Equivalence and character-class recovery verified (2026-12-26)

Local commit **2df05c23c2** reached remote main as
**e2337c71eb6f5e748dd0b56c4c37fbebb414d3ae**. Tree equality and remote ancestry
were verified, and its delivery checkout was removed. Equivalence brackets retain
the input-dependent continuation in an explicit matcher stack. Replacement
searches retain lexical width independently of that continuation. Format remains
**156**. The original ten regressions failed before implementation.

**10,120 native match/replacement comparisons** and **5,031 package tests** passed;
four later regressions passed in the **17-test focused check**. Lint, both type
checks and build passed. Seven scenarios passed **188 fresh Node restarts**.
Publisher **51899093600 succeeded**, releasing **0.0.220**. The downloaded
65-member archive passed SHA-512 verification:
`ATfsBZAQgSuFUmK8XPlFMZX8vW4NWyfirAH8qRpE2IX/Eadptv4FCY/S8zJ+pH9jUpn9BSPGQrTUgBK60a5pEg==`.
Fresh-cache installation passed **67 installed tests**, seven background-recovery
scenarios and another **188 Node restarts**. Root **51899093651 passed**; Pages
**51899093609 was cancelled**, not counted as a pass.

Local commit **1571f786a9** reached remote main as
**9331381b8418eba147e312733fbff9c33f2f8381**, with tree equality and ancestry
verified and its checkout removed. Unknown character classes contribute an empty
set; escaped names are dequoted, and malformed names preserve Bash's scanning.
The input-dependent scanner also retains successful-entry skipping across quoted
closing markers. Format remains **156**. Eight initial regressions and two later
quoted-tail regressions failed before their corresponding corrections.

**10,000 native direct comparisons**, **40,000 replacement comparisons**, and
**5,048 package tests** passed. Lint, both type checks and build passed. Six
scenarios passed **152 fresh Node restarts**. Publisher **51899860979 succeeded**,
releasing **0.0.221**. The downloaded 65-member archive passed SHA-512 verification:
`iMr6JThlI7VWvTTygp2kEyXfDTfO+CgFNchmHtblzD/QtjvzCWN3H/rp9OtdG6DnqOLJC7F0T4ZeZUh8HjfV4g==`.
Fresh-cache installation passed **146 installed tests**, seven background-recovery
scenarios and another **152 Node restarts**. Root **51899861097** and Pages
**51899860987 passed**. No consumer pin changed.

### Coprocess implementation verified (2026-12-26)

The parser-only work is now a complete cooperative coprocess implementation.
Local commit **6bb4dcda7d** reached remote main as
**417c22dd0f825f0e43bc35d69809730da02321ec**, with scoped tree equality and remote
ancestry verified. The delivery checkout was removed. Publisher **51903663745** passed and released
**0.0.222**. Root CI **51903663664** and Pages **51903663693** passed. The downloaded
65-member archive matched its source revision and SHA-512 integrity:
`12p+am0s9Vnaw0gFQBOHy6gKVU5HpTmO9NZxfYoM+scSp0Xjm0YZstfaHf3Ilku9GzrG1Lk5jebQusBbHnGQ3A==`.
Fresh-cache installation passed **150 installed tests**, seven additional
background-recovery scenarios, and all seven coprocess scenarios across **601
fresh-process restarts** with **209 continuation entries**. Its consumer was removed.

The earlier bracket-verification documentation commit **74d5103564** reached
remote main as **a0ec445dba**. Root **51901141225** and Pages **51901141058** passed.

The initial two-byte handshake tests failed before implementation. They now pass
both uninterrupted and restored after every event, with exactly five printf
invocations and no surviving tasks, pipes or retained endpoints. The standalone
package has **52 coprocess tests** and **5,101 passing package tests** at this
revision. Lint, production/test type checks and build passed. Seven fresh-process
scenarios passed **601 Node restarts**, including **209 host invocation recovery
entries**, without duplicate emitted effects. The snapshot format is **157**.

Implementation and verified behavior:

- AST frames retain name expansion, allocation, empty-array creation, each
  descriptor element, PID assignment and cleanup phases. The child runs through
  the existing background scheduler over two bounded streaming pipes.
- Boundaries precede allocation, descriptor-array changes, PID publication and
  cleanup. Trapped signals wait for publication/cleanup to finish; termination
  can unwind startup. The nested PID-binding substitution uses the correct saved
  environment when validating its ancestor frame.
- Descriptors normally use 63/60, use available high slots when occupied, and
  retain newly allocated slots above 63 when all lower slots are occupied.
  Explicit duplicates survive automatic cleanup. Original slot numbers close
  even after rebinding. Subshells/external commands close original slots;
  command substitutions preserve them for shell builtins.
- A second coprocess warns and takes over automatic cleanup. The previous slots
  become ordinary inherited descriptors and its variables remain. Replacement
  inside command substitution changes only that substitution's ownership.
- Names expand; invalid identifiers reject before spawning. A simple command
  following `coproc worker` still invokes command `worker` under default COPROC.
  A function cannot use bare `coproc` as its unbraced body, matching Bash.
- Recorded cases cover named/default commands, nested pipelines, EOF, SIGPIPE,
  termination, EXIT traps, readonly names/PIDs, nameref names and PIDs, local
  restoration, rebound slots, declaration/keyword lookup, replacement and
  nested ownership. Malformed startup records and endpoint counts reject.
- PID nameref command substitutions retain the original virtual child identity.
  Native Bash was observed to corrupt its published PID in this case, making
  `wait "$!"` reject it as not a child. The durable core deliberately retains
  stable, waitable task ownership; its regression verifies successful wait and
  cleanup instead of reproducing that native bookkeeping bug.

Fresh-process checks covered request/reply, a pipeline inside the child,
duplicated output after completion, replacement inside substitution, wait after
TERM, a PID-reference substitution and trapped replacement during publication.
Every process starts with fresh commands/filesystem and restores JSON state;
started command continuations are reconciled explicitly. Restoring with larger
limits does not raise the original budgets.

Temporary validation helpers are `out/durable-coprocess-fresh.mjs` and
`out/durable-current-artifact.py`. The downloaded artifact passed the installed coprocess/nameref/process-substitution
cases and all seven fresh-process scenarios above.
No Safe Bash consumer pins changed.

### Self-referencing local reads verified

Further comparison exposed a pre-existing scope bug that can hide a published
coprocess array: a self-referencing local nameref read the nearest outer local
instead of the global binding. Six recorded regressions in
`src/nameref-global-read.test.ts` failed first. The correction chooses
the original global binding, including pending explicit global writes, and uses
global nameref attributes for explicit global array declarations. Existing
visible-array append behavior remains unchanged. **284 focused tests**, **5,107 package tests**, lint, both type checks and build
passed. Six scenarios passed **289 fresh-process restarts**. Local commit
**906343e5b5** reached remote main as **db6ced7687c7545a16793f47eccdcd84c5f67c82**,
with scoped tree equality and ancestry verified; the delivery checkout was
removed. Publisher **51904506421**, root **51904506416**, and Pages
**51904506334** passed. Release **0.0.223** was downloaded, its 65-member archive
and source revision verified, and its SHA-512 integrity matched:
`aTMCia3g3h2vOcq8Y8I3x0gAiGnwUlS31d3w/xft0XX6OzyP0bXkOHiK2UAIl68mz6P1TdSsIRFIiS7lDV8HSw==`.
Fresh-cache installation passed **91 installed tests** and seven additional
background-recovery scenarios, plus six scenarios across **289 fresh-process
restarts** against the downloaded artifact. Its temporary consumer was removed.
Snapshot format remains **157**.

### Follow-up in progress: self-referencing local writes

The corresponding native comparison reproduced ten failures across scalar
assignment/append, `read`, `for`, arithmetic, indexed assignment, array
replacement, `read -a`, and `mapfile`. Unset already matched.
`nameref-global-write.test.ts` now has **25 recorded cases**, including missing
globals, pending explicit global writes, readonly/integer attributes, subshell
and substitution isolation, automatic exports, and ordinary for-loop namerefs
which retarget the reference rather than assigning through it. Each restores
after every event and verifies output, status, diagnostic content and retired
host invocations. Writes select the original global binding and preserve pending
global metadata instead of overwriting an outer function's saved local.

The broader suite exposed bulk-array side effects introduced during this fix;
`read -a` and `mapfile` must retain the existing `OPTIND` scan and cached
`GLOBIGNORE` patterns. Those regressions now pass. **5,132 package tests**, lint,
both type checks and build passed. Seven scenarios passed **345 fresh-process
restarts**, including isolated writes and pending global destinations.
Snapshot format remains **157**.

A further **288 native comparisons** reproduced separate remaining gaps in
self-referencing subscript arithmetic, scalar assignments through `declare -g`
onto existing arrays, and the missing host variable-assignment capability for
external `printf -v`. The concrete sources and native results are temporarily
in `out/durable-global-write-audit.json`; take these as the next validated tasks.
Do not count these remaining cases as implemented.

### Global nameref write delivery and indexed declarations

Write fix **aba11d58cd** reached remote main as
**d234e60658766c963dfc66fd274b2def26cbd2c8**. Scoped tree equality and remote
ancestry were verified, and its delivery checkout was removed. Root **51905676474**, publisher **51905676423**, and Pages **51905676431**
passed. Release **0.0.224** passed archive/source verification, **235 installed
tests**, seven background-recovery scenarios and **345 fresh-process restarts**.
Its 65-member archive matched SHA-512:
`wN0aCGYs0AwoQPcFq18q/KEl0rVIlGQTpWKUPWnc4IT8ncKnFxMJ45ISg3UdCx2ykdFp0ITeD/t/0hueKdjjwQ==`.
Its temporary consumer was removed.

Four new recorded failures showed that scalar `declare -g` operands overwrote
self-referencing local namerefs when the global destination was indexed.
The fix uses the global destination for self-references and retains Bash's
existing visible-local behavior for ordinary shadowing. Eight recorded tests
cover assignment, append, integer conversion and readonly attributes with
restore after every event. **5,140 package tests**, lint, both type checks and
build passed. Four scenarios passed **222 fresh-process restarts**. Snapshot
format remains **157**.

The follow-up comparison now passes **258 of 288** native cases. Remaining
failures are subscript arithmetic and host `printf -v`. Separate native records
also show visible non-self namerefs require further `declare -g` handling;
`out/durable-global-array-declaration-reference.json` retains those sources.
Twelve arithmetic regressions are now recorded in the uncommitted
`src/nameref-global-arithmetic.test.ts` and were run before the next fix.

### Indexed declaration delivery and arithmetic destinations

Declaration commit **3a5d13d77b** reached remote main as
**fc4a858dfd24e3f37b8f9b2241c50e1a12b4e786**, with package tree equality and
ancestry verified; its delivery checkout was removed. Publisher **51906016159**
released **0.0.225**, and Pages **51906016178 passed**. Root **51906016233 passed**. The 65-member downloaded archive matched its source
and SHA-512:
`ARisAkP55x9/o6rcUIeOuLrlcaw5sHGgVauHE/+dA/wJnzQby9p0hWr7OVSB6Lv6nBAgfEOZD+ookBGCZ0BWNA==`.
It passed **44 installed tests**, seven background-recovery scenarios and
**222 fresh-process restarts**. Its temporary consumer was removed.

All twelve initial subscript arithmetic regressions failed before correction.
Arithmetic subscript frames now retain the selected saved global destination;
reads, writes, negative-index sizing and readonly checks use that destination.
Compound arithmetic retains a selected self-reference subscript instead of
running `i++` or a command substitution a second time. An additional missing
negative-index regression caught an invalid write creating an unset global;
failed subscripts now leave the missing destination absent.

The **18 new tests** cover missing/scalar/indexed/associative destinations,
integer and readonly globals, pending global updates, negative and dynamic
subscripts, nounset, isolated substitution, recursive element expressions,
assignment order, invalid saved destinations and previous-version rejection.
**5,158 package tests**, lint, both type checks and build passed. Seven scenarios
passed **382 fresh-process restarts**, including exactly one command invocation
for a side-effecting subscript. Snapshot format is now **158**, documented in
the package README. The native write audit now passes **273 of 288** cases;
the fifteen remaining cases require shell `printf -v` support. The separate
visible non-self nameref declaration cases remain pending as recorded above.

### Arithmetic delivery verified (2026-12-26)

Local **4686483df7** reached remote main as
**9b0403003a2bfb23b84614cd9fd7311401b7f0f3**, with scoped tree equality and
remote ancestry verified; the delivery checkout was removed. Publisher
**51906662728 succeeded**, releasing **0.0.226**. The downloaded 65-member archive
matched its source and SHA-512:
`RUQma92U8bTGh9QSSEMwGbW/l/w4zTPteG/hWAsryiMGA9Rd/7nG+J3MwHKkTjB4FT06d2x4ttzXixI2sq/gJA==`.
An empty consumer with its own fresh npm cache passed **74 installed tests**,
seven background-recovery scenarios, and seven arithmetic scenarios across
**382 fresh-process restarts**. The temporary consumer was removed. Root
**51906662818 passed**; Pages **51906662692 was cancelled**, not passed.
No consumer pins changed.

Next validated work:
- The non-self visible nameref cases in
  `out/durable-global-array-declaration-reference.json` still need declaration
  continuation handling. Preserve the independently selected global attribute
  destination and visible array-write destination across subscript effects.
- `printf -v` and `%n` require shell-owned assignment continuations. The hosted
  printf package deliberately rejects `-v` and accepts a callback for `%n`;
  it does not expose a resumable formatting continuation. Twelve native cases
  are recorded in `out/durable-printf-assignment-reference.json` for the next
  TDD slice. Keep function/registry command ownership and command modifiers
  intact; do not silently replace a user-provided printf implementation.

### Visible array declaration destinations (2026-12-26)

The arithmetic receipt documentation commit **e4b6a6c7a1** reached remote main
as **8330164464ee93786eae0a632143dca0e870c18d**, with scoped equality and ancestry
verified; the delivery checkout was removed. Its root run **51907316271 was
cancelled before any jobs started**. Pages **51907316150 passed**. The actual
arithmetic implementation's root run **51906662818 passed**.

Thirty-eight native declaration cases failed before correction. A global indexed
declaration can assign through a visible nameref while its integer, readonly
and export attributes still belong to the global destination. Element namerefs
on this path reject without evaluating their subscripts, and preserve Bash's
observed status and diagnostic behavior. Selection now emits a pre-assignment
boundary and retains the target name, saved global binding when applicable, and
append base. Integer conversion uses the selected value destination's attributes;
associative-to-indexed conversion and chained/circular references retain their
observed semantics. Multiple operands discard the previous destination.

**56 new tests** cover these recorded cases, chained global aliases, malformed
snapshots, old formats, and signal retargeting after the destination is selected.
**5,214 package tests**, lint, both type checks and build passed. Seven scenarios
passed **298 fresh-process restarts**. Format is **159**, documented in README.
The printf assignment/count work remains pending; preserve registered custom
commands and the established hosted-builtin ownership model.

Continue implementing/testing through at least **2026-12-28 04:51:24 UTC**.
The 96-hour goal remains active; do not mark it complete.

### Visible declaration receipt and durable printf (2026-12-26)

Visible declaration commit **1fabfe4c33** reached remote main as
**bcd67d6855220e03432237c4f97bcac885840732**. Publisher **51908421582 passed**
and published **0.0.228** (not the initially assumed 0.0.227). The downloaded
65-member archive matched the source revision and SHA-512:
`iFV2KBlO6NL9+0hzZakmNJkmcK96Pycaqk2mNm2hQFNYwfsqAZrVh3KEZUZ48evx6sM0MPBHsiBeeiTy8XHHRA==`.
It passed **87 installed tests**, seven background-recovery scenarios and
**298 fresh-process restarts**. Pages **51908421573 passed**; root
**51908421661 passed**. The temporary consumer was removed.

Printf factory ownership and immutable configured limits were delivered as
local **720c1f1dca**, remote **ba389edafb89df95b541a31415ad8b46f607ea1d**;
publisher **51909105392 passed**, releasing **0.0.48**. Serializable formatting
steps followed as local **8c8034d4e0**, remote
**dc368e762e89a17ca32f3582227db128bcab3a23**. Publisher **51909503400 passed**,
releasing **0.0.49**. Both delivery checkouts and the isolated validation checkout
were removed after verification. The formatter's **101 TypeScript tests**, Rust
tests, three installed-runtime script tests, lint, typechecks and build passed.
Its downloaded 28-member archive matched its source and SHA-512:
`P6racgOnI10ckMS0RtOpyN3zH2vCAyiQ6AZ8v9RrY3X0IC2BcA8gzxNzRt9xHGyhYPxIhYB/tDyE3oJGd8A3dQ==`.
An empty consumer with a fresh cache passed **24 installed tests** and was removed.

The durable core now pins printf **0.0.49** and implements explicit formatting,
count-assignment and output-assignment frames. Each literal/directive advances
the shared formatter cursor once; completed output and `%n` assignments are not
replayed. `-v` retains bounded bytes, including NUL truncation; subscript and
integer evaluation use AST continuations. Selected destinations survive signals.
Factory/plugin limits and custom command ownership remain intact. Shell start
time and locale selections survive restore. Format is now **160**.

**293 new tests** cover recorded Bash assignments, prefixes, scalar/indexed/
associative destinations, namerefs, readonly/integer attributes, raw formatting,
help, malformed snapshots, lowered restore budgets, failed subscript unwinds,
custom handlers and streaming recovery. **5,507 package tests**, lint, both
typechecks and build passed. Nine scenarios passed **374 fresh-process restarts**,
including tiny streaming pipes, early reader exit, signal retargeting and exactly
one side-effecting subscript invocation. All fifteen remaining recorded global
write failures now pass across every checkpoint. One native associative-prefix
case produced nondeterministic memory bytes; those bytes are not used as an
expected result. Deterministic conversion cases remain covered.

Next: deliver this printf implementation, verify its publisher and downloaded
artifact, and continue compatibility/recovery work within the active window.


### Raw printf destinations (2026-12-26)

Printf implementation local **08a7197b61** reached remote main as
**f78a5a9581fd19722072fd9dea023cbea128a019** with complete package/plan tree
equality and ancestry verified. Its delivery checkout was removed. Publisher
**51911337407**, root **51911337428**, and Pages **51911337321** passed. Release
**0.0.229** matched its source and SHA-512. Its downloaded artifact passed
**293 tests**, seven background-recovery scenarios and **374 fresh-process
restarts**. The temporary consumer was removed.

Four new byte-preservation tests failed: `%n` passed its display-decoded name to
the shell instead of the original operand. The core now retains the consumed
argument directly, including dynamic width/precision operands and `--` offsets.
Invalid names keep their original bytes and Bash's identifier diagnostic quoting.
Snapshot validation binds the pending count destination to that consumed operand;
checkpoint format is **161**. Two additional tests cover raw format/capture bytes,
NUL truncation, byte counts, forged destinations and old-format rejection.

**5,513 package tests**, lint, both typechecks and build passed. Three raw-byte
scenarios passed **88 fresh-process restarts**, including a bounded streaming
pipeline. Continue artifact verification for the prior printf implementation and
this follow-up; the 96-hour goal remains active.


### Resumable builtin availability (2026-12-26)

Raw printf destinations local **9f46397ca5** reached remote main as
**7962a6794f38a3f7f192616c78a57eed054d24b8**. Publisher **51911872509**,
root **51911872617**, and Pages **51911872318** passed. Release **0.0.230**
matched its source and SHA-512. The downloaded artifact passed **299 tests**,
seven background-recovery scenarios, and **88 fresh-process restarts**.
The temporary consumer was removed.

Four initial failing tests established that `enable` was missing. The core now
retains disabled builtin names in each environment, including subshell and
substitution saves. Explicit `enable` frames pause before each mutation and
listing row. Lookup, command modifiers, external fallbacks, job control,
descriptor inheritance, and CHLD accounting respect enablement. Selected
invocations retain their classification even when a trap changes enablement.
Listings retain their selected rows through signals and bounded streaming writes;
early reader exit releases the writer with SIGPIPE.

Recorded native comparisons exposed declaration-specific interactions. Disabled
declarations use ordinary argument expansion, including scalar and array
operands; saved parsed input units retain their declaration availability.
Dynamic source identities include that availability, and streamed source retains
it while collecting incomplete input. Compound array operands parsed before a
builtin is disabled keep their shell spelling and expand once. Literal spelling
preserves the removal of backslash-newline continuations.

Snapshot format is **162**. New validation covers disabled inventories, source
parse settings, enable cursors/list rows, and invocation classification. Native
shared-library loading remains unavailable; command capabilities come from the
host registry. The package remains independent of the Safe Bash aggregate.

**136 new tests** cover continuous and restore-after-every-event execution.
**5,649 package tests** passed. Nine scenarios passed **425 fresh-process
restarts**, including two-byte pipes, streamed source input, changed declaration
syntax, trap-modified availability and external foreground jobs. A first ad-hoc
external-printf recovery callback incorrectly discarded a formatter that had not
yet queued output; the job-control scenario now supplies a command with an explicit
recoverable write, so its recovery callback accounts for all pending work. Lint, both typechecks, and build passed. Delivery and downloaded-artifact
verification follow.
The 96-hour implementation/testing window remains active through at least
**2026-12-28 04:51:24 UTC**.


### Empty declaration fields (2026-12-26)

Builtin availability local **3b985b5938** reached remote main as
**38414a366a059ed1f2b199693426b7fb9175db3d** with scoped tree equality and ancestry
verified. Its delivery checkout was removed. Publisher **51914252120** passed, releasing **0.0.231**. Root **51914252112**
is running. Pages **51914252119** was superseded and cancelled. Downloaded-artifact
verification is running.

Four new restore failures reproduced a validation error when `nullglob` removes
all fields from a declaration operand. Continuous runs already matched Bash.
Snapshot validation now accepts that empty operand list and still checks each
retained argument's identity and expansion metadata. Fourteen recorded native
fixtures/checkpoint runs cover disabled declarations, enabled braced declarations,
multiple empty operands, retained quoted operands and brace expansion settings.
Full-suite validation tests caught a weaker initial fix that also accepted missing
metadata. Empty results now have explicit saved word indices, preserving rejection
of missing operand metadata. The snapshot format is **163**.


The full **5,662-test** package suite passed, followed by two additional focused
cases proving an empty operand can precede a retained assignment in the actual
`declare` builtin. All **15 focused tests**, lint, both typechecks and build
passed. Six scenarios passed **173 fresh-process restarts** with snapshot **163**.

### Durable aliases and parse inventories (2026-12-26)

The empty-declaration follow-up reached remote main as **9cc2323c55e688e732014327a4e74fdb17a72f68**.
Publisher **51914898863** passed on its second attempt, reusing the existing
revision. Root **51914898894** and Pages **51914898769** passed. Downloaded
**0.0.232** matched its source and SHA-512, passed 151 installed tests, seven
background-recovery scenarios and 173 fresh-process restarts.

Failing native-comparison tests established missing aliases and expansion. Alias
and unalias frames now stop before each mutation or selected listing row. Alias
state and expand_aliases belong to each shell environment. Input units retain
the exact alias inventory used by their parser, including incomplete streamed
source; restore reconstructs the same AST without executing definitions again.
Lexical insertion preserves original event locations and exact spelling bytes,
including nested syntax, trailing-blank chaining, cycle suppression, multiline
aliases and substitutions inside alias text. Expansion uses a bounded iterative
loop. Type and command lookup respect alias precedence and expansion settings.

Functions retain parse-time aliases, while command and process substitutions
resolve aliases when they execute. Native comparisons confirmed both substitution
forms. Their deferred sources preserve the original parsing locale. Tests cover
literal function listings, alias changes between repeated evals, child-scope
isolation, selected listing rows through signals, raw bytes, malformed snapshots,
and bounded streaming pipes with both normal draining and early reader exit.
Snapshot format is **164**.

The full **5,796-test** package suite passed. Seven scenarios passed **303 fresh
process restarts** before the process-substitution follow-up; final checks and
expanded recovery verification are in progress. The package remains isolated
from Safe Bash and root workspaces. The 96-hour goal remains active through at
least **2026-12-28 04:51:24 UTC**; this is one completed compatibility slice, not a
claim of complete Bash compatibility.

### Deferred alias input units (2026-12-26)

Aliases local **6b4a900547** reached remote main as
**e7bd1b2ffdfe2800c92b0a9c74319d14dc343209**, with scoped tree equality and
ancestry verified. The delivery checkout was removed. Publisher **51918188817**
passed and released **0.0.233**. Root **51918188853** is running; Pages
**51918188761** was superseded. The downloaded artifact matched its source and
SHA-512, and passed **134 installed tests** and seven background-recovery
scenarios. All eight local scenarios passed **357 fresh-process restarts**;
those scenarios are also running against the installed artifact.

Four new failures showed that multiline command and process substitutions
introduced by alias text lost their input-unit boundaries. The parser now
separates the current insertion addresses from locations inherited through a
substitution. A definition on the first line therefore affects the next line.
Pause events map those lexical addresses back to the original source, while
snapshot validation still rejects forged internal cursors. Format is **165**.

A concrete resource probe found 402,000 retained source-location entries for
200 alias commands with substitutions, despite only 1,800 substitution offsets.
Each deferred body now retains only its own locations: the same probe records
1,800 entries. No source bytes or alias results change.

The full **5,803-test** package suite, lint, both typechecks and build passed.
The two multiline cases passed **73 fresh-process restarts**, including streaming
process substitution. Delivery and publication verification follow. Separate
native investigation also confirmed a remaining function-name gap (`foo-bar`,
`1x`, and `a.b` are legal Bash function names); implementation has not started.
The 96-hour goal remains active.

### Alias insertion locales (2026-12-26)

Deferred input units local **b37d40c026** reached remote main as
**3fa787b43fbfae482cf2e9090d95f4248ca770fa**, with scoped tree equality and
ancestry verified; the delivery checkout was removed. Publisher **51918863002**
passed, releasing **0.0.234**. Its downloaded artifact matched its source and
SHA-512, passed **139 installed tests**, seven background-recovery scenarios and
**73 fresh-process restarts**. Its temporary consumer was removed. The preceding
alias artifact also completed all **357 installed-package restarts**, and root
**51918188853** passed. Root **51918863167** remains running; its Pages run was
superseded. The 5,803-test suite and all checks/restarts also passed on the pinned
Node **26.15.0**, in addition to the earlier Node 24 development checks.

Sixteen new failing comparisons showed that command/process substitutions used
their original parsing locale for newly inserted alias text. Literal source must
retain its original locale, while new alias text uses the current shell locale.
Each parsed source now records both, and the source-cache identity includes the
alias insertion locale. Substitutions introduced inside alias text inherit the
locale of that insertion. Snapshot format is **166**.

The expanded **23-test** regression suite covers both locale directions, retained
literal escapes beside alias text, repeated calls with different prefix locales,
nested command/process substitutions, restoration at every event and malformed
saved locale settings. **5,826 package tests**, lint, both typechecks and build
passed on pinned Node 26. Seven scenarios passed **353 fresh-process restarts**,
including a streaming nested process substitution. Delivery and publication
verification follow; the 96-hour task remains active.

### Function names and byte-preserving exports (2026-12-26)

Alias locale local **ad88d115a24** reached remote main as
**a9d937084fc6f050c750327d2c13a6f91c6a3103**, with scoped tree equality and ancestry
verified. Publisher **51920048354** released **0.0.235** successfully; root
**51920048287** also passed. The downloaded artifact matched its source revision
and SHA-512 and passed **162 installed tests**, seven background-recovery
scenarios and **353 fresh-process restarts**. Its consumer was removed.

Native recordings and initially failing tests reproduced rejected punctuation,
numeric-prefix, Unicode and raw-byte function names. Definitions, calls, lookup,
readonly/export attributes, listings and unset now retain names as shell values.
The function inventory stores each name, body and attributes together. Child
shells copy these records, and active calls retain their original bodies.
Quoted or expanded names diagnose only when their definitions execute, without
executing substitutions in the name. Malformed definitions still fail parsing.
Keyword lookup includes `time` and `select` when functions share those names.

Prepared invocation environments retain byte names and duplicate entries.
`environmentEntries(context.env)` exposes their exact Contracts shell values;
the ordinary text environment keeps its compatible view. Recorded Bash cases
cover the different export rules for `export -f`, declarations and `set -a`,
including names containing `/` and `=`. Snapshot format is **167**. Restore
validates the source-backed function body/name pairs, attributes, canonical
bytes and prepared environment entries. Function lookup work is metered across
restores, with a failing-budget regression for large inventories.

The **6,004-test** package suite, lint, both typechecks and build passed on
pinned Node **26.15.0**. Nine scenarios passed **274 fresh-process restarts**,
including bounded streaming with background tasks, exact byte exports and
pending host-call recovery without repeated execution. Delivery and downloaded
artifact verification follow. The package remains independent of Safe Bash and
root workspaces, and the 96-hour goal remains active through at least
**2026-12-28 04:51:24 UTC**.

Next validated gap: six native/current probes show missing `LINENO`, `FUNCNAME`,
`BASH_SOURCE`, `BASH_LINENO` and `caller` behavior in nested functions, eval and
substitution. Native recordings and current outputs are retained in `out/` for
the next TDD slice; implementation has not started.


### Job shorthand and recovery (2026-12-26)

Function-name local **ff2fca05211** reached remote main as
**6da042da3283a06a080be8ecf43f3b9f27892754**, with tree equality and ancestry
verified. Publisher **51922906034** released **0.0.236**; root **51922906118**
passed. The downloaded artifact matched its source and SHA-512, passing
**226 installed tests**, seven background-recovery scenarios and **274 fresh
process restarts**. Both temporary checkouts were removed.

Recorded Bash comparisons reproduced missing `%job` command shorthand. The
implementation now enters existing checkpointable foreground/background frames,
including `command` wrappers, function and disabled-builtin shadowing, current
shell lastpipe stages, and negated asynchronous commands. Direct asynchronous
commands and ordinary pipeline stages preserve their distinct lookup rules.
The nearest AST execution scope determines dispatch. Snapshot format is **168**.

**71 focused tests**, **6,075 package tests**, lint, both typechecks and build
passed on Node **26.15.0**. Ten recovery scenarios passed **265 fresh-process
restarts**, including bounded streaming, stopped-job continuation, and pending
host commands reconciled without repeat execution. Snapshot validation rejects
malformed selectors, phases, job ownership and old versions. Publication and
downloaded-artifact verification follow.

Remaining validated work includes call-stack reporting and completed-job
notification cleanup. The new shorthand uses the existing fg/bg cleanup behavior;
its signal test checks recovery without claiming native notification timing.
The 96-hour goal remains active.


### Function-name stack (2026-12-26)

Job shorthand local **3b496313675** reached remote main as
**59ff7acfe1aa74f21a3a9dfe9b23e99dbf5eec56**. Publisher **51925046094** passed
on retry after a registry-metadata read failure, publishing **0.0.237**; root
**51925046109** passed. The downloaded artifact matched its source and SHA-512
and passed **288 installed tests**, seven background-recovery scenarios and
**265 fresh-process restarts**. Its temporary consumer was removed.

Recorded Bash failures established missing `FUNCNAME` behavior. Function and
source frames now push and remove names in a serializable special indexed array.
The array retains raw bytes, removed elements and shell attributes. Removing the
whole variable disables its special behavior; child tasks inherit independent
copies. This is deliberately persisted state: rebuilding the array from active
frames would undo valid element removals. Restore checks entries against their
owning frames and rejects forged names, indices, markers, ownership and versions.
Snapshot format is **169**.

Assignments, read/printf/mapfile targets, arithmetic writes, parameter defaults,
for/select bindings, local declarations and readonly attributes preserve Bash's
distinct failure and status behavior. Temporary assignments cannot replace the
stack. Declaration `+a`/`+A` handling was needed for the recorded special-variable
cases and also covers ordinary scalar and array targets. Imported FUNCNAME is
ignored, including its export attribute. Stack maintenance consumes the retained
work budget.

**178 recorded behavior tests** pass continuously and restored at every event.
Six additional tests cover raw names, streamed source units with bounded pipes,
function-leave signals, snapshot rejection, imported names and restored budgets.
The full **6,258-test** package suite passed before adding the final budget test;
that test also passed. Eleven scenarios passed **500 fresh-process restarts**,
including pending streaming host commands and detached background stacks without
repeated host execution. Lint, both typechecks and build passed on Node
**26.15.0**. Delivery and downloaded-artifact verification follow.

Next: source/line metadata, LINENO, BASH_SOURCE, BASH_LINENO and caller. The
recorded multiline probes show call-site lines differ from expansion lines, and
eval adds its caller's source position. Existing remaining work also includes
completed-job notification cleanup and process identity parameters (`$$` is
currently rejected). The 96-hour goal remains active through at least
**2026-12-28 04:51:24 UTC**.


### Source filename stack (2026-12-26)

Function stack local **acf8f406db4** reached remote main as
**5b4ad303731733fbcce681b55d2d014b205f9e0e**. Publisher **51926727791** released
**0.0.238**; root **51926727838** passed. The downloaded artifact matched its
source and SHA-512, passing **211 installed tests**, seven background-recovery
scenarios and **500 fresh-process restarts**. Its consumer was removed.

`BASH_SOURCE` now retains definition filenames after sourced files return.
Source records retain the selected path spelling, including relative PATH
candidates and byte names. Compilation identity includes that filename, so two
files containing identical text cannot reuse each other's origin. Eval, aliases,
deferred input units and substitutions inherit the correct filename; streamed
source records preserve it across reads. Snapshot format is **170**.

Call-frame stack maintenance now updates both name and source arrays. The shared
array marker preserves their special binding behavior without adding separate
runtime environments. Direct source-stack unsets fail as recorded; indexed
nameref removal retains Bash's distinct behavior. Snapshot validation checks
source names, inherited origin labels, active array entries and owning frames.

**174 recorded source-stack tests** and **31 source-origin tests** cover attributes,
bindings, nested files, PATH lookup, same-text/different-file compilation, raw
filenames, changed files after read, and malformed snapshots. The full **6,464-test**
package suite, lint, both typechecks and build passed on Node **26.15.0**. Ten
scenarios passed **545 fresh-process restarts**, including bounded source streams,
changed source files and pending host output without repeated execution. Delivery
and downloaded-artifact verification follow.

Line probes in `out/durable-line-layout-native.json` confirm additional cases for
the next slice: expansion line numbers stay at the outer command in multiline
substitutions; call-site lines use completed argument lines but exclude here-doc
bodies; eval offsets its lines from its caller; aliases retain insertion-line
identity. LINENO, BASH_LINENO and caller remain in progress, as do job-notification
cleanup and process identity parameters. The 96-hour goal remains active.


### Call-site line stack (2026-12-26)

Source-filename local **d1535a2a2c8** reached remote main as
**8f3ac772bd3302a809cfa8b6f50a3130c3f6bbcb**. Publisher **51928128745** released
**0.0.239**; root **51928128811** passed. The downloaded artifact matched its
source and SHA-512, passing **389 installed tests**, seven background-recovery
scenarios and **545 fresh-process restarts**. Its consumer was removed.

`BASH_LINENO` now retains call-site lines alongside FUNCNAME and BASH_SOURCE.
The parser keeps command start and completed-argument lines separately. Eval
compilation identity includes its caller's line offset, and source input units
retain that offset through recovery. Substitutions use reconstructed command
positions; here-documents retain their delimiter-relative expansion positions.
Nested backticks, compound redirects and process substitutions have recorded
regressions. Byte and UTF-16 offsets remain independent of line counting.

Snapshot format is **171**. Restore validates line-offset types and bounds,
continuation origins, active eval/source origins, and surviving call-stack entries.
Array assignment, readonly, nameref removal, child inheritance and ordinary
listings retain the existing special-array behavior.

The **384 focused checks** and full **6,848-test** package suite pass. Lint,
both typechecks and build pass on Node **26.15.0**. Twenty scenarios passed **1,010 fresh-process restarts** against the completed
build, including bounded source streams and pending host output without repeated
command execution.

Next: `caller` and dynamic LINENO. Caller argument and mutable-array behavior is
recorded in `out/durable-caller-options-native.json`. A line-layout probe also
validated an arithmetic diagnostic mismatch: `$((f; f))` reports “unexpected
token” instead of Bash's “invalid arithmetic operator”; fix it as a separate
atomic change. Job-notification cleanup and process identity parameters remain.
The 96-hour goal remains active through at least **2026-12-28 04:51:24 UTC**.


### Caller reporting (2026-12-26)

Call-site line local **06a54ddf27f** reached remote main as
**4466cfcd1dda6f322c28dfc71299954cd5d04be7**. Publisher **51930407214** released
**0.0.240**; root **51930407253** passed. The downloaded artifact matched its
revision and SHA-512 and passed **415 installed tests** and seven background
recovery scenarios. Its 1,010-restart installed-artifact sweep is still running.

`caller` reports the retained call line and source, and indexed calls include the
calling function name. It follows mutable indexed arrays, scalar/associative
replacement, namerefs, temporary assignments and disabled-builtin lookup. Numeric
arguments preserve Bash's decimal parsing, signed range, whitespace, help and byte
diagnostics. Closed stdout preserves Bash's return status. Output through bounded
pipes resumes without reselecting a caller after signals remove stack entries.
Snapshot format is **172**.

**205 focused checks**, the full **7,053-test** package suite, lint, both typechecks
and build pass on Node **26.15.0**. Twenty-one fresh-process scenarios are running
before delivery. They cover sourced files, pending host output, mutable stacks,
queued caller output with child signals, and raw option diagnostics.

Next: the validated arithmetic diagnostics, then dynamic LINENO. Native binding
cases for LINENO are recorded in `out/durable-lineno-bindings-native.json`; local
shadowing and array conversion remove its dynamic behavior, while ordinary scalar
writes do not. No LINENO implementation has started. The 96-hour goal stays active.


### Arithmetic syntax errors (2026-12-26)

Caller local **b16484dbddf** reached remote main as
**c4f31bb54b41f818da705dcc0454ce7949b29198** after **1,012 fresh-process
restarts**. Publisher **51931452877** passed, releasing **0.0.241**; root
**51931452721** passed. The downloaded artifact matched the source revision and
SHA-512 and passed **205 installed tests**, seven background-recovery scenarios
and **1,012 fresh-process restarts**. The temporary consumer was removed.

Arithmetic syntax failures now retain their position within the expression AST.
A completed postfix increment before an invalid operator survives, while an
assignment whose right side fails remains unapplied. Grouped expressions and
prefix increments preserve Bash's different failure order and diagnostics.
Arithmetic commands include their command prefix on expression errors while
readonly write failures keep their variable diagnostic. Expanded bracket text
is quoted only for actual variable subscripts. Snapshot format is **173**.

The **222 recorded arithmetic diagnostic checks** exercise expansion, arithmetic
commands and let, both uninterrupted and restoring every event. The full
**7,275-test** package suite, lint, both typechecks and build pass on Node
**26.15.0**. A fresh-process sweep includes pending host output in bounded pipes;
its final result and remote delivery follow.

Next: dynamic LINENO, job-notification cleanup and process identity parameters.
The package remains independent of Safe Bash. The 96-hour goal remains active
through at least **2026-12-28 04:51:24 UTC**.


### Dynamic source lines (2026-12-26)

Arithmetic local **e4952db89c4** reached remote main as
**ceaf71c365ea5f4f0342ea489d518f93a7d86c9b**. Publisher **51932539738** released
**0.0.242**; root **51932539666** and Pages **51932539660** passed. The downloaded
artifact matched its source revision and SHA-512, passing **240 installed tests**,
seven background-recovery scenarios and **713 fresh-process restarts**. Its
consumer and delivery checkout were removed.

LINENO is now a retained dynamic binding. Scalar writes preserve its behavior;
local declarations, temporary command assignments and array conversion produce
ordinary bindings. Unsetting removes the special behavior. Restoration validates
its exact fields and decimal range, including saved locals and child scopes.
Snapshot format is **174**.

AST metadata retains expansion lines separately from call-site lines. This matters
for multiline assignments and nested here-documents/process substitutions, where
LINENO and BASH_LINENO can legitimately differ. Deferred parsing keeps both
coordinates and carries eval/source offsets into later input units. Existing
call-stack regressions remain covered.

The complete **7,609-test** package suite, lint, both typechecks and build pass on
Node **26.15.0**. The **718 focused line/recovery tests** pass. All **38 fresh-process scenarios** pass with **1,179 restarts** against the
completed build, including pending host output and bounded streamed source
without repeated host execution.

Next, recorded Bash stdin comparisons reproduce completed-job cleanup failures
at the next input unit and on a repeated wait. The new **48-test** regression
matrix has **32 failures** before implementation. Newlines within an already
parsed function/subshell differ from input-unit boundaries. Process identity
parameters remain another gap. The package stays independent of Safe Bash, and
the 96-hour goal remains active through at least **2026-12-28 04:51:24 UTC**.


### Reported-job cleanup (2026-12-26)

Dynamic LINENO local **6f6dfdeff12** reached remote main as
**e1298d4d8cca1a12b764fbe27f4fca1690f25ee9**, with identical package trees and
remote ancestry verified. Publisher **51935110969** passed, releasing **0.0.243**.
The downloaded artifact matched the source revision and SHA-512, passing
**334 installed tests** and seven background-recovery scenarios. Its **38-scenario, 1,179-restart** installed-artifact sweep also passed; the
temporary consumer was removed. Root run **51935111086** was
superseded while queued; verify a descendant main run. The delivery checkout
was removed.

Recorded Bash stdin cases reproduced reported jobs remaining visible across
input units and repeated waits. Cleanup now occurs after the source/trap/wait
boundary, before parsing the next input unit or entering nonempty eval/source/
trap input. Numeric wait receipts survive. Already parsed function/group bodies
retain their separate behavior. CHLD handlers freeze automatic retirement across
listings, eval and waits; pending frames retain that behavior through restores.
The checkpoint format is **175**.

The **123 focused regressions** and complete **7,732-test** package suite pass.
Lint, both typechecks and build pass on Node **26.15.0**. All **27 fresh-process scenarios** pass across **979 restarts**, covering
regular and streamed source input, nested scopes, CHLD handlers and bounded
pipes. The pipe-copy continuation retains EOF in its host-owned durable state;
its scenario completes after 143 restarts without invoking the child twice. An ad hoc runner initially returned the child status
for cat too; its continuation now resumes saved reads/writes and continues copying
remaining input, with a distinct exit status. No product change was needed for
that harness error.

Still to implement: automatic job-completion notification output and process
identity parameters. Initial BASH_SUBSHELL recordings also establish mutable
signed 32-bit depth, local shadowing and array/unset behavior. These are recorded
in out/durable-subshell-level-native.json; implementation has not started.
The independent package and 96-hour goal remain active through at least
**2026-12-28 04:51:24 UTC**.


### Durable subshell depth (2026-12-26)

Reported-job cleanup local **c8d3a773dc9** reached remote main as
**5ea217549c1fdaf923062d2b20c55f32bfb95765**. Publisher **51936399073** passed,
releasing **0.0.244**. The downloaded artifact matched its source revision and
SHA-512 and passed **162 installed tests**, seven background-recovery scenarios,
and **27 fresh-process scenarios / 979 restarts**. Its consumer and delivery
checkout were removed. Exact root run **51936399081** was superseded;
descendant **51937819279** completed successfully, with ancestry verified.
The previous LINENO descendant root run **51935693982** completed successfully.

BASH_SUBSHELL now retains its mutable signed 32-bit counter separately from
local/temporary bindings and its last materialized export value. Child scopes,
substitutions, coprocesses and concurrent pipeline stages preserve their own
counters. Direct asynchronous pipeline coordinators do not add an extra level;
direct subshell stages enter once. Snapshot format is **176**.

Foreground simple-stage arguments expand before the child-depth transition.
External-command redirections also expand before it, including here-documents
and process substitutions; builtin/function redirects use child depth. Pipeline
AST frames retain the pending transition and discard it when expansion errors
unwind the stage. Restore rejects malformed markers and markers attached to
completed commands or compound stages. No replay or sequential pipeline fallback
was introduced.

Initial recorded regressions failed **184 of 190** tests. The expanded matrix
covers local/global bindings, decimal conversion and wrapping, arrays, readonly,
namerefs, exported cached values, declaration/readonly/export materialization,
background stages and redirection timing. The complete **8,294-test** package
suite passes, including **562 new tests**. Lint, both typechecks and build pass
on Node **26.15.0**. All **40 fresh-process scenarios** pass across
**1881 restarts** against the completed format-176 build, including
pending host output and bounded streamed source with no repeated invocation.
The first attempt started before build completion and correctly rejected the old
format-175 output, then restarted after build success.

A later audit corrected the proposed automatic-notification gap: those
recordings used Bash `-c`, while the existing input-unit behavior follows Bash
reading stdin. Stdin recordings preserve the existing silent wait behavior,
including monitor mode. The draft notification implementation was removed before
commit. Corrected comparisons instead reproduce CHLD-handler `wait -n` consuming
a completion needed by an interrupted outer wait. Process identity parameters
and explicit notify-mode support remain outstanding. The standalone package and 96-hour goal remain active through at
least **2026-12-28 04:51:24 UTC**.


### CHLD wait selection (2026-12-26, verified)

Subshell-depth local **7c6f6b43d3f** reached remote main as
**26f7646f93611f715a84db5c0ee8141a75d4ba12**, with exact package/plan trees and
remote ancestry verified. Publisher **51939406439** passed and published
**0.0.245**; exact root CI **51939406468** passed. The downloaded artifact matched
its source revision and SHA-512 and passed **562 installed tests** plus seven
background-recovery scenarios. All **40 installed fresh-process scenarios**
passed across **1,881 restarts**. The consumer and delivery checkout were removed.

Corrected stdin recordings cover 53 job-completion contexts. All but the nested
CHLD wait already matched. A focused 25-case matrix holds a child until the outer
wait starts and varies inner/outer wait forms: **36 of 50 runs failed** before the
change. CHLD handlers freeze the job table, so their `wait -n` returns 127 while
numeric waits still retrieve the retained status. The outer `wait -n` now saves
its selected completed job before entering the handler. That id survives handler
consumption and restore, then clears on completion or a later signal interrupt.
Snapshot format is **177**. A malformed-id test and later-USR1 test caught and
fixed a stale selection after interruption. The complete **8,460-test** package suite, lint and both typechecks pass.
Nested-handler tests additionally caught retained wait ids being checked against
a child environment instead of the saved parent; restore now follows that saved
environment. Build passes, and final fresh-process verification passed all
**20 scenarios / 857 restarts**, with one host invocation per scenario and no
repeated effect. No automatic completion-notice output was added.

### Noninteractive notify option (2026-12-26, verified)

CHLD wait selection local **eb939aefd3c** reached remote main as
**71c4591562a84c41ffe667ebe1cc865bb5a59536**. Exact package/plan trees and remote
ancestry were verified; the delivery checkout and patch were removed. Publisher
**51941533335** passed and released **0.0.246**; exact root CI **51941533372**
passed. The downloaded artifact matched its source revision and SHA-512, passed
**166 installed tests**, seven background-recovery scenarios and all **20
fresh-process scenarios / 857 restarts**. Its temporary consumer was removed.

Recorded Bash stdin comparisons cover `set -b`, named notify changes and queries,
flag order, subshell/substitution/pipeline/background inheritance, `local -`, eval,
EXIT handlers and job retention at input-unit boundaries. Additional delayed
completion probes confirm these noninteractive shells produce no automatic job
completion notices, even with notify and monitor both enabled. All **36** new
tests failed before implementation. Format **178** retains the notify setting in
current, saved, child and local-option environments, with strict boolean
validation and existing per-option pause boundaries. All **8,496 package tests**,
lint, both typechecks and build pass. Fresh-process verification passed all
**17 scenarios / 491 restarts**, including two-byte pipeline backpressure.
Process identity parameters remain outstanding; the 96-hour goal remains active.

Notify local **f9549681c8c** reached remote main as
**df3b54342c90180db27559777ac7ad496fd25623**, with exact package/plan trees and
ancestry verified. Root CI **51942007162** and publisher **51942007093** passed;
the release is **0.0.247**. The downloaded artifact matched its revision and
SHA-512, passed **67 installed tests**, seven background-recovery scenarios and
all **17 fresh-process scenarios / 491 restarts**. The delivery checkout, patch
and installed consumer were removed.

### Virtual process identities (2026-12-26, implementing)

Initial investigation recorded 47 Bash stdin cases and reproduced 38 differences
against format 178: **76 of 94 tests failed** before production changes. The
matrix now includes 78 recordings, tested uninterrupted and restored at every
boundary. It covers fixed `$$`, per-scope BASHPID, readonly PPID, local/prefix
shadowing, integer and array attributes, dynamic source, nested signal targets,
process groups and stale identities. Export-cache probes reproduced 12 additional
failures before retaining the cached exported PID independently of dynamic reads.

Format **179** reserves PID 1 for the virtual parent and PID 2 for the root shell.
Scheduled children and synchronous AST scopes allocate from the same monotonic
counter starting at 3. The root scheduler task remains `0`; host `deliverSignal`
continues to accept scheduler task IDs, while shell kill and its delivery boundary
use virtual PIDs. Saved synchronous environments participate in PID and group
routing. The standalone package remains unconnected to Safe Bash.

Recovery tests cover ownership forgery, reserved PIDs, invalid exported identity
caches, and STOP followed by CONT or KILL in subshells, substitutions, background
children and pipelines. A failing reserved-job test exposed and fixed acceptance
of completed receipts claiming PID 1 or 2. Continued `$$` expansion has explicit
positive coverage. Ordinary readonly-scalar unset diagnostics were confirmed
against native Bash before correcting the general diagnostic.

A subsequent ownership probe reproduced a deadlock when a child queued KILL for
its saved parent and then stopped itself. Eight failing cases now pass: saved
ancestor KILL cancels the owned foreground scope before its next command, including
nested substitutions and synchronous scopes inside background tasks. EXIT handlers
are skipped during that cancellation. The complete **8,674 package tests** pass.

The first 25 fresh-process scenarios passed, including independent export-cache
recovery, STOP/CONT/KILL and one host effect without replay. The final build, lint and both typechecks pass. All **29 final fresh-process
scenarios / 1,333 restarts** passed, including the saved-ancestor KILL correction.
Local **32501a21dac** reached remote main as
**65dfcfb076f31862f056e50db0d77ae2591c6473**. Exact package and plan trees and remote
ancestry were verified; the delivery checkout and patch were removed. Publisher
**51945886846** and root CI **51945886868** are running. The 96-hour goal remains active.

### Readonly parent PID array recovery (2026-12-26, implementing)

Ten additional recorded Bash cases cover PID array conversion, nameref rejection,
readonly attribute retention and local declaration failures. Both `declare -a PPID`
and `declare -A PPID` preserve its readonly value, and uninterrupted execution
already matched Bash. **Two restored cases failed** because snapshot validation
required a scalar parent PID. The validator now accepts the initialized indexed
or associative array with exactly the original zero element, while retaining
readonly protection. Altered values, keys, empty arrays and extra elements reject.
All **114 targeted tests**, lint and both typechecks pass. Build and fresh-process
recovery of these ten recordings are being verified. Snapshot format remains 179.


Identity publisher **51945886846** released **0.0.248** and exact root CI
**51945886868** passed. The downloaded artifact matched its source revision and
SHA-512, passed **178 installed tests**, seven background-recovery scenarios and
all **29 installed fresh-process scenarios / 1,333 restarts**. The consumer was
removed.

Parent-PID array recovery local **98fc67cc9dd** reached remote main as
**a2e8958112f194279aaca9d0792424620a2dbd35**. Exact package and plan trees and remote
ancestry were verified; the delivery checkout and patch were removed. Publisher
**51946404397** released **0.0.249**, and root CI **51946404518** passed. Build and
all **10 local fresh-process scenarios / 342 restarts** passed. The downloaded
artifact matched its source revision and SHA-512, passed **36 installed tests**,
seven background scenarios and all **10 installed fresh-process scenarios / 342
restarts**. Its consumer was removed.

### Inherited local declarations (2026-12-26, implementing)

Thirty Bash stdin recordings exposed missing `local -I`, `declare -I` and
`typeset -I`: all **60 initial tests failed**. The matrix now covers 58 recordings
uninterrupted and with restore at every boundary. It covers scalar/array copying,
integer/export attributes, nameref exclusion, repeated locals, temporary prefixes,
compound assignment, nested functions and special bindings. Both `-I` and `+I`
select inheritance in Bash. Global declarations ignore the local-copy effect.

Format **180** retains inheritance on declaration frames. Local copies preserve
values and attributes without sharing mutable arrays with callers. Extra cases
caught associative compound assignment initially selecting indexed mode and unset
inherited special bindings losing their getter/setter behavior; both are fixed.
Special variable records now retain whether a local value is assigned. A signal
at the declaration boundary updates the binding before the local copy is taken.
Four recovery tests cover that ordering, forged inheritance and malformed special
binding flags.

The complete **8,812-test** package suite and four additional recovery tests pass.
Final lint, both typechecks and build pass. The 31 fresh-process scenarios are
being verified. The inheritance change has not been published yet. The 96-hour goal remains active.


Inherited-local declarations local **2fd72ee6072** reached remote main as
**8e4551fd4ca68912d8412e1f7f29f57f2e23b249**. Exact package and plan trees and remote
ancestry were verified; the delivery checkout and patch were removed. All **31
local fresh-process scenarios / 1,011 restarts** passed, including one host effect
without replay and a signal changing a binding at the declaration boundary. Root
CI **51947605901** passed. Publisher **51947605870** is still running.

### Automatic local inheritance (2026-12-26, implementing)

Recorded 21 Bash stdin cases for `shopt localvar_inherit`; all **42 tests failed**
before implementation. Format **181** retains the boolean in root, saved and child
environments. Ordinary local declarations share the explicit `-I` implementation.
The option can change at the declaration boundary, while explicit `-I` remains
independent of it. Native recordings confirm `local -` does not restore this shopt
setting, so it is excluded from saved set options. A listing assertion was updated
for the newly supported option. Six recovery tests verify signal ordering and
strict option validation in saved scopes and scheduled children.

All **8,864 package tests**, lint, both typechecks and build pass. The 24-scenario
fresh-process run is in progress. Automatic inheritance has not been published
yet. The 96-hour goal remains active.


Explicit-local inheritance publisher **51947605870** released **0.0.250**. Its
hash-verified downloaded artifact passed **120 installed tests** and seven
background-recovery scenarios. All **31 installed fresh-process scenarios / 1,011 restarts** passed. The
installed consumer was removed.

Automatic-local inheritance local **815bc2c0441** reached remote main as
**8638569a20ce11668872002fd4fec08e876b0a74**. Exact package and plan trees and remote
ancestry were verified; the delivery checkout and patch were removed. All **24
local fresh-process scenarios / 791 restarts** passed, including one host effect without replay
and signals changing the option at a declaration boundary. Root CI **51948203098**
passed; publisher **51948202875** is running.

A subsequent native probe found Bash 5.2.21 crashes while returning from a function
after converting an unset inherited BASHPID, LINENO or BASH_SUBSHELL to an array.
It prints an unassigned array declaration before crashing. The durable core already
preserves that declaration and restores the caller normally. **Twelve new tests**
passed on the existing implementation, uninterrupted and restored at every event;
no runtime fix was needed or made. These tests retain the safe behavior and caller
binding restoration. All 12 tests, lint and both typechecks passed for this test-only addition.


Automatic-local inheritance publisher **51948202875** released **0.0.251**.
Its source revision and downloaded SHA-512 were verified. All **48 installed
tests**, seven background-recovery scenarios and **24 installed fresh-process
scenarios / 791 restarts** passed. The consumer was removed.

The special-array coverage local **15b4d9e8b8e** reached remote main as
**be401af71bcf945e6f9034c7e8d717fdf88d2886**. Exact trees and remote ancestry
were verified; the delivery checkout and patch were removed. Root CI
**51948864159** and owning workflow **51948864146** passed. Version **0.0.252**
was downloaded and its revision and SHA-512 verified. All **12 installed tests**
and seven background-recovery scenarios passed; the consumer was removed.

### Outer-local unset semantics (2026-12-26, implementing)

Bash recordings confirmed that an inner function normally removes a caller’s
local binding, exposing the preceding binding. The existing core incorrectly
kept it empty. Enabling `localvar_unset` selects the empty-binding behavior.
The first 54 recordings produced **104 failing tests** before implementation.
Format **182** adds the option to root, saved and child environments. Removing
a binding restores its previous attributes and pending global writes. Temporary
command assignments retain their distinct unset behavior.

Child shells also need to undo removals from ancestor restoration tables. AST
frames now retain those removed entries and restore them when leaving or
unwinding a synchronous child. Validation checks their indices, binding shapes,
uniqueness and ownership. Tests cover signal changes before unset and malformed
root, saved, child and removal state. All **9,028 package tests** passed before
the final early-exit and validation additions. The expanded fixtures, fresh
process recovery, final checks and delivery remain in progress.

The final **204 focused unset/recovery tests**, lint, both typechecks and build
pass. Thirty-five fresh-process scenarios are in progress. Native probing also
validated a separate parser defect: adjacent opening parentheses can begin nested
subshells when the first closing parenthesis is not followed by another closing
parenthesis. That parser repair is the next atomic change; unset fixtures use
explicitly spaced parentheses to keep their scope focused.


Outer-local unset local **e7eb2733796e** reached remote main as
**9b8287d58ba8a4882fb272d68b516b0908282199**. Exact package/plan trees and remote
ancestry were verified. The delivery checkout and patch were removed. Its
fresh-process run, CI and publication are still being verified.

### Adjacent parenthesized commands (2026-12-26, implementing)

Fifteen Bash recordings produced **24 failing tests**: commands beginning `((`
were always interpreted as arithmetic, even when Bash selected nested subshells.
The parser now restores speculative word/source state and parses the subshell
form when the arithmetic closing token is absent. The expanded 27 recordings
cover quotes, aliases, substitutions, arrays, pipelines and background commands.
Three streamed-source tests checkpoint with a one-byte pipe, and raw-byte tests
cover source bytes outside UTF-8. Syntax budgets still propagate. Format remains
**182**. All **9,137 package tests**, lint and both typechecks passed before the
two raw-byte additions. Final build and fresh-process checks remain in progress.

All **35 local unset fresh-process scenarios / 1,961 restarts** passed. The
runner’s recovered fake `false` command was corrected to retain status 1; its
early-exit scenario then passed. Completed invocations were not repeated. Root CI
**51950193716** passed; publisher **51950193645** is running. The final **59
parentheses tests** and final lint/typechecks also pass.


The outer-local unset publisher **51950193645** released **0.0.253**. Its installed
artifact verification is running. Parentheses parser local **17ef5361b54d** reached
remote main as **efe26926c2c5d425ac1bfcb96e3dc8f724a0e4cf**; exact trees and remote
ancestry were verified, and the delivery checkout and patch were removed. Root CI
**51950640015** passed; publisher **51950640035** is running. All **30 local parser
fresh-process scenarios / 744 restarts** passed, including bounded streamed source
and raw bytes.

### Timed pipelines (2026-12-26, investigation)

Native recordings confirm `time` is missing from the core. Twenty fixtures
produced **38 failing tests**; alias-selected commands already pass. The native
recordings cover pipelines, negation, groups, substitutions, background jobs and
control transfers. Empty and repeated `time` selections, format changes during
the body, and portable timing selection are part of the implementation scope.
No timing implementation has been made yet.


Outer-local unset **0.0.253** passed downloaded revision/SHA-512 verification,
**204 installed tests**, seven background-recovery scenarios and **35 installed
fresh-process scenarios / 1,961 restarts**. The consumer was removed. Parentheses
publisher **51950640035** released **0.0.254**; its downloaded revision/SHA-512,
**59 installed tests** and seven background-recovery scenarios pass. Its installed
30-scenario restart run is ongoing.

Timed pipelines now use AST frames for start, body, report and completion. Format
**183** retains the clock, captured duration, body status and exec-report
suppression. Recording shows that breaks/continues report, returns skip reports,
and successful exec suppresses reports in the replaced shell only. Scalar
TIMEFORMAT namerefs resolve; array-element namerefs select the default without
evaluating their subscript, matching the native recordings. Invalid format
characters preserve the timed command’s status. Formatting consumes retained
pattern-work quota.

All **9,252 package tests** pass, including **113 focused timing tests** for
formatting, current-format selection after signals, elapsed-time preservation,
bounded output, malformed state and retained budgets. Final lint/typechecks,
build, fresh-process qualification and delivery are in progress.


Parentheses **0.0.254** passed all **30 installed fresh-process scenarios / 744
restarts**. Its consumer was removed. Timing’s final lint, both typechecks and
build pass. The 39-scenario fresh-process timing run is underway, including a
controlled clock, report-boundary signal and bounded report pipe.


Timed pipelines local **d8cdb8a05446** reached remote main as
**7d0c7c4bca433e40d63d1360921d870a8d2bf948**. Exact package/plan trees and remote
ancestry were verified; the delivery checkout and patch were removed. Publisher
**51952206688**, root CI **51952206771** and fresh-process checks are running.

A subsequent signal audit recorded six native cases and reproduced **eight
failing tests**: a fatal signal terminating the timed shell incorrectly emitted
a timing report. Signal unwinds now skip that report; explicit exits from a trap
still report, and handled signals that return still complete the timer. All
**125 timing tests** pass; broader signal checks and lint are running. Format
remains **183**. This follow-up has not yet been delivered.

All **427 timing/signal tests**, lint and both typechecks pass for the fatal-signal
report correction. Timing root CI **51952206771** passed; publication and the
39-scenario fresh-process qualification are still running.


All **39 local timing fresh-process scenarios / 957 restarts** passed. The
controlled-clock command ran once, retaining its 1.234-second report despite
pauses before the start and after measurement. Fatal-signal local **80e7f2163970**
reached remote main as **e930327188f1d2a11604ab339939de66b236061d**. Exact package
and plan trees and remote ancestry were verified; the delivery checkout and patch
were removed. Its CI/publication and installed qualification remain pending.


An empty timer audit reproduced **six failures**: after `false; time`, `$?` was
zero but PIPESTATUS retained the old failure. Empty timers now publish their
zero pipeline status when the timed body starts. A report-boundary trap sees the
updated value after restore. All **134 timing tests** pass; final lint/typechecks
and five fresh-process scenarios are being prepared. No snapshot format change
is needed. Fatal-signal root CI **51952520367** passed; its publisher
**51952520397** is queued behind the first timing release.


Timing publisher **51952206688** released **0.0.255**; its installed qualification
is running. The fatal-signal fix passed all **six local fresh-process scenarios /
171 restarts**. Publisher **51952520397** is running. Empty-timer lint and both
typechecks pass; its build is running.


Empty-timer local **fa001eeedb75** reached remote main as
**0ff67cfe22b3ab5ef4d0176c6e5e5de7db9a7475**. Exact package/plan trees and remote
ancestry were verified; the delivery checkout and patch were removed. All **five
local fresh-process scenarios / 127 restarts** pass. Timing **0.0.255** passed
its downloaded revision/SHA-512 check, **113 installed tests** and seven
background-recovery scenarios. Its 39-scenario installed restart run is ongoing.

### Locale-quoted strings (2026-12-26, investigation)

The next remaining parser gap is `$"…"`. A native probe using a generated GNU MO
catalogue confirmed translation happens using the input unit’s locale/domain
settings, before variable and command expansion. Changes on the same input line
do not affect that line’s translation; following input units use the new values.
`noexpand_translation` selects literal translated text, and translated command
substitutions otherwise execute. The probe’s catalogue directory was removed.
A full implementation needs captured translation settings, bounded catalogue
reads with checkpoints, saved translated source and ordinary AST expansion
frames. There is no locale-quoting implementation yet.


Timing **0.0.255** passed all **39 installed fresh-process scenarios / 957
restarts**, including the controlled clock and single host invocation. Its
consumer was removed. Fatal-signal publisher **51952520397** passed; installed
verification is next. Empty-timer root CI **51953121852** passed, and publisher
**51953121863** is running. Locale-quoting’s 12 native catalogue cases now have
**24 failing tests** against the current code, using only the in-memory filesystem.

Fatal-signal timing **0.0.256** passed downloaded revision/SHA-512 verification,
**125 installed tests**, seven background-recovery scenarios and all **six
installed fresh-process scenarios / 171 restarts**. Its consumer was removed.

Empty-timer publisher **51953121863** passed and published **0.0.257**.
Downloaded revision/SHA-512 verification, **134 installed tests**, seven
background-recovery scenarios and **five installed fresh-process scenarios /
127 restarts** pass. Its consumer was removed.

Locale quoting now has an uncommitted implementation. Parsed units suspend on
translation requests, retain locale/domain/noexpand settings and selected
messages, and resume through the existing AST stack. GNU MO table validation,
endianness, charset conversion and locale fallback use bounded work. Translation
reads have before/after boundaries and input/read budgets. Streamed source can
translate a here-document delimiter before the rest of the document arrives.
Native probes additionally established exported LANGUAGE materialization and
original-versus-alias translation behavior inside deferred substitutions.
Those cases now pass through ordinary execution and per-event restoration.
The first full suite passed 9,413 / 9,416; the three failures were obsolete
assertions that locale quoting must reject. Those assertions have been updated.
The final full gate and fresh-process validation remain pending; nothing from
this locale implementation has been committed or published yet.

The final locale full suite passes **9,504 tests**. Build passes; lint/typechecks
are finishing. The 100-scenario fresh-process runner is now running against the
completed build, covering both direct source and streamed source for 50 recorded
native cases. Format is **184**.

A subsequent catalogue-path test exposed lexical removal of `..` across
symlinks. Paths now retain filesystem traversal and raw byte-valued domain/
directory operands; three focused path tests pass, including restored raw
FUSE lookups. Final lint/typechecks and the focused locale suite are rerunning.

All **243 locale tests** now pass, including raw/symlink catalogue paths and a
trap delivered at the translation boundary. A further recorded export test
showed foreground job-control launches must refresh LANGUAGE in the parent;
that has been fixed. Missing commands correctly leave its cached value intact.
Native malformed-catalogue-string probes found a separate follow-up: a
translated unclosed command substitution should fail during expansion after
preceding commands, whereas the new parser currently rejects while reparsing
the unit. `out/durable-gettext-malformed.py` records this case; investigate and
reproduce it against the durable runtime before the follow-up fix.

The final source suite passes **9,516 tests**, and lint plus both typechecks pass.
The completed build passed **100 fresh-process scenarios / 2580 restarts**.
The final build will include the subsequent path/foreground-export corrections;
four added fresh scenarios cover the latter.

The final build passes. All four added command-launch scenarios passed **121
fresh-process restarts**; together with the initial 100 scenarios, local restart
qualification covers **104 scenarios / 2,701 restarts**. Local commit and remote
delivery are next. Published-artifact verification remains outstanding.

Locale quoting local **01ab6e1eea08** reached remote main as
**787640e7ce8d73fe145645fbc5d0bc24ae862b14**. Exact package/plan trees and remote
ancestry were verified; the delivery checkout and patch were removed. CI and
publication are pending. The malformed translated-string discrepancy is now
reproduced against the durable build: it throws before printing `before`;
Bash prints that prefix and exits 1 for the unclosed command substitution.

Locale publisher **51957496734** and root CI **51957496708** passed. Downloaded
artifact verification for expected **0.0.258** is running. The next fix now has
**18 passing tests** after eight initial failures: malformed translated command
substitutions become deferred argument failures, preserving preceding commands
and EXIT traps. Nested substitutions fail at the enclosing word before their
inner commands start, matching native Bash. Snapshots retain the diagnostic in
the existing bad-substitution AST frame. This follow-up is uncommitted, with
format **185**; its wider checks are underway.

Locale **0.0.258** passed its downloaded revision/SHA-512 check, **225 installed
tests** and seven background-recovery scenarios. Its 104 installed fresh-process
scenarios are running in four groups. The deferred-error follow-up has **22
passing direct/restore tests**, including descriptor moves and function listing
after a failed substitution was parsed. Full checks and 22 fresh-process cases
(direct and streamed source) are next.

Locale **0.0.258** completed **104 installed fresh-process scenarios / 2,701
restarts**. Its consumer checkout was removed. The deferred-error follow-up
passes **9,538 source tests**, lint, both typechecks and build. All **22
fresh-process scenarios / 469 restarts** pass against that build, including
streamed source. Format is **185**. Commit and remote delivery are next.

Deferred translation errors local **20f42e4a329f** reached remote main as
**f5f28198f2b6040a9d85823fe067f3cfcaaeb86f**. Root CI **51958833778** passed;
publisher **51958833857** is running.

Native probes confirmed unknown parameter transforms must inspect their binding
at expansion time: an unset scalar produces nothing, a set scalar fails, and
nounset takes precedence. The initial **148 regression cases all failed** at
parse time. The implementation now uses existing parameter AST frames and
transform boundaries, including indirect/array lookup, namerefs and EXIT traps.
Related unset-array indirect transforms and nounset diagnostic names now retain
valid recovery states. Format is **186**. Full-suite initial result was
**9,691 / 9,692**, with one obsolete parser-rejection test; newly accepted
name-prefix suffix cases are being added before final checks. Restart validation
is underway for direct and streamed source. Nothing in this follow-up has been
committed or published.

Deferred errors **0.0.259** published successfully. The downloaded artifact
matched remote main and SHA-512, passed **241 installed tests**, seven
background-recovery scenarios and **22 fresh-process scenarios / 469 restarts**.
The consumer checkout was removed.

Invalid-transform follow-up full checks now pass **9,711 tests**, build, lint
and both typechecks. A selected-input signal test also rejects forged transform
phases and proves unsetting the variable cannot suppress an already selected
failure. Final restart qualification remains in progress.

Final local restart qualification passes **172 scenarios / 4684 fresh-process
restarts**, covering direct, streamed and translated inputs. A raw-byte source
probe also retained the invalid-transform diagnostic through every restore.
The final build, lint/typechecks and **9,711-test** suite pass. Commit and
remote delivery are next.

Invalid transforms local **2220773bd117** reached remote main as
**b6958caa6ba0b5169520f337145373e1d24b503b**. Root CI **51959936794** passed;
publisher **51959936707** is running.

The next native-backed audit extends deferred bad-substitution AST nodes to
closed but invalid parameter names, empty array subscripts, length/operator
combinations and malformed operators. All **40 initial cases failed** during
parsing before the fix. There are now **58 direct/restored cases**, including
ANSI-C decoded invalid names and unselected lazy fallbacks. Obsolete
parser-rejection assertions were replaced with recorded Bash behavior. Format
is **187**; source gates and process-restart qualification are underway.

Invalid-transform **0.0.260** published successfully and passed downloaded
revision/SHA-512 checks, **195 installed tests** and seven background-recovery
scenarios. Its **172 installed restart scenarios** are running. The next
malformed-expansion fix passes **9,773 source tests**, lint and both typechecks.
Its first 58 fresh-process cases passed; the final rebuild and four added
missing-offset cases are next.

All **62 malformed-expansion fresh-process scenarios / 1228 restarts** pass,
including the final missing-offset cases. Build, lint, both typechecks and
**9,773 source tests** pass. Format **187** is ready for commit and delivery.

Malformed expansion local **295e49791f08** reached remote main as
**02cd65073ce25d2c8abe3511937527c35de8285d**. Root CI **51960870028** passed;
publisher **51960870002** is running. Invalid-transform **0.0.260** completed
**172 installed fresh-process scenarios / 4,684 restarts**. Its consumer was
removed after revision/hash, 195 installed tests and seven background scenarios
also passed.

Next validated gap: unclosed array subscripts in parameter expansions currently
throw during parsing, but Bash defers their error until expansion. Native
quoted/unquoted probes show different ownership: a quoted malformed subscript
suppresses earlier substitutions in the same quoted word, while an earlier
argument still expands. A malformed subscript inside a command substitution
fails that child after its earlier commands. Even an unselected default branch
with such a malformed bracket fails during quote extraction. A valid associative
key containing `}` must remain accepted. The new uncommitted
`parameter-unclosed-subscript.test.ts` records these cases; implementation has
not started. Raw native evidence is in `out/durable-unclosed-subscript-native.json`.

The unclosed-subscript TDD gate has **44 cases: 38 failing and 6 passing**.
Do not infer that its runtime failure can simply use the locale-error root-word
unwind: native Bash still runs earlier commands inside an enclosing command
substitution, while a malformed translated substitution has different quote
extraction behavior. Recovery must preserve valid associative keys containing
`}` and parser side tables for nested substitutions/aliases. No runtime or
parser changes for this next gap have been made yet.

Malformed-expansion **0.0.261** published and completed exact downloaded
revision/SHA-512 validation, **257 installed tests**, seven background scenarios
and **62 installed restart scenarios / 1,228 restarts**. Consumer removed.

The unclosed-subscript implementation is now uncommitted at format **188**.
Parser recovery retains the owning command-word depth, so malformed quoted
subscripts suppress same-word effects without suppressing earlier commands in
a nested substitution. Function listing, aliases and valid `}` array keys are
covered. The initial parser implementation passed all **44 focused tests** and
a **9,817-test source suite**. Expanded native tests uncovered input-unit
discard semantics (including here-documents); the implementation now uses the
existing discard unwind, preserving source/eval conditional suppression and
EXIT status. Native here-document failures discard semicolon siblings too,
so the provisional command-only unwind was removed. A forged-snapshot test
reproduced conversion of a fatal transform to a discard; validation now requires
a deferred bad-substitution node in the source or compiled reference.
The current suite contains **82 behavior cases plus that forged-snapshot case**.
Fresh runner: `out/durable-unclosed-subscript-fresh.mjs` (82 direct/streamed
scenarios, format 188), prepared but not run. Final lint/build/full checks are
being completed; do not treat earlier counts as the final verification.

The final unclosed-subscript build and **9,856-test source suite** pass. The
last lint/typecheck process is finishing. All **82 fresh-process scenarios**
are now running against the built format-188 package in ranges 0:21, 21:42,
42:63 and 63:82. The focused scope/validation run passed **246 tests**.
No format-188 commit or remote delivery has been made yet.

Further native-only audit evidence (not yet reproduced against the durable
package): `printf before; a[]=x; printf after` must print `before`, then fail
with `a[]: bad array subscript` and status 1. The same is true with an explicitly
indexed or associative declaration. `a[0]=(value)` also parses successfully in
Bash, then fails with `cannot assign list to array member` after earlier commands.
Both forms are currently listed as parser rejections in `parse.test.ts`; validate
the durable failure with TDD before changing them. Recorded evidence:
`out/durable-array-assignment-syntax-native.json`. Prompt-transform (`@P`) native
exploration is retained separately under `out/durable-prompt-transform-*.json`;
no @P implementation has begun. Those captures preserve CR bytes (they were
re-recorded without Python universal-newline decoding).

All **82 unclosed-subscript fresh-process scenarios / 1968 restarts** pass
against the final build. Lint, both typechecks and **9,856 source tests** pass.
Format **188** is ready for atomic commit and remote delivery.


Unclosed-subscript format **188** was committed locally as `a779abf8bb2a`
and delivered to remote main as `a694e4065a49139327c274f96b205f8c0060c8ff`.
Publisher **51962687935**, root CI **51962687912** and Pages **51962687891**
passed. Downloaded **0.0.262** matched gitHead/SHA-512 and passed **173 installed
tests**, seven background scenarios and **82 fresh-process scenarios / 1,968
restarts**. The consumer was removed after qualification.

Array-assignment format **189** is in final verification. The initial **36-test
TDD run had 30 failures**. Runtime AST frames now retain empty-subscript and
compound-member failures; compound entries warn instead of aborting the input.
Ordinary assignment failures discard the current input unit, with child-scope,
errexit, conditional eval/source and EXIT status rules preserved. Declaration
builtins retain their separate expansion timing. Reference parsing still rejects
empty read/nameref targets. A forged early-error array-kind test failed before
validation was tightened. Signal interruption retains the selected error.

Re-recording the inherited native fixtures corrected one inaccurate expectation:
`a[]=$(command)` expands the RHS before failing; `a[0]=(values)` does not. The
remaining inherited fixtures matched native Bash. Current coverage is **46
behavior fixtures run directly and with restore after each event**, plus signal
and snapshot-validation tests. The latest full source run passed **9,942 tests**
before four additional compound-negative-index fixtures were added; the final
full count is still pending. The **92 direct/streamed fresh-process scenarios**
are prepared in `out/durable-array-assignment-fresh.mjs` and have not yet run.
No format-189 commit or remote delivery has been made.


Format-189 final source gate: **9,950 tests**, lint, both typechecks and build
passed. The fresh-process sweep is in progress. The subsequent quoted-declaration
issue is concretely reproduced against the built package: `declare 'a[0]=one'`
reports an invalid identifier instead of creating the indexed array. Native and
current-runtime evidence covers 27 cases in `out/durable-quoted-declaration-native.json`
and `out/durable-quoted-declaration-audit.jsonl`; no implementation changes for
that issue have been made. Existing `binding-reference` frames can evaluate
compiled member references, and `declaration.ts:expandedElement` parses expanded
operand keys; inspect those before adding new frame types. Quoted `readonly`
operands deliberately reject element names, while `declare`/`typeset`/`local`
accept them. `declare 'a[0]=(one two)'` stores a literal string and warns, rather
than performing a compound assignment. Preserve that distinction.


Format **189** final verification is complete: **9,950 source tests**, lint,
both typechecks, build, and **92 fresh-process scenarios / 2,418 restarts**
passed. The change is ready for atomic commit and remote delivery.


Array-assignment format **189** committed locally as `84a7b4d072e0` and was
verified on remote main at `9dd6a63c6c311e6eacb09da3f5b168316c55190e`.
Publisher **51964578171** and Pages **51964578169** passed. Root run
**51964578212** was cancelled while queued; successor **51965428777** at
`2c314deb59cc370ea23e7f340d15758307d7719c` is pending and needs ancestry/CI
verification. Downloaded **0.0.263** matched gitHead/SHA-512 and passed **182
installed tests** plus seven background scenarios. Its 92 installed restart
scenarios are running in `out/durable-array-assignment-installed-fresh-*.log`.
Consumer remains at `out/durable-array-assignment-artifact` until qualification.

Quoted-declaration format **190** is uncommitted. The original **54-test TDD
run had 52 failures**. Quoted and expanded member operands now reuse the
array-assignment AST frames with a compiled reference retained by their owning
declaration. Source operands retain their earlier expansion behavior. The
extended **112-test focused suite** passes, covering locals/global declarations,
temporary prefixes, array conversions, append, nameref removal, readonly and
integer attributes, warnings, nounset and arithmetic failures, `local -g`,
signals and forged reference/value/operand snapshots. The prior full suite had
**10,004 passing tests** before those extra cases; final full verification is
pending. Lint exposed two narrowing issues, which are fixed but need rechecking.
The new runner `out/durable-quoted-declaration-fresh.mjs` contains **110 direct/
streamed fresh-process scenarios**, prepared but not yet run. The build remains
format 189 until the next build completes.


Array-assignment **0.0.263** completed all **92 installed fresh-process scenarios /
2,418 restarts**; receipt updated and consumer removed. The successor root-CI
revision `2c314deb59cc370ea23e7f340d15758307d7719c` is verified to contain the
array-assignment delivery, but run **51965428777** remains queued.

Quoted-declaration format **190** now passes **10,062 source tests**, lint,
both typechecks and build. The full suite exposed an obsolete expectation of
status 1 for `set -u; a[missing]=bad`; native Bash returns **127** for ordinary,
unquoted-declaration and quoted-declaration forms. The existing test now records
those native statuses. The **110 fresh-process scenarios** are running in
`out/durable-quoted-declaration-fresh-{0,28,56,83}.log` against the format-190
build. No format-190 commit or delivery yet.


Format **190** is ready for delivery: **10,062 source tests**, final lint,
both typechecks, build, and **110 fresh-process scenarios / 2,419 restarts**
passed. Two scratch-runner expectations were accidentally altered by a label
rename (`quoted compound array assignment`); the diagnostic text was corrected
and the affected remaining ranges rerun. No runtime change was needed for that
runner error. All 110 scenario names are unique in the final logs.

Next native research for `${value@P}` is in `out/durable-prompt-stable-native.json`
(28 cases), alongside the earlier prompt-transform evidence. No implementation
or source tests yet. The aggregate runtime's existing prompt transform is only
reference code: it treats `\t` as a tab, while native Bash emits clock time, so
do not copy its semantics wholesale. Prompt failure recovery and promptvars
must be retained in AST frames. Existing command packages resolve virtual user
identity from supplied environment and virtual passwd data; do not reach into
the host OS for prompt identity. Raw byte captures in the new native file use
Python surrogateescape, so encode those expectations as bytes rather than
comparing decoded replacement characters.


Format **190** was delivered from local `79fb85c96b9c` as remote main
`9b51ae7c5d5fa61b329e6d47294ee7c3c6758206`. Publisher **51966413214** and
Pages **51966413092** passed. Downloaded **0.0.264** matches that revision and
SHA-512; **211 installed tests**, seven background recovery scenarios, and
**110 fresh-process scenarios / 2,419 restarts** passed. The consumer was
removed after qualification. Its queued root run **51966413255** was cancelled
by a newer revision; covering root verification remains to be identified.
Earlier covering root **51965428777** passed for the format-189 delivery.

Format **191** is in progress for `${value@P}`. Explicit prompt frames retain
operand progress, decoded source, expansion reference, and saved status.
Prompt sources use their own parser mode and snapshot identity. Expansion
failures unwind to the prompt boundary; nested substitutions finish in their
own scope first. `promptvars` survives snapshots and subshells. New native
fixtures retain raw bytes and expose trailing escapes, three-digit octal,
malformed substitutions, nested failure recovery and directory trimming.
The inherited glob fixture accidentally captured the checkout listing; it
now uses a deterministic unmatched pattern. Implementation and tests remain
uncommitted while identity/time behavior, signals, budgets and malformed
snapshots are checked.


Covering root CI **51966929117** passed at
`ddaad632d3e15d90f75009874d8c1ad18813ea20`; ancestry confirms it contains
the format-190 delivery. Format-191 source validation passed **10,237 tests**,
then **177 focused prompt tests**, final lint/both typechecks and build.
Fresh-process qualification covers **166 direct/streamed scenarios**. Its
first launch raced the still-running build and saw the old format-190 output;
those runs were discarded, the successful build was collected, and all four
partitions relaunched against the verified format-191 output.

Native prompt research also exposed ordinary array-default assignment
re-evaluation: `${a[i++]:=value}` increments twice and writes the second index;
subscript substitutions also run twice. Explicit destination state now retains
both passes. The earlier array-assignment test incorrectly expected one call;
its native-backed expectation is now two. Readonly writes, integer assignment
failures and arithmetic nounset errors remain fatal inside prompts, while
ordinary arithmetic expansion failures return the original decoded text.
Identity reads, clock captures, signals, actual live pause/resume, recursion
ceilings and cumulative input limits are covered. No format-191 delivery yet.


Final format-191 source gate passed **10,241 tests**, lint, both typechecks
and build; the prompt file has **179 tests**. The restart matrix now includes
raw malformed-backtick diagnostics and virtual version escapes: **170 cases**.
One streamed fixture retained `/dev/stdin: command substitution: line 3:`
although diagnostic prefixes are intentionally stripped in recorded fixtures;
the expectation was normalized, its 27 completed partition cases retained,
and remaining cases relaunched. Runtime behavior did not change for that fix.
Further native probes under `out/durable-prompt-followup-native.json` cover
unclosed arithmetic/default operands and nested subscript failures; these
remain the next audit after the current delivery.


Format **191** is ready for delivery: **10,241 source tests**, **179 prompt
tests**, **191 final focused review tests**, lint, both typechecks and build
passed. **170 fresh-process scenarios / 4,900 restarts** passed.
All scenario names are unique. The next native probes are saved separately;
no follow-up implementation is included in this delivery.

Format **191** was delivered from local `3afe587cb3886` as remote main
`5850ab53b483c62e04d7dcafac7114bc83c5868d`. Publisher **51969844284**,
root **51969844415** and Pages **51969844132** passed. Downloaded **0.0.265**
matched its revision and SHA-512; **201 installed tests** and seven background
recovery scenarios passed. Its 170-case installed fresh-process matrix is
still running; retain the consumer until it finishes.

Format **192** corrects malformed prompt operand recovery and array failure
boundaries. Unclosed prompt operands preserve preceding substitutions and
assignments. Subscript warnings pause before diagnostic output; invalid
parameter-default writes remain fatal inside prompts. Array reference
spelling survives restore. Native evidence corrected an older test:
`${#a[0]}` is zero for an initialized array without that element, even under
nounset; a declared-only array fails with status 1. Arithmetic nounset checks
precede evaluating the missing array's index. Stable nested arithmetic prompt
errors retain their recovery diagnostic. Native malformed nested expressions
can also emit changing garbage bytes; those undefined bytes are not copied.

The first complete format-192 gate passed **10,413 tests**. Review then added
three nameref cases and corrected diagnostic slicing to use the original
name length; **178 focused tests** pass. Lint, both typechecks and final build
are running. Fresh-process fixtures now cover **176 direct/streamed cases**.
No format-192 delivery yet.

Final format-192 lint, both typechecks and build passed. The **176-case**
source fresh-process matrix is running against the completed build. The
format-191 artifact matrix remains in progress. Follow-up read-only probes
found eight remaining malformed prompt failures among 22 cases (transforms,
slices, replacements and unmatched double quotes), saved under
`out/durable-prompt-malformed-next-native.json` and its probe result. These
are separate from format 192 and need failing tests before implementation.

Format-191 artifact qualification completed: **170 fresh-process scenarios /
4,900 restarts** passed, alongside its 201 installed tests and seven background
scenarios. The downloaded consumer has been removed. Format-192 source restart
qualification exposed a scratch expectation retaining `/dev/stdin: command
substitution: line 3:`; the recorded-prefix normalization was corrected, its
15 completed cases retained, and the remaining partition restarted. Runtime
code did not change for that correction. Local format-192 commit is
`fde708d4efdd5`; remote delivery awaits the restart matrix.

Format **193** is in progress for the remaining malformed prompt operands.
Its unified unclosed-operand handling covers transforms, slices, replacement
patterns/values and unmatched double quotes, retaining prior effects and
skipping unevaluated malformed operands. The full suite passed **10,483 tests**;
three further raw-byte fixtures passed in the focused **67-test** file.
Do not rebuild dist yet: the format-192 restart matrix uses that completed
runtime. Source is format 193, dist is format 192. Nested invalid shell command
substitutions (`$(if)`) are separately captured in the next native probes;
they are not fixed by this parser change.

Format-193 review expanded the native operator matrix and byte diagnostics:
**131 focused tests** pass. Its maintained build completed with a separate
`--outDir` under `out/durable-prompt-malformed-runtime`, leaving format-192
dist intact. The **134-case** source fresh-process matrix is running against
that separate runtime; final lint/typechecks are running after the test-only
additions. Format-192 source recovery continues independently.

Format-193 final lint and both typechecks passed after the 131-test focused
matrix. Its independent build passed; both version-specific fresh-process
matrices continue. Additional read-only native probes for malformed shell
commands inside prompt substitutions are in
`out/durable-prompt-command-syntax-native.json`. Bash diagnoses the outer
substitution parse and its deferred child separately; prior complete input
lines inside the child can still execute. Preserve that distinction in the
next implementation, including malformed quotes, raw bytes and nested scopes.

Format **192** completed **176 fresh-process scenarios / 4,952 restarts** and
was delivered from `fde708d4efdd5` as verified remote main
`1b32d71927021d56c06b5a13a80f5c5dcda90df5`. Root **51972797461** passed;
publisher **51972797358** and Pages **51972797310** are running. Expected
publication is **0.0.266**; verify its metadata and downloaded bytes when ready.

Format **194** is in progress for malformed shell commands inside prompt
substitutions. Failed outer parsing preserves a deferred child source and its
separate diagnostic. The child can execute preceding complete input lines,
then fail locally. Both phases preserve raw bytes. Suffixes and malformed
fallbacks match native consumption/recovery behavior. A first full gate passed
**10,600 tests**, with **77 focused tests** after added raw-byte and grammar
cases. Lint/typechecks and an initial build passed before the final diagnostic
corrections; rerun their final gates. `dist` is an earlier format-194 build.
Format-193 restart tests use the separate runtime under `out/`, unchanged.
Further native probes show invalid `for` variable names and malformed `[[ ]]`
operands need separate investigation; do not count those cases as passing.

Format **193** completed **134 fresh-process scenarios / 4,305 restarts** and
was delivered from local `61900db5ef060` as verified remote main
`59e0999e30b6235bf0c8a0183dc66135f4c58e34`. Publisher **51973379488** and
Pages **51973379377** are pending behind the preceding delivery; root
**51973379479** is running. Remove only the completed separate source runtime
(done); retain the restart logs until publication qualification. Format-192
publication remains in progress; no installed artifact receipt yet.

Format-194 final lint, both typechecks and build passed after the diagnostic
corrections. Its **80-case** source fresh-process matrix is running against
`packages/safe-bash-core-durable/dist` (format 194). Source validation consists
of the successful **10,600-test** full gate and **77 focused tests** after raw
byte and grammar review. No format-194 commit or delivery yet.

Format-192 publisher **51972797358** and Pages **51972797310** passed.
Downloaded **0.0.266** qualification is running with the new prompt-error tests,
array assignment tests and prompt tests. Format-193 root **51973379479** passed;
its publisher and Pages are active. Format-194 source restart tests continue.
Native loop-variable probes found that invalid `for`/`select` names are runtime
failures: preceding commands run, list substitutions do not, and `set -e` does
not exit for this failure. Evidence is saved in
`out/durable-loop-variable-native.json`; no loop-variable implementation yet.

Format **194** completed **80 fresh-process scenarios / 2,268 restarts**.
Local `0690a2ff91598` was delivered as verified remote main
`2b0f8e0fd3e6c1b057a5de13ea137f6b1e96aa80`. Root **51974046762** passed;
publisher **51974046685** and Pages **51974046688** are running. Expected
release **0.0.268** still needs metadata and downloaded-artifact qualification.

Downloaded **0.0.266** matched its revision/SHA-512 and passed **369 installed
tests** and seven background scenarios. Its 176-case installed restart matrix
is running. Format-193 publisher **51973379488** and Pages **51973379377**
passed; downloaded **0.0.267** qualification is starting.

Format **195** is in progress for invalid `for`/`select` variable names. Parsed
names retain raw bytes and source quoting; runtime rejection precedes list
expansion and preserves preceding commands. The focused native matrix covers
negation, skipped branches, nounset-independent runtime failure, function
calls and prompt substitutions. Rendering no longer converts raw loop-name
bytes to decimal strings. Two old tests incorrectly expected invalid names to
fail parsing; their syntax-only lists were corrected, with runtime coverage
in the new test file. Full lint/tests need final reruns after these changes.

The loop audit independently reproduced missing `ERR` trap support: installing
`trap 'printf err' ERR` currently reports an invalid signal. Its native fixture
and failed test evidence remain in `out/durable-loop-variable-extra-native.json`
and `out/durable-loop-variable-extra-green.log`. This case is excluded from the
loop-name commit scope and must become the next separate runtime change;
invalid loop-variable failures themselves do not invoke ERR traps in Bash.

Format **195** passed **10,669 full tests**, lint, both typechecks and build;
its **22 fresh-process cases / 251 restarts** include invalid names,
skipped conditions, quoting and raw-byte definitions. The separate ERR-trap
matrix is red and remains the next implementation scope.

Downloaded **0.0.266** matched revision/SHA-512 and passed **369 installed tests**,
seven background scenarios and **176 fresh cases / 4952 restarts**. Its consumer
was removed. **0.0.267** and **0.0.268** publishers, root CI and Pages passed;
both downloaded artifacts passed their initial installed tests and background
checks, with fresh-process qualification still pending.

Format **195** local `b7573f1473487` was delivered as remote main
`7ef48a18efe18e9c9fb2c37d0399f5711dea6f83`. Root **51974968890**, publisher
**51974968891** and Pages **51974968844** passed. Downloaded **0.0.269**
qualification is running.

Downloaded **0.0.267** passed **488 installed tests**, seven background scenarios
and **134 fresh cases / 4,305 restarts**. Downloaded **0.0.268** passed
**387 installed tests**, seven background scenarios and **80 fresh cases /
2,268 restarts**. Both revisions/SHA-512 values matched; consumers were removed.

Format **196** implements ERR traps using serializable trap continuations. Native
fixtures cover condition suppression, pipeline/background ownership, nested child
handlers, function inheritance, handler mutation, local options, errexit changes,
return/exit/break/continue and trap listings. Inversion captures errexit at entry;
changing set -e later follows that saved selection. Corrupted failure ownership
was reproduced and rejected before handler execution. Full checks remain pending.

The same native audit confirms DEBUG and RETURN trap support is still absent;
retain `out/durable-err-trap-extra-native.json` rows 6 and 7 for the next separate
implementation. Malformed [[ ]] diagnostic evidence from the prompt-command
scope also remains outstanding. No claim of complete Bash compatibility.

Format **196** passed the final **11,034-test** full gate, lint, both typechecks
and build. Its **184-case** fresh-process source matrix is running against the
format-196 dist tree; preserve that build until both ranges finish. The tests
include completed host-effect counters and handler checkpoints. Delivery can
proceed while this additional recovery qualification continues.

Downloaded **0.0.269** matched revision/SHA-512 and passed **59 installed tests**,
seven background scenarios and **22 fresh cases / 251 restarts**. Its consumer
was removed. Native RETURN-trap fixtures are being recorded for the next scope.

Format **196** local `d25976449e9a0` was delivered as verified remote main
`f757fa45339bcba5696a236913dfa3f412d6bb18`. Source fresh-process testing is
still running; the dist tree must remain format 196. The next RETURN-trap
fixtures cover ordinary and explicit returns, local bindings, sources, nested
functions, handler changes, handler returns and status preservation. Native
unbounded return-in-RETURN recursion is probed with an explicit small counter.

An ERR event-origin follow-up reproduces and fixes dynamic trap-entry and
failed-command completion source identities. It passed **375 focused tests**,
lint, both typechecks, a separate build, and **one fresh case / 22 restarts**.
The original format-196 source matrix still uses its unchanged dist tree.

The ERR event-origin correction `cfc15866512aa` was delivered as verified remote
main `a20c0d1758bddde1f2e19e3427b5f12d240e6f6b`. Root **51976612656** passed;
publisher **51976612628** and Pages **51976612494** are running. Format-196
publisher **51976201644**, root **51976201847** and Pages **51976201629** passed.
Downloaded **0.0.270** matched revision/SHA-512 and passed installed tests and
background scenarios; its full fresh-process qualification still needs to run.

Format **197** adds RETURN handlers and functrace with serializable function and
source return state. Separate saved statuses cover explicit returns and empty
source input. Bounded native fixtures cover return-in-handler recursion and
suppression in nested function calls from handlers. Snapshot validation rejects
mismatched handler/owner statuses; that failure was reproduced before the fix.
Final full checks, build and the 90-case source fresh matrix remain pending.
DEBUG hooks and per-function trace attributes remain separate outstanding work.

Format **196** completed **184 source fresh-process cases / 6475 restarts**.
The normal dist tree can now be rebuilt; format **197** has its own completed
build under `out/durable-return-trap-runtime`. Its **94-case** fresh-process
matrix is running there. **11,222 full tests** and **451 focused source/RETURN
tests** passed, including the separately reproduced incoming-status bug in
streamed sources. Final lint/typechecks are finishing.

Format **197** local `4ce9d216789f1` was delivered as verified remote main
`5ed9c3d2e4663cbd93dc4264a2dd0e062e5cece4`. Root **51977694245** passed;
publisher **51977694061** and Pages **51977694015** are running. Its separate
94-case source matrix continues. Downloaded **0.0.271** matched revision/SHA-512
and passed **375 installed tests**, seven background scenarios and the dynamic
origin case with **22 restarts**; its consumer was removed. Downloaded **0.0.270**
184-case recovery qualification is still running.

Format **198** is in progress for per-function trace attributes. Initial native
fixtures passed 50 direct/restored cases for declaration, inheritance, removal,
redefinition, scope isolation and listings. Further native fixtures cover readonly
functions and combined attribute listings. Ordinary variable trace attributes
are still unsupported; `out/durable-function-trace-extra-native.json` row 5
reproduces that separate gap. Implement variable trace state after this function
attribute scope, then DEBUG hooks. No unsupported case is counted as passing.

Format **198** passed **11,289 full tests**, lint, both typechecks and build.
Its **35-case** fresh-process source matrix is running against the normal dist
(format 198); keep that tree unchanged until it finishes. The 67 focused tests
include invalid trace snapshots and native declaration/filtering semantics.
Ordinary variable trace attributes are the next scope, with 16 native probes
recorded in `out/durable-variable-trace-native.json`; then implement DEBUG hooks.

Format **198** source recovery completed **35 cases / 1,016 fresh-process
restarts**. Local `dc8d4b532f03a` was delivered as remote main
`a0d8651794358a17b2d0dde73c1866c07355abdc`; root **51978271909**, publisher
**51978271912** and Pages **51978271817** passed. Downloaded **0.0.273** matched
revision/SHA-512 and passed installed function-trace, RETURN and declaration
listing tests plus seven background scenarios; its fresh-process matrix is running.

Downloaded **0.0.270** completed **184 cases / 6,475 fresh-process restarts**,
matching source evidence. Its consumer was removed. Format **197** completed
**94 source cases / 4,277 restarts**; its separate runtime was removed. Root,
publisher and Pages passed. Downloaded **0.0.272** matched revision/SHA-512 and
passed installed RETURN/ERR tests and seven background scenarios; the installed
94-case matrix is running.

Format **199** implements variable trace attributes across declarations,
parameter transforms, child environments, local inheritance, temporary prefixes,
global writes and unset/restoration. Native fixtures reproduced trace loss on
hidden global writes, incorrect temporary declarations and truncated array
assignment rendering; direct and restored tests now pass. Snapshot validation
rejects malformed attribute order, duplicates and missing scoped trace metadata.
**11,360 full tests**, lint, both typechecks and build passed. The **35-case**
fresh-process source matrix is running against normal dist (199); keep that tree
unchanged until it completes. DEBUG handlers and BASH_COMMAND are next; native
command-identity evidence is recorded in `out/durable-bash-command-native.json`.

Format **199** local `4b5495031fc5c` was delivered as verified remote main
`4aa5933123fcb61f7aa9576a7cd925e6efd22066`. Root **51979438168** passed;
publisher **51979438115** and Pages **51979438156** are running. Source recovery
completed **35 cases / 772 fresh-process restarts**. Downloaded **0.0.273**
completed **263 installed tests**, seven background scenarios and **35 cases /
1,016 restarts**, matching source evidence. Its consumer was removed.

A further native comparison reproduced `declare -t ref` incorrectly changing a
nameref's own trace attribute instead of its resolved target. `declare -nt ref`
correctly selects the reference itself. The fix selects the resolved binding for
trace changes, with additional scalar, array, global, local and unset-target
fixtures. **521 focused tests** passed. Lint/typechecks and separate build passed;
**15 fresh-process cases** are running against
`out/durable-variable-trace-reference-runtime`. Snapshot format stays **199**.
Native DEBUG scope/status/control probes were recorded for the next work; no
DEBUG implementation has been claimed.

Format **199** nameref follow-up local `111e9ebf9e9b9` was delivered as verified
remote main `9d4f06fc11837e7c0b008f751fd22c4dc59a3a6e`. Root **51979852997**,
publisher **51979853082** and Pages **51979853015** passed. Its **15 cases / 336
fresh-process restarts** passed against the separate source runtime. Downloaded
**0.0.275** qualification is running. Downloaded **0.0.274** matched revision and
SHA-512, passed **138 installed tests**, seven background scenarios and **35
cases / 772 restarts**; its consumer was removed. Downloaded **0.0.272** completed
**553 installed tests**, seven background scenarios and **94 cases / 4,277
restarts**, matching source evidence; its consumer was removed.

Format **200** implements DEBUG handlers using AST frame observations. Hooks run
before expansions, at function entry, loop headers, conditional/arithmetic
commands and case selection. Pipeline simple-stage hooks run in the parent before
launch; lastpipe and background launches retain whether the hook already ran.
Function/source hiding, functrace inheritance, handler replacement, nested
substitution suppression and deferred break/continue transfers are covered by
native fixtures. Observed commands and deferred transfers are checked on restore.
**228 focused tests**, **11,618 full tests**, lint, both typechecks and build pass.
The **114-case** fresh-process matrix is running against normal dist (200); do not
rebuild that tree until it completes. The runner carries redirected file bytes
and borrowed file bindings across processes. BASH_COMMAND and extdebug remain
unimplemented; native BASH_COMMAND evidence is ready for the next scope.

Format **200** local `0657e73e07b83` was delivered as verified remote main
`f8c2a0a80513652ddce7588d2a8f4d2f64673c75`. Root **51981197304** passed;
publisher **51981197197** and Pages **51981197231** are being watched. Source
fresh-process sessions are **33143** (0:57) and **58564** (57:114), pinned to normal
dist **200**. The redirection smoke case passed **33 restarts**. Downloaded
**0.0.275** matched revision/SHA-512 and passed **250 installed tests**, seven
background scenarios and **15 cases / 336 restarts**. Its consumer and separate
source runtime were removed.

BASH_COMMAND is implemented in format **201** with **88 native fixtures**, byte
coverage, malformed snapshot checks and work ceilings (**180 focused tests**).
Each environment retains the observed command; dynamic bindings distinguish the
current spelling from the last read/assigned value inherited by external commands.
Local shadowing, inherited locals, hidden global writes, array conversion and
unset behavior match Bash. Trap bodies and nested substitutions retain the
interrupted command. Command spelling includes canonical nested substitutions,
case/for headers, arithmetic-for expressions and redirections. Rendering consumes
the existing work budget; operation-specific budget tests tighten that budget at
their selected checkpoint. Listings now include BASH_COMMAND.

**11,798 full tests**, lint, both typechecks and a separate build pass. The
**89-case** source fresh-process matrix is running against
`out/durable-bash-command-runtime` (201), in partitions 0:45 and 45:89. Keep that
runtime unchanged while the matrix runs. The package remains unconnected to Safe
Bash. extdebug is the next implementation scope.

DEBUG **0.0.276** publication, root CI and Pages passed. Downloaded revision and
SHA-512 match; **781 installed tests** and seven background scenarios passed.
Source recovery passed **114 cases / 5732 restarts**. The coprocess-without-reader
fixture uses an eight-byte buffer; its four-byte write correctly blocks with a
two-byte pipe. All other streaming fixtures retain their two-byte buffers.
The same artifact matrix is still running in partitions 0:57 and 57:114. Its
consumer must remain until both finish.

Format **201** was committed locally as `9b0f17a6420ca` and verified on remote
main as `5c872676a739c08de60f6b69cacb2e25bfbe17fd`. Root **51982841680** passed;
publisher **51982841632** and Pages **51982841582** remain under observation.
The source recovery matrix passed **89 cases / 2,141 restarts**, including
last-read exported environments and raw command bytes. Downloaded 0.0.277 still
needs qualification after publication.

extdebug TDD is in uncommitted `src/extdebug.test.ts`. The first **30 native
cases / 60 direct-restored tests** all fail on the current implementation; an
additional **27 native cases** now cover conditional skips, redirection omission,
function-entry skips, pipeline/lastpipe/background behavior, sourced return,
eval/subshell boundaries, option changes inside DEBUG, and argument stacks.
Native evidence is in `out/durable-extdebug-native.json`,
`out/durable-extdebug-control-native.json`, and
`out/durable-argument-stack-native.json`. Keep this red suite out of delivery
until the implementation passes it.

Implementation constraints from the native cases:
- Enabling/disabling extdebug also sets/unsets errtrace and functrace. `local -`
  restores those set options but does not restore extdebug itself.
- A nonzero DEBUG result ordinarily skips the observed command with status zero.
  At function entry it returns the handler status. Result two simulates return
  inside functions or source; pipeline-parent handling needs the recorded cases.
  Header skips differ: for skips the item, arithmetic-for skips just the selected
  expression, case/select skip their compound command. Recheck extdebug after the
  handler: enabling or disabling it inside DEBUG affects that same decision.
- BASH_ARGC/BASH_ARGV require lazy initial argument capture even without extdebug.
  The first variable read or declaration initializes both; name enumeration does
  not. Reading first inside an untraced function yields empty arrays and does not
  consume the later root initialization. With extdebug, entry pushes original
  argument counts and reversed values; changing positionals does not alter them.
  A call entered while enabled must pop its stack even if disabled in the body.
  Enabling inside a function initializes from its current arguments without
  inventing an entry/pop for that already-running call.
- Function location output applies to named `declare -F` lookups, retaining the
  definition line (not the body's opening line) and definition source. Ordinary
  all-function and `-Fp` listings keep their existing output.

Downloaded DEBUG **0.0.276** completed its **114-case / 5,732-restart** matrix,
matching source. Receipt `out/durable-debug-trap-receipt.json` includes all checks;
the consumer was removed. BASH_COMMAND **0.0.277** publication, root and Pages
passed; downloaded revision/SHA-512, **413 installed tests** and seven background
scenarios pass. The artifact's **89-case** fresh-process matrix is now running
in partitions 0:45 and 45:89. Its consumer and the format-201 source runtime must
remain until those finish. The expanded extdebug baseline is **114 failures**
(57 native cases), with no extdebug implementation changes yet.

BASH_COMMAND **0.0.277** is fully qualified: downloaded source revision and
SHA-512 match; **413 installed tests**, seven background scenarios and **89 cases
/ 2,141 fresh-process restarts** match source. Receipt:
`out/durable-bash-command-receipt.json`. Its consumer and separate runtime were
removed. Normal package dist remains format 200 and is no longer in use by a
running matrix.

Extdebug now uses snapshot format **202**. DEBUG handler results are applied
after `trap-leave`: nonzero results skip unexpanded commands, and result 2
unwinds function/source frames. Pipeline-stage skips release endpoints;
cancellation now closes unstarted endpoints before waiting for producers. A
two-byte-buffer regression reproduced a deadlock before that fix, and direct
and every-boundary-restored streaming cases now pass with no leaked tasks,
pipes, or retained endpoints.

`BASH_ARGC`/`BASH_ARGV` retain lazy capture and call/source stack entries.
Source without explicit arguments records its filename, even without extdebug.
Native probes cover root/function first reads, raw bytes, nested option changes,
shift/set, source returns, and initialization inside an untraced sourced call.
Frame counts and lazy metadata are validated. A rebased source frame records
Bash's changed pop count when enabling extdebug initializes arguments above an
existing source entry. Named `declare -F` reports definition line/source.
Diagnostic labels and functrace/errtrace restoration survive child scopes.

Local checks: **12,014 full tests**, plus the two subsequently added live-pause
and malformed-DEBUG-return tests. Lint, both typechecks, and build pass, with
lint/typechecks repeated successfully after the final tests. Source qualification
passed **102 cases / 4,667 fresh-process restarts**, checking format 202, retained
budgets, invocation counts and final task/pipe cleanup.

Local commit `cbec5ed8926f5fe89c7b66061ff982805f73c962` is verified on remote
main as `8aab663b1c4fd914be11861279a1e2287e54de08`. Root CI **51987415058**
succeeded; package publisher **51987414986** and Pages **51987415046** succeeded.
Published **0.0.278** matches the source revision and SHA-512, and passed **902
installed tests** plus seven background recovery scenarios. The same 102-case
restart matrix is running against the downloaded artifact. The runner is
`out/durable-extdebug-fresh.mjs`. No existing Safe Bash consumer was connected.

The next validated gap is `BASH_ARGV0`: eight of eleven initial native cases
mismatched the durable interpreter. Uncommitted format **203** now treats argv0
as per-environment byte-preserving state and gives BASH_ARGV0 its dynamic binding.
Assignments update `$0`; ordinary local shadows and array conversion detach the
binding, while explicit inherited locals retain it. Child scopes restore the
parent name. Dynamic assignment ignores append/integer conversion as Bash does.
Getopts destinations use the normal variable write hooks, and scan frames retain
the diagnostic name selected before a later signal changes `$0`.

Current coverage: **39 native cases** run both directly and restored, plus live
signal-diagnostic and malformed-snapshot tests (**80 focused tests**).
Getopts-focused regressions passed **233 tests** before the final malformed-state
test was added. All **12,096 full tests**, lint, both typechecks and build pass. A full run caught
getopts incorrectly refreshing GLOBIGNORE after routing destination writes through
the normal hooks; this was fixed while preserving dynamic-variable updates.
The focused getopts/GLOBIGNORE regressions passed **320 tests**. The **41-case / 888-restart**
fresh-process matrix passed at `out/durable-argv0-fresh.mjs`; normal dist is
format 203. Those two partitions are finished.
This is the local BASH_ARGV0 delivery candidate; remote delivery and publication
are pending. Keep the goal active through
2026-12-28 04:51:24 UTC; the package remains separate from Safe Bash.


BASH_ARGV0 local commit `c087fea1ec4724ef21e78c5811499497d4a23efb` is
verified on remote main as `bcd32293699e43205ff4f76cefba6025aed97197`.
Package CI **51988628738**, publisher **51988628796**, and Pages **51988628702**
succeeded. Downloaded **0.0.279** matches its source revision and SHA-512;
**494 installed tests**, seven background recovery scenarios, and the
**41-case / 888-restart** matrix passed. Extdebug **0.0.278** also completed
its downloaded **102-case / 4,667-restart** matrix. Both consumers were removed.
Receipts are `out/durable-argv0-receipt.json` and
`out/durable-extdebug-receipt.json`.

RANDOM is the next reproduced gap. The uncommitted implementation uses format
**204** and keeps generator state per environment, including the previous draw
so Bash's repeated-value rejection survives recovery. Dynamic bindings retain
their cached value and integer attribute. Seed parsing, lookup counts, scalar
array syntax, local/global bindings, namerefs, temporary prefixes, child
isolation, and invalid bytes have recorded native regressions. Signal tests
interrupt parameter transformation after the original value is sampled.
Malformed generator/binding snapshots reject before execution. Child tests
cover substitutions, subshells, background jobs and streaming pipelines with
two-byte buffers. Source qualification is still running; this change has not
been committed or published. Keep the goal active through
**2026-12-28 04:51:24 UTC**; Safe Bash remains unconnected.


RANDOM's **104-case / 2587-restart** source matrix passed, including format,
budget retention, and final task/pipe cleanup checks. **221 focused tests** and
all **12,317 package tests** pass; lint and both typechecks pass. Host-command
coverage additionally verifies that exported RANDOM uses its cached value and
an unread imported binding remains absent from the command environment. The final build also passed four host-command scenarios with **90 process
restarts**, one invocation each, and explicit in-flight recovery. Total local
coverage is **108 cases / 2,677 restarts**. Remote delivery and publication remain
to be verified.


RANDOM local commit `e062ca091aeb1` is verified on remote main as
`90de525fab6b2ccd33bed9abfefd8492ad0e4c0c`. Root CI **51992149179**
succeeded; publisher **51992149268** and Pages **51992149123** are running.
The downloaded artifact still needs verification after publication.

A follow-up reproduced eight integer-attribute failures among twelve native
cases. Reading a dynamic RANDOM binding restores its integer attribute; local
inheritance and array conversion previously lost that restoration. The
uncommitted eleven-line fix preserves it during local creation, declarations,
read-array conversion, indexed assignments and printf destinations. All **245
focused tests** and **12,341 full tests** pass, and build passes. Lint and both typechecks pass. The **12-case / 315-restart** fresh-process
matrix passed with retained budgets and no final task/pipe resources. No new snapshot format
is required; this corrects the existing format-204 transitions.


RANDOM **0.0.280** completed all checks: root CI **51992149179**, publisher
**51992149268** and Pages **51992149123** succeeded. The downloaded artifact
matched its source revision and SHA-512, passed **708 installed tests**, seven
background recovery scenarios, and **108 cases / 2,677 fresh-process restarts**.
The temporary consumer was removed.

The integer-attribute follow-up is local commit `90f8ec70eb6ff`, verified on
remote main as `8586a53c0bd0261367e2166976ee885e120f86ed`. Root CI
**51992746430**, publisher **51992746423**, and Pages **51992746365** succeeded.
Downloaded **0.0.281** matched its revision/hash, passed **531 installed tests**,
seven background recovery scenarios and **12 cases / 315 restarts**. That
consumer was also removed. Receipts remain in `out/`.

SRANDOM is now under implementation, using checkpoint format **205**. It draws
unsigned 32-bit entropy from host crypto; assignments cache values without
seeding it. Its ordinary assignment hook preserves automatic export, unlike
RANDOM's seed hook. Shared dynamic lookup handling preserves cached values,
integer restoration, byte-valued assignments, local shadows, hidden globals,
and child-shell isolation. An unset inherited local still invokes its dynamic
getter while retaining an unset value; native RANDOM probes also reproduced
and now cover its previously missing lookup/attribute transitions.
**389 focused tests** and **12,444 full-suite tests** passed. Eight additional
raw-byte export and scalar/array/slice signal cases passed afterward; all **99
SRANDOM tests** pass. Lint, both typechecks and build pass. The **61-case**
fresh-process matrix is running. No Safe Bash consumer is connected. Continue through
**2026-12-28 04:51:24 UTC**.


SRANDOM source qualification passed **61 cases / 4,264 process restarts**, with
all eight host commands invoked once and recovered explicitly. Local commit
`a3e22d4fbe90a` is verified on remote main as
`9cb857f0fb5f00004f4422f317a77ba5a965d0ce`. Root CI **51995486983** succeeded;
publisher **51995486842** and Pages **51995486797** are running. Downloaded
artifact verification is pending.

The next reproduced gap is SECONDS. Format **206** now captures a per-environment
wall-clock origin and assigned signed-64-bit offset. Time spent paused counts
as elapsed wall time. Scalar/array/local binding transitions reuse dynamic
lookup rules; imported SECONDS initializes the timer. Native probes distinguish
direct assignment callbacks from declaration/arithmetic evaluation and cached
append/export values. Child shells retain independent timer state, and a signal
cannot replace an already sampled expansion operand. Parameter-default writes
to invisible inherited SECONDS/RANDOM locals retain invisibility, unlike SRANDOM's
ordinary assignment. The initial native suite had **50 failures / 78 tests**;
current **453 focused tests** passed before additional timed child/export cases,
and all **123 SECONDS tests** now pass. All **12,577 full-suite tests**, lint, both typechecks and build pass.
The **68-case / 2,126-restart** fresh-process qualification passed,
including one host invocation and its explicit in-flight recovery. Keep the goal active through
**2026-12-28 04:51:24 UTC**.


SRANDOM **0.0.282** publication and Pages succeeded. Its downloaded tarball
matches source revision `9cb857f0fb5f00004f4422f317a77ba5a965d0ce` and SHA-512;
**642 installed tests** and seven background recovery scenarios passed.
The downloaded 61-case restart sweep is still running. Do not delete
`out/durable-srandom-artifact` until its four partitions finish.


SRANDOM **0.0.282** completed its downloaded **61-case / 4,264-restart** sweep,
with eight invocations and eight explicit recoveries. Its temporary consumer was
removed; the receipt is `out/durable-srandom-receipt.json`.

SECONDS local commit `5cbddbc05a2db29e6352e4aaa02d69a27f8d646b` is verified
on remote main as `c404e67a1310dbaf68d9ccf195648e4547d6af76`. Root CI
**51996690041** and Pages **51996690016** succeeded; publisher **51996690102**
is running. Verify its actual published version and downloaded artifact before
recording release completion. Its source runner is `out/durable-seconds-fresh.mjs`.

Epoch variables are under implementation in format **207**. EPOCHSECONDS uses
Date.now; EPOCHREALTIME uses performance.timeOrigin plus performance.now, splitting
whole origin milliseconds before adding the fractional elapsed time to avoid
rounding up a microsecond. Eight precision tests reproduced that bug before the
split calculation. Both bindings ignore assignments, retain cached exports,
respect ordinary integer attributes, preserve inherited-local invisibility,
and isolate child caches. The initial native attribute/shadow matrix had twelve
failures; all **83 epoch tests** now pass, including scalar/array/slice signal
interruptions, child/hidden-global export isolation and malformed snapshots.
Full checks and source qualification are underway. Keep the goal active through
**2026-12-28 04:51:24 UTC**; Safe Bash remains unconnected.


Epoch source qualification passed **44 cases / 855 fresh-process restarts**,
including four command invocations and four explicit recoveries. All **12,660
package tests**, lint, both typechecks and build pass. Downloaded SECONDS
**0.0.283** matches its source revision and SHA-512; **743 installed tests** and
seven background recovery scenarios passed. Its 68-case restart sweep is still
running; retain `out/durable-seconds-artifact` until all partitions finish.


Epoch local commit `73b6ef87a748f` is verified on remote main as
`9ecb3820c84476e31a417a53c0bb39cf74725909`. Root CI **51997887681**, publisher
**51997887682** and Pages **51997887576** succeeded. Downloaded **0.0.284**
matches its revision and SHA-512 and passed its installed tests and seven
background recovery scenarios. Its 44-case downloaded restart sweep is running.
SECONDS **0.0.283** completed all **68 cases / 2,126 restarts**; its consumer
was removed.

The next reproduced gap is invalid dynamic nameref expansion. A dynamic binding
can retain `-n` while producing a numeric or decimal target. Previously the
core treated numeric names as positional parameters and could not restore the
selection. Format **208** retains the invalid-target decision, including a
signal that rebinds the variable before diagnostic delivery. Plain expansion,
indirection, length, nounset, array syntax and child scopes have separate Bash
behaviors. The initial 60-case test run had **43 failures**; all **133 focused
tests** now pass. Full tests, lint/typechecks, build and process restarts are
being checked.

The same audit also reproduced a separate existing gap for valid namerefs:
indirect transforms/operators currently return the raw target without applying
the transform (`x=value; declare -n r=x; printf %s "${!r@Q}"` should quote `x`).
Handle that as the next atomic change after the dynamic-invalid fix is delivered.
Declaration case attributes (`declare -l` / `-u`) remain unsupported and are
another concrete follow-up. Keep the goal active through **2026-12-28 04:51:24 UTC**.


Epoch **0.0.284** completed downloaded verification: **670 installed tests**,
seven background recovery scenarios, and **44 cases / 855 fresh-process
restarts**, with four invocations and four explicit recoveries. Its temporary
consumer was removed. The invalid-nameref change passes **12,793 package tests**,
lint, both typechecks and build. Its 66-case source restart matrix is running.


Invalid dynamic namerefs passed **66 cases / 1,561 fresh-process restarts**.
Local commit `2ed2ad2c11b90` is verified on remote main as
`bec91dec90d661c0097c66adf835989acc299431`. Root CI **51999291419** passed;
publisher **51999291437** and Pages **51999291363** are running. Downloaded
artifact verification remains pending.

Indirect nameref operators are now under implementation. The first recorded
171-case matrix failed **227 of 342 tests**. The runtime now routes selected
nameref values through the existing operator frames, preserving scalar names,
array element selections, declaration attributes and expansion boundaries.
Native matrices additionally cover vector joins, empty elements, quoted and
unquoted values, custom IFS, and assignment context. The **833 focused checks**
pass, including handler mutation after operand selection. Full tests, lint,
typechecks and build are running; the fresh-process runner contains 350 cases.
No new snapshot fields are needed beyond format 208.


Indirect nameref operators pass **13,493 full-suite tests**, lint, both
typechecks and build. The 350-case source sweep is running in four partitions.
A follow-up audit has recorded invalid dynamic nameref writes in
`out/durable-dynamic-nameref-writes-native.json`; assignments should unwind,
while read/printf/export/declaration/mapfile/getopts have builtin-specific
diagnostics and continue. The current binding resolver still throws an
internal error for those targets. Validate with failing tests before fixing.


Invalid dynamic nameref **0.0.285** completed publication and Pages. Its
downloaded artifact matches source `bec91dec90d661c0097c66adf835989acc299431`
and SHA-512, passed installed tests and seven background recovery scenarios,
and completed **66 cases / 1,561 process restarts**. Its consumer was removed.

Indirect operators are local commit `b9fb3c71fd363`; do not deliver until its
350-case source sweep finishes. Its built output is still used by that sweep;
do not rebuild while those four partitions are running.

Invalid dynamic nameref writes are under implementation. Native tests reproduced
**18 failures / 22 initial tests**, mostly internal `Invalid nameref target`
exceptions. Binding errors now retain builtin-specific diagnostics and statuses;
for-loop nameref assignments bypass integer conversion unless resolving a
self-reference to an outer binding. Expanded tests cover multiple operands,
printf `%n`, array declarations, substitutions, subshells, background jobs,
pipefail and stderr through two-byte pipelines. A rejected typed array
declaration must retain its type for child status 4 and pass snapshot
validation. Source changes and tests are uncommitted; full validation is pending.


Indirect nameref operators passed **350 cases / 9,853 fresh-process restarts**.
Local commit `b9fb3c71fd363` is verified on remote main as
`226e879d341188d45656d7e57834dc91951caa1b`. Root CI **52001264161**
passed; publisher **52001264152** and Pages **52001264100** are running.

Invalid dynamic nameref writes pass **13,642 full-suite tests** and build.
Snapshot format **209** retains rejected typed array declarations and their
child exit status. Focused tests reject tampered scope/type state. The source
fresh-process sweep contains 74 cases and is running; lint/typechecks are
finishing. The changes remain uncommitted. The next declaration case-attribute
audit has 72 native recordings in `out/durable-case-attributes-native.json`.

Invalid dynamic nameref writes also pass lint and both typechecks. Its 74-case
source sweep is still running against the built format-209 output; do not
rebuild until it completes. The declaration case-attribute baseline reproduced
**144 failures / 144 tests**, all unsupported-attribute errors.


Invalid dynamic nameref writes passed **74 cases / 2,515 fresh-process restarts**.
Local commit `f181bd64afe5b` is verified on remote main as
`c5d6faa5107720ddd81ed32e5c69293d1ae8e706`. Root CI **52001954869**
passed; publication **52001954877** and Pages **52001954742** are finishing.
Indirect operators **0.0.286** completed all CI/publication/Pages checks. Its
downloaded artifact matches the source and SHA-512, passed selected installed
tests and seven background scenarios; its 350-case installed sweep is running.

Declaration case attributes are implemented, still uncommitted. The initial
144-case test run failed before implementation. Expanded native comparisons
cover variables/arrays, lowercase/uppercase clearing and combinations, function
metadata, local/global attributes, temporary bindings, namerefs, defaults,
Unicode and raw bytes. A new scope matrix exposed four non-restored cases where
child scopes shared the case-attribute map; mutation now replaces the map.
Default assignment expansion returns the converted stored value. **404 focused
checks** pass, including signal interruption, malformed snapshots and budgets.
The last broader run passed 13,986 tests before the final default-result fix;
fresh full validation and the 201-case source sweep are next. Format **210**.

Case-attribute checks expanded to **432 focused tests**. Temporary declaration
flags no longer alter persistent bindings; prefix assignments skip persistent
case conversion, while explicit printf destinations still use it. The source
fresh-process runner now has **215 cases**. Current source needs its final full
checks/build before that sweep.

The prefix audit separately reproduced readonly propagation: `x=old; x=new
readonly x; declare -p x` should retain `new` and export/readonly flags. Existing
code retains `old`. Integer and array variants must retain their attributes and
apply ordinary assignment conversion. `declare -r` behaves the same. Native
case variants are in `out/durable-case-prefix-native.json`; address this as the
next atomic fix after committing case attributes.

Write errors **0.0.287** completed CI/publication/Pages. Its downloaded artifact
matches source/hash and passes installed tests and seven background recovery
scenarios; its 74-case installed sweep runs in two partitions.

Case attributes pass **14,074 full-suite tests**, lint, both typechecks and build.
The **215-case source sweep** is running in four partitions; do not rebuild
while it uses `dist`. The readonly/export declaration prefix baseline now has
48 recorded cases and **76 failures / 96 tests**. Its regression file is
uncommitted and excluded from the case-attribute commit.

Case attributes are local commit `6265f5e81f387` and passed **215 source cases /
4,241 fresh-process restarts**. Delivery is running. Indirect operators 0.0.286
passed **350 installed cases / 9,853 restarts**; invalid writes 0.0.287 passed
**74 installed cases / 2,515 restarts**. Both consumers are now removed.

Readonly/export prefix retention now passes **967 focused tests**. Bash copies
some retained temporary values twice; the new declaration `retaining` cursor
stores the prepared value and remaining writes (format **211**). Raw string
append happens before persistent integer evaluation, and `readonly` has a
separate append rule. Repeated readonly operands preserve their diagnostic
without changing the builtin status. Native Bash 5.2 crashes or exposes stale
memory for some typed temporary array declarations; eight `nativeFailure`
fixtures explicitly require deterministic retention of element zero and the
other elements instead. Full validation and recovery sweeps remain pending.

Case attributes are verified on remote main as
`2dc6d6962eb5d695fbaca114e72ff5c63ae64895`. Root CI **52004073705**,
publisher **52004073817** and Pages **52004073676** are running.
Readonly prefix recovery tests now cover the separate arithmetic passes, a
handler changing the counter, a handler protecting the destination, forged
retention cursors and preserved budgets. Focused checks pass; full checks and
the **100-case fresh-process sweep** are next.

Prefix retention passes **14,275 full-suite tests**, lint, both typechecks and
build. Its **100-case source sweep** is running against format-211 `dist`; do
not rebuild until those four partitions finish. An older readonly interruption
assertion now expects the required diagnostic while keeping status zero.

A new native audit confirms the undocumented `declare -c` attribute: it
capitalizes the first character and lowercases the rest of the value. Combining
`-c` with `-l` or `-u` clears the case attributes, as with `-lu`. Initial
recordings are in `out/durable-capcase-native.json`; add failing tests before
extending the existing case state. Invalid declaration options also still throw
an internal Unsupported-attribute SyntaxError instead of Bash diagnostics;
readonly accepts `-n` but rejects `-x`/`-i`, and local outside a function reports
its scope error before examining invalid options. Keep this follow-up explicit.

Prefix retention is local commit `37838476a2719` and passed **100 source cases /
1,955 fresh-process restarts**. Delivery is running. Capitalization (`-c`)
reproduced **142 failures / 142 tests** before implementation and now passes
**574 focused checks** with existing lower/upper case tests. The same case state
and bounded conversion handle first-character capitalization, Unicode/raw bytes,
clearing/combinations, arrays, locals/globals, functions, temporary declarations
and namerefs. Snapshot format **212**. A capitalization-to-uppercase signal
case was added; full checks and the **72-case source sweep** are next.

Capitalization passes **14,419 full-suite tests**, lint, both typechecks and
build. Its **72-case source sweep** is running against format-212 `dist`; do not
rebuild until it completes. The declaration-option regression is a separate
uncommitted file, with **72 failures / 100 tests** before implementation.

Case attributes **0.0.288** completed CI/publication/Pages. Its downloaded
artifact matches source/hash, passes installed tests and seven background
scenarios; its 215-case installed sweep is running. Prefix retention is verified
on remote main as `b6e5e18818847438d879e9379280920326a9458c`; root CI
**52004995600**, publisher **52004995608**, Pages **52004995436** are running.


Capitalization passed **72 cases / 1,313 fresh-process restarts** and is verified
on remote main as `270d408307b0be8cf0de6df70824aa5aee34967f`. Root CI
**52005743620** passed; publisher **52005743546** and Pages **52005743596** run.
Case attributes **0.0.288** passed **215 installed cases / 4,241 restarts**; its
consumer was removed. Prefix retention **0.0.289** completed CI/publication/Pages,
and its downloaded artifact matches source/hash and passed installed tests and
seven background scenarios. Its 100-case installed recovery sweep is running.

Declaration options initially reproduced **72 failures / 100 tests**. Invalid
options now retain their first invalid byte, usage and status; local scope errors
take precedence. Closed stderr is ignored, function attribute conflicts return
status 1, and local function listing/mutations follow the declaration frames.
Format **213** validates rejected function attributes as completed failures.
Focused native recordings cover pipes, traps, byte arguments, mixed flags,
local/function modes and no-operand listings. Full checks/recovery remain pending.

A separate native audit found `declare/local -aA` and `-Aa` must retain an
associative declaration but reject conversion to indexed with status 1. The four
recorded cases are kept in `out/durable-declaration-array-options.test.ts` for the
next atomic fix; they are not part of the declaration-option change.

Declaration options pass **14,739 full-suite tests** and build. The **159-case
source sweep** is running against format-213 `dist`; do not rebuild until it
finishes. Lint/typechecks are finishing after correcting the version literal.
The native mixed-array audit also found Bash 5.2 crashes when both flags convert
an existing scalar; preserve a deterministic safe outcome and explicitly mark
those crash fixtures instead of treating native memory corruption as a spec.


Declaration options pass lint, both typechecks and **159 source cases / 2,850
fresh-process restarts**. Local commit `a7aad5e86d8be` is being delivered.
Prefix retention **0.0.289** passed **100 installed cases / 1,955 restarts**; its
consumer was removed. Capitalization **0.0.290** completed all CI/publication/Pages
and its downloaded artifact matches source/hash and passes installed tests plus
seven background recovery scenarios. Its 72-case installed sweep is running.

Mixed array declarations reproduced failures before implementation. Format
**214** retains the independent indexed flag and associative type selection.
Normal defined native outcomes and explicit deterministic alternatives for native
SIGSEGV cases pass **548 focused checks** with the option-error tests. Native
nameref cases also crash when the corrupted target is inspected; the durable
core retains its old value in a valid associative array and returns a diagnostic.
Further scopes, signal recovery, snapshot validation and full checks are pending.

Declaration options are verified on remote main as
`4abfe74b6e55d7498f146a98ee923126a8a316c3`; publisher **52006995922**,
root CI **52006996005**, Pages **52006995897** are running.
Capitalization **0.0.290** passed **72 installed cases / 1,313 process restarts**;
its consumer was removed.

Mixed array declarations passed **15,057 full-suite tests**, then **1,051 focused
checks** after correcting the readonly append diagnostic. Three additional
snapshot/signal recovery tests pass. Lint, both typechecks and build pass. The
**162-case fresh-process source sweep** is running against format-214 dist; do
not rebuild until it finishes. Native readonly scalar declarations prefer indexed
arrays when both flags are given; compound assignment expansion selects associative
arrays and remains committed before the builtin runs. Snapshot selection retains
both independent flags and rejects forged choices.


Mixed array recovery review exposed a selected-error bug: a handler could change
the variable type after `before-array-error`, changing the later diagnostic.
A failing recovery test now retains the original conversion type in the array
frame, including tamper checks. Final source passes **15,065 full-suite tests**,
lint and both typechecks. The earlier 162-case sweep uses pre-fix dist; final
build and a **163-case** sweep including this interruption are required.

Declaration options **0.0.291** completed publisher and Pages. Its downloaded
artifact matches source/hash and passes installed tests and seven background
scenarios; the 159-case installed sweep is running. Root CI **52006996005** is
still pending with no jobs allocated.

Next: declaration help reproduced **27 failures / 40 tests**. `declare/typeset`
and `local` should emit help on stdout and return 2; `local --help` bypasses the
function-scope check only when it is the first argument. Later help is scanned
only after earlier valid flags and before operands. The separate regression file
is in `out/durable-declaration-help.test.ts` until the array fix is committed.

Final mixed-array build passes and the **163-case source sweep** is running in
three partitions against final format-214 dist. Keep that dist unchanged until
the sweep ends. Source, tests, README and plan are ready for the atomic array
commit; the separate declaration-help baseline remains outside its scope.


Mixed-array changes are local commit `040ed650d81f3`; wait for the final 163-case
source sweep before delivery. Declaration-help changes pass **15,114 full-suite
tests** and **49 focused help checks**, including byte-for-byte equivalence of
restored and uninterrupted help pipelines. Lint/typechecks are finishing. Keep
dist unchanged while the mixed-array final sweep uses it. The help fresh runner
has 17 cases, including bounded pipelines and compound side effects.

Root CI **52006996005** was cancelled before allocating jobs; the declaration-
option publisher and Pages succeeded. Its installed 159-case sweep is running.
A native export-option audit is underway as the next separate fix: invalid
combined flags currently print the whole argument and omit usage, and --help
is treated as an error. Validate the new test before changing export handling.

Declaration-help lint and both typechecks pass. Export options reproduced
**28 failures / 32 tests**; the regression is saved as
`out/durable-export-options.test.ts` for the next atomic change.

Mixed array decisions passed the final **163 source cases / 3,707 fresh-process
restarts**. Delivery of local `040ed650d81f3` is running. The declaration-help
build now runs; its source sweep can start after build completion.

Mixed array decisions are verified on remote main as
`3c44a83d3c280c0c125c75bd99e56828e282c12a`. Declaration options **0.0.291**
passed **159 installed cases / 2,850 restarts**; its consumer was removed.
Declaration-help build passes. Its **17-case source sweep** now runs against
format-214 dist, with full help bodies drained through two-byte pipes. Do not
rebuild while that sweep uses dist. Help source/tests/docs are ready to commit.

Declaration help is local commit `a0e66f656173a`; its 17-case source sweep is
running against dist. Keep dist unchanged while those processes run. Mixed-array
publisher **52008923638**, root CI **52008923697**, Pages **52008923558** run.

Export options now pass **95 focused checks**, after the 28/32 failing baseline.
Scanning retains the first invalid byte and usage; --help writes stdout and
returns status 2, with closed-descriptor behavior and two-byte streaming recovery.
Source changes, the export regression, and extended help tests remain uncommitted.
Full checks and fresh-process qualification are pending. Format stays **214**.

Export options pass **15,155 full-suite tests**, lint and both typechecks. Build
and the 17-case fresh-process sweep wait for the declaration-help sweep to finish
using dist. Source remains uncommitted.

Next native audit reproduced **12 failures / 12 tests** for `export x=(...)`.
Current parser excludes export from its declaration operand list and rejects the
syntax. After parser admission, scope selection must use visible bindings for
export, including functions; new array exports must not become automatic locals.
The separate regression is `out/durable-export-compound.test.ts`; recorded native
results are `out/durable-export-compound-native.json`. Do not include this failing
file in the option/help commit.

Mixed-array publisher **52008923638** completed successfully as **0.0.292**;
downloaded-artifact verification is running against remote source
`3c44a83d3c280c0c125c75bd99e56828e282c12a`. Pages **52008923558** is finishing
and root CI **52008923697** is still pending. The export-compound native matrix
has been expanded to 48 recordings in `out/durable-export-compound-recorded.json`
and its saved test; parser admission and correct scope both need implementation
after the export option fix.

Declaration help passed **17 source cases / 3,914 fresh-process restarts**.
Delivery of local `a0e66f656173a` is running. Export-options build now runs; its
17-case source sweep can start once build passes.

Declaration help is verified on remote main as
`7fd1241f84dd3f65e622f79c978f42b582ec94a0`. Mixed arrays **0.0.292** passed
downloaded-artifact source/hash validation, installed tests and seven background
scenarios; its 163-case installed recovery sweep is running.
Export-options build passes and its **17-case source sweep** is running against
format-214 dist. Keep dist unchanged until those processes finish. The export
option/help source, tests, README and plan are ready for their atomic commit.


Export options passed **17 source cases / 641 fresh-process restarts** and local
`726d1797f507a` is verified on remote main as
`f55d5c72f38e61bb784fcefd89cb1540bb8ff5ba`. Its publisher **52010261237**
is running; root CI **52010261258** passed. Declaration help published **0.0.293**
and passed downloaded-artifact hash/source, installed tests and seven background
recovery scenarios; its 17-case installed sweep is running. Both its root CI and
Pages succeeded. Mixed-array **0.0.292** passed **163 installed cases / 3,707
restarts**, and its consumer was removed. Its Pages passed; root CI was cancelled.

Compound exports now parse, retain visible scope inside functions, and preserve
array values through restore. The initial parser baseline failed 12/12 checks;
the array-flag matrix failed 92/174 before implementation. Listing filters then
failed 20/20 added checks and are fixed. Current 97 recorded scenarios plus
four scope/tamper/signal checks pass **198 tests**. Native Bash 5.2 associative
append inside functions emits varying heap bytes across identical executions;
three fixtures explicitly preserve the associative type instead. Export `-a`
and `-A` flags select scalar types, compound expansion types, and listing filters
independently; saved flags are validated from argv. Working snapshot format **215**.
Final full checks, build and fresh-process qualification are pending.


Compound export final full suite passed **15,353 tests**; two additional pipeline
and substitution fixtures passed focused checks (**202 total** including recovery).
Build passed. The **100-case fresh-process source sweep** is running against
format-215 dist. Keep dist unchanged while those runs are active. Final lint
and both typechecks are still running. Export-options Pages passed.

Compound export lint and both typechecks passed. Source recovery sweep is running.


Compound exports passed **100 source cases / 2404 fresh-process restarts**.
Local `f7d515512c84b` is being delivered. Export-options published **0.0.294**
and passed downloaded-artifact source/hash checks, installed tests and seven
background recovery scenarios. Its 17-case installed sweep is running.

The next export reference audit reproduced **160 failures / 180 checks**. Bare
exports were evaluating subscripts and creating bindings; assignments marked
whole arrays for export and appended from element zero. Explicit array flags
need to establish the target type before evaluating an element reference;
readonly and incompatible conversion errors must skip those side effects.
These now pass 180 native-recorded checks; adding scope/signal and snapshot
validation gives **385 passing focused checks** including compound exports.
A forged bare operand was accepted with an assigning reference frame; a failing
recovery test now rejects it. Working snapshot format **216**. Final package
checks and fresh-process recovery are pending.


Compound exports verified on remote main as
`06e978e1b43d214b9281903f2693b9b0c38025d8`; publisher **52011794530**,
root CI **52011794612**, Pages **52011794483** run. Export-options **0.0.294**
passed **17 installed cases / 641 restarts** and its consumer was removed.

Export reference full suite passed **15,540 tests**. Additional integer/streaming
fixtures passed; **209 focused checks** now cover 103 recordings plus three
recovery checks. The redirected native diagnostic fixture omits Bash's launcher
prefix consistently with other fixtures. Build passed. The **104-case source
recovery sweep** now runs against format-216 dist; keep dist unchanged. Lint
and both typechecks are still running.

Export reference lint and both typechecks passed. Compound-export root CI passed.


Export references are local commit `d325e12912d`; its 104-case format-216
source sweep is still running. Keep dist unchanged until it finishes.

Special-subscript audit reproduced **24 failures / 72 checks**: negative
indexed assignments created invalid entries and could not restore; wildcard
references entered arithmetic instead of reporting a recoverable subscript
error. Explicit array flags must prepare export attributes before subscript
evaluation, including failed element assignments. The expanded nounset case
failed another 2/110 checks before fixing its suppressed diagnostic. Current
**113 focused checks** cover 55 recordings, signal/tamper recovery, and a host
command substitution that executes once across restores. Quoted/computed
associative wildcard keys remain literal. Working format **217**. Full checks
and fresh-process verification are pending.

Declaration help **0.0.293** passed **17 installed cases / 3,914 restarts**; its
consumer was removed. Special-subscript fresh runner contains 57 cases, including
a signal after the rejected index and a host key command with an invocation count.


Special-subscript fixes pass **15,679 full-suite tests**, lint and both
typechecks. Build waits for the format-216 reference source sweep to finish.
Compound-export **0.0.295** passed downloaded-artifact hash/source, installed
tests and seven background scenarios; its 100-case installed sweep is running.
Its publisher, root CI and Pages all succeeded.

Export references passed **104 source cases / 3140 fresh-process restarts**;
local `d325e12912d` delivery is running. Format-217 special-subscript build now
runs. A separate native audit found 44/54 differences for readonly/declare
reference subscripts, including invalid negative array writes; recordings and
comparison are under `out/durable-declaration-reference-special-*`.


Export references are verified on remote main as
`6ee88e739603b27f476ddbbf7bd8125848ad1133`; publisher **52012787719**, root
CI **52012787758**, Pages **52012787583** run. Special-subscript build passes;
its **57-case source sweep** now runs against format-217 dist. Keep dist
unchanged. Special-subscript source/tests/docs are ready for an atomic commit.

The separate `declaration-reference-special.test.ts` now reproduces **88 failures
/ 108 checks** for readonly/declare reference subscripts. Do not include it in
the export special-subscript commit. No declaration-reference fix has begun.


Export special subscripts passed **57 source cases / 1,592 restarts**, including
one host-key invocation recovered across three handoffs. Local `65f0e40069e`
is verified on remote main as `8e847ff2ee30c59d48aa87d7cbe094ed0ba59d9d`.
Compound exports **0.0.295** passed **100 installed cases / 2,404 restarts**;
its consumer was removed. Export-reference Pages passed, publisher still runs.

Declaration references expanded baseline failed **160/216** checks. The fix
prepares array types before evaluating element references, skips invalid writes,
appends from the selected element, and preserves readonly's separate assignment
and protection behavior. Bare unadorned declarations clear the referenced array
as Bash does; explicit attributes preserve its contents. It now passes **216
recorded checks**, **15,895 full-suite tests**, and four additional recovery
checks (signal, prepared readonly state and a host key invoked once). Working
format **218**. Final lint/build and fresh-process verification are pending.


Declaration-reference build passed. Its **110-case source sweep** runs against
format-218 dist; keep dist unchanged. Final lint and both typechecks are still
running. Special-subscript publisher **52013403522** waits behind reference
publisher **52012787719**; root CI **52013403462** passed, Pages **52013403280**
runs. No authentication issue remains; gh API, Git transport and package
downloads were verified with the existing authenticated session.

Declaration-reference final lint and both typechecks passed. Source sweep runs.


Declaration references passed **110 source cases / 2849 restarts**; one host
key command executed once across three recoveries. Local `65ba05b837d` delivery
is running.

The next input/option reference audit reproduced **50 failures / 134 tests**.
Read/getopts created negative indexed entries; printf reference diagnostics lost
the original target; raw associative wildcard references were written literally.
Those operations now keep failed selections rejected and retain their normal
assignment/option publication behavior. **150 focused checks** pass, including
quoted/computed keys, nounset, two-byte streamed diagnostics, signal/tamper
recovery and getopts cursor retention. Working format **219**. Full checks,
build and fresh-process qualification are pending.


Declaration-reference delivery is verified on remote main as
`ae2d04205e38d944abe9d830abcefc7444be7755`. Its publisher **52014410969** is
pending, root CI **52014410974** and Pages **52014410976** run. Pending
special-subscript publisher **52013403522** was cancelled by the newest-pending
release queue; its Pages and root CI succeeded. The active reference publisher
**52012787719** is still checking out (step started 21:41:44 UTC); it has not
published yet. Verify later changes from the newest delivered artifact if that
queue skips intermediate revisions.

Input/option reference fixes pass **16,049 full-suite tests** and build. The
**75-case source sweep** runs against format-219 dist; keep dist unchanged.
Lint and both typechecks passed.


Input/option assignments passed **75 source cases / 2,523 restarts**. Local
`04e7dafdd71` is being delivered. Declaration-reference root CI and Pages passed;
the active export-reference publisher remains in checkout, with no release yet.

Select element references reproduced **14 failures / 30 initial checks**. Invalid
negative indices entered the body and wrote invalid entries; raw wildcard
references either aborted arithmetic or wrote literal associative keys. The
fix retains the original destination, rejects unreadable bindings before writing,
and exits the loop with status 1. Expanded recorded fixtures and signal/tamper/host
recovery pass **105 focused checks**. Format **220**. Full checks, build and
fresh-process verification are pending.

Select build, lint and both typechecks passed after correcting the snapshot
version literal type. **16,154 full-suite tests** passed. The **53-case source
sweep** runs against format-220 dist; keep dist unchanged. Input/option changes
are verified on remote main as `8a2c670f0783a6594a716be8048a5aa85e1227a7`.
Its publisher **52015171587** is pending; older declaration-reference publisher
**52014410969** was superseded.

A separate coprocess PID reference audit reproduced **14 failures / 14 checks**
for invalid negative indices and raw wildcard keys. Its regression file is
uncommitted and must stay outside the select commit. No coprocess fix has begun.


Coprocess PID reference baseline expanded to **60 failures / 68 checks**.
Rejected indices now skip the write and preserve the launched job; diagnostics
retain the original element name and take precedence over readonly errors.
Quoted/computed associative keys remain valid. **105 focused checks** pass,
including restored signal delivery, tampered warning rejection and termination
cleanup. Working format **221**. Full checks and fresh-process qualification
are pending. Do not rebuild dist until the select format-220 sweep finishes.

Coprocess references pass **16,259 full-suite tests**, lint and both typechecks.
The select source sweep is still completing; build and coprocess fresh-process
verification must wait for it. A separate descriptor-reference regression now
reproduces **18 failures / 18 checks**: opening a named descriptor currently
skips publication entirely when its destination is a nameref. The new
`descriptor-reference.test.ts` is outside the coprocess commit; no fix has begun.

Select references passed **53 source cases / 2,391 restarts**.
The host key ran once across three recovery handoffs. Local `259032faded`
is being delivered. Coprocess build may now proceed.

Select delivery is verified on remote main as
`d308763f126ce63cac4b4011dfc94b4cb3457134`; publisher **52016089984** waits
behind the export-reference checkout. Coprocess build passed. Its **54-case
source sweep** is running against format-221 dist; keep dist unchanged.


The export-reference publisher recovered without cancellation and published
**0.0.296**, revision `6ee88e739603b27f476ddbbf7bd8125848ad1133`. Its downloaded
tarball passed gitHead/SHA-512/payload checks, **209 installed checks** and seven
background recovery cases. Its 104-case installed fresh-process sweep is running.
The select publisher is building/testing.

Coprocess fresh termination case initially expected a diagnostic after TERM at
`before-arithmetic-error`; the runtime correctly terminates before that effect.
The maintained recovery test now asserts empty stderr, and the fresh expectation
was corrected. Remaining cases run. Local coprocess commit is now `af9ff0fda98`.

Descriptor opening uses a serializable `descriptor-binding` frame retaining the
already-opened fd, then the existing name-reference expansion frames. It fixes
**54 failures / 54 initial expanded checks**, and handles readonly references,
scalar/array destinations, cycles and missing references. **104 recorded checks**
plus three recovery tests pass; the existing 81 named-descriptor tests also pass.
Recovery checks verify no second truncate, one host call per expansion, signal
closure of the allocated fd, invalid selection retention and tamper rejection.
Format **222**. Full checks and fresh-process verification are pending. Keep
format-221 dist unchanged until the coprocess sweep completes.

Coprocess references passed **54 source cases / 3,792 restarts**.
Its host key ran once through three recovery handoffs. Local `af9ff0fda98`
is being delivered. Descriptor full checks found one distinction still to fix:
redirection-only commands must not publish the nameref destination in the parent.


Coprocess delivery is verified on remote main as
`2458c57a2e8598550dd104e7ee0ec23ba0f3ada3`; publisher **52017235818** runs.
Export references **0.0.296** passed **104 installed cases / 3,140 restarts**;
its installed consumer was removed. Select publisher **52016089984** succeeded
and published **0.0.297**, revision `d308763f126ce63cac4b4011dfc94b4cb3457134`.
Its tarball passed integrity/source/payload/install checks, the eight scoped test
files, and background recovery. Four installed sweeps now cover export-special,
declaration-special, input/option and select references using format **220**;
these verify skipped intermediate releases from this newest published artifact.

Descriptor publication now passes **16,372 full-suite tests**, build, lint and
both typechecks. **113 focused tests** cover 55 recorded scripts plus three
recovery cases; all 149 existing nameref tests and 81 named-descriptor tests pass.
The **58-case source sweep** runs against format-222 dist; keep dist unchanged.

The follow-up redirection-only audit reproduced **16 failures / 18 checks** in
`redirection-only.test.ts`; keep it outside the descriptor-publication commit.
Bash evaluates redirections for an empty command in an isolated child: variables
and descriptor allocations do not reach the parent, but files are still opened
and invalid destinations still fail. Explicit assignment operands persist
in the parent even when redirections fail. Current code lacks that full
isolation, including direct descriptor variables and subscript arithmetic.
A complete follow-up needs an explicit environment/frame scope for the entire
redirection sequence, retaining child errors and external file effects while
restoring parent variables/descriptors while retaining the explicit simple assignments.
Do not solve it by skipping reference evaluation: negative-index diagnostics and
side effects inside the child still need checkpoint/recovery coverage.

Redirection-only baseline expanded to **34 failures / 42 checks**. Explicit
assignments are visible to child redirection expansions and persist even when
redirects fail; the recordings include function locals, arithmetic effects,
substitution depth, multiple redirects and readonly failure. No isolation fix
has begun. Descriptor local commit is `9269dd5d6d0`; its source sweep still runs.

Live qualification sessions: descriptor source **59213** (0:29), **42748**
(29:58); installed 0.0.297 export-special **86303**, declaration-special **81101**,
input/option **18938**, select **18111**. These use `out/durable-*-installed-297.mjs`
and matching logs; descriptor uses `out/durable-descriptor-reference-fresh.mjs`.
The 0.0.297 installed test gate passed **588 tests**. No installed consumer was
removed while its fresh sweeps are active.

Descriptor references passed **58 source cases / 2,065 restarts**.
The file marker survived recovery, with one host call for opening and one for
closing the name reference. Local `9269dd5d6d0` is being delivered.


Descriptor delivery is verified on remote main as
`8f8de95dcfe35b70e1a19b5d267a05ce2e523906`. Owning publisher **52018098147**
is running; no descriptor release has been verified. Coprocess **0.0.298**
passed downloaded revision/integrity/payload/install checks, **105 installed
tests** and seven background recovery scenarios. Its installed fresh sweep now
runs in two parts (0:27 and 27:54), using the original format-221 runner and
`out/durable-coprocess-reference-installed-fresh-{0,1}.log`.

The only pending implementation regression is the uncommitted
`redirection-only.test.ts` (34/42 red); source and dist remain at tested format
222. No redirection-only fix has begun. Four 0.0.297 sweeps and the 0.0.298
sweep are still active. Keep their consumers until verification finishes, then
purge them. Continue with redirection-only isolation after collecting receipts.


### Redirection-only command isolation — 2026-12-26

The 0.0.297 installed sweeps completed: export-special **57 cases / 1,592
restarts**, declaration-special **110 / 2,849**, input/option **75 / 2,523**,
and select **53 / 2,391**. Coprocess **0.0.298** passed **54 cases / 3,792
restarts**. Descriptor **0.0.299** passed the downloaded source/integrity/payload
and install gate, scoped tests and seven background-recovery cases, followed by
**58 installed cases / 2,065 restarts**. Its two host key invocations and six
recovery handoffs retained the file marker. All installed consumers were removed.
Coprocess and descriptor root CI and Pages completed successfully.

The new format **223** uses existing subshell AST frames for empty commands with
named descriptors. Explicit assignment operands are committed before redirection
expansion and survive child failure; descriptor assignments and subscript
arithmetic remain in the child. Ordinary redirections execute in the current
scope, preserving arithmetic side effects and command-substitution status. A
broader reference corpus caught this distinction before delivery. Child entry
and exit are checkpoint boundaries; foreground empty-command redirections retain
Bash's subshell-depth behavior. Fatal descriptor subscript errors under `set -e`
unwind their active scope even in tested contexts. Missing-file redirection
diagnostics identify the operand rather than leaking the filesystem lookup path.

**81 recorded Bash cases** pass uninterrupted and with restore at every boundary.
**11 recovery tests** cover live pause before file effects, retained parent
assignments, one file truncate and one host key invocation, root/pipeline/background
fatal and signal cleanup, marker rejection, and cumulative command budgets.
Full package checking reached **16,544 / 16,545**; the sole failure was an existing
assertion for the replaced missing-file diagnostic, now updated to the exact
operand diagnostic. Final lint/typecheck and focused confirmation are running.
The format-223 source fresh-process sweep runs in two parts, **0:41 and 41:82**,
including a retained-file host-key recovery case. Keep dist unchanged until done.


Final redirection-only local checks passed **16,545 tests**, build, lint and both
typechecks. The source fresh-process sweep remains active against unchanged
format-223 dist. The change is ready for delivery; installed qualification will
verify the exact published artifact independently.


Redirection-only local commit `786b87e9a3a` is verified on remote main as
`322b0d43ac23561a0f913272aba81491c8548e7c`. Root CI **52020353853** and Pages
**52020353836** passed; owner publisher **52020353834** remains active.
The source fresh-process sweep passed **82 cases / 2448 restarts**.
The file-read fixture required the existing explicit read-recovery protocol in
the external harness; the corrected fixture passed from a clean start. One host
key invocation survived three recovery handoffs without truncating the marker.

The next direct-descriptor audit reproduced **20 failures / 30 checks** for
negative array targets, including fatal tested-context behavior under `set -e`.
A focused fix now uses the selected array kind after a pause, emits both binding
diagnostics on nonfatal failure, and unwinds fatal writes while keeping failed
closes nonfatal in tested contexts. Its expanded recorded corpus and full checks
are running. Do not rebuild dist until the format-223 source sweep is collected.


Redirection-only publisher **52020353834** succeeded with **0.0.300**.
Its downloaded artifact gate is running against exact remote revision
`322b0d43ac23561a0f913272aba81491c8548e7c`.

Direct descriptor failures now pass **59 recorded cases in both modes**, four
recovery tests, and the full **16,667-test** package suite, build, lint and both
typechecks. Recovery retains rejected indexed selections when a signal replaces
the array with an associative array. Fatal root, pipeline and background failures
release opened files without repeating truncation. Canonical descriptor spelling
uses the existing shell formatter; readonly protection wins over an invalid
index. Close lookup skips subscript expansion for scalar or unassigned values.
No snapshot shape changed; format **223** is retained. The **64-case source
fresh-process sweep** now runs in two parts, 0:32 and 32:64. Keep dist unchanged.


Direct-descriptor local commit `e204f737de4` is verified on remote main as
`c89a5902ce26086a9107ad605006c98818ed46ec`. Publisher **52021458926** is active;
root CI **52021458953** passed. Its source sweep passed **64 cases / 1,423
restarts**, retaining a rejected index across an array-type-changing signal and
one host key invocation across three recovery handoffs.

The **0.0.300** downloaded artifact gate passed source/integrity/payload/install
checks, **173 installed tests**, and seven background-recovery cases. Its 82-case
installed fresh-process sweep remains active in `out/durable-redirection-only-artifact`.

A subsequent readonly scalar/name-reference audit reproduced **10 failures / 18
checks**. Scalar allocation now uses the existing descriptor-binding frame,
removing its separate publication path and exposing a pause before scalar
assignment. Readonly failures use explicit fatal unwinds under `set -e`; indexed
readonly references report protection before a rejected-index warning. The
snapshot reader admits readonly descriptor unwinds without dynamic references;
format **224** records this extension. **33 recorded cases in both modes** and
five recovery tests pass. Full checks and build are running; source fresh sweeps
must use format 224, while prior artifact/source runners retain format 223.


The installed **0.0.300** fresh sweep passed **82 cases / 2,448 restarts**, matching
source. Its installed consumer was removed. Direct-descriptor source and installed
runners remain format 223; its 0.0.301 publication is still pending.

Readonly coverage expanded to **59 recorded cases**, including assigned-empty
versus unassigned arrays and scalar negative indices. A full-suite regression
caught overly broad readonly precedence; the corrected checks distinguish a
rejected index from the unassigned `-1` protection case. Descriptor references to
a scalar use index zero for `-1`, including a declared unset scalar. The final
suite/lint/build run is active; the updated fresh runner contains **64 cases**.


Direct-descriptor publisher **52021458926** succeeded with **0.0.301**; root CI
and Pages also passed. Its downloaded source/hash/payload/install gate passed
**122 installed tests** and all seven background-recovery cases. The installed
**64-case** fresh sweep is running in `out/durable-descriptor-target-artifact`.

Readonly final verification passed **16,790 full-suite tests**, build, lint and
both typechecks, plus **123 focused checks** after fixing a nullable local type.
The **64-case format-224 source sweep** is active (0:32 and 32:64); keep dist
unchanged until it completes. This change is ready for delivery.


Readonly local commit `94867aa2a200` is verified on remote main as
`cf891877b8ba7998b23caaaf474a635dc34e6d7a`. Publisher **52022599775** and Pages
**52022599716** are active; root CI **52022599659** passed. The 64-case source
sweep remains active. Additional ad-hoc recorded Bash comparisons passed for
15 unassigned-name-reference contexts and 12 tested-function fatal-error contexts;
no behavior change was warranted, and their temporary probes were removed.


The **0.0.301 installed sweep** passed **64 cases / 1,423 restarts**, matching
source. An additional **12 installed streaming tests** passed, including bounded
`yes | head`, SIGPIPE, interleaved writes, and live blocked-invocation transfer.
The installed consumer was removed. The readonly **format-224 source sweep**
passed **64 cases / 1803 restarts**, retaining file effects and one host key
invocation through three recovery handoffs. Only readonly publication and its
exact-artifact qualification remain for these delivered changes.


Readonly publisher **52022599775** succeeded with **0.0.302**; Pages and root CI
also passed. Its downloaded artifact matched source revision
`cf891877b8ba7998b23caaaf474a635dc34e6d7a` and SHA-512, passed payload and empty
consumer installation checks, **135 Node installed tests**, and seven background
fresh-process recovery scenarios. The same **135 tests passed under Bun**, including
streaming `yes | head`. The final **64-case installed fresh sweep** is active in
`out/durable-readonly-descriptor-artifact`; keep that consumer until it finishes.


The **0.0.302 installed fresh sweep** passed **64 cases / 1,803 restarts**,
matching source. Its host command ran once across three recovery handoffs; the
retained file marker survived. The installed consumer was removed after both
sweep workers exited successfully. This completes exact-artifact qualification
for the three descriptor changes; the 96-hour implementation window remains open.


A direct-descriptor integer audit reproduced **50 failures / 98 checks** before
implementation. Direct subscript evaluation temporarily clears the destination's
integer attribute; valid selection restores it, while invalid selection and fatal
arithmetic preserve its removal. The descriptor-target frame now saves this
attribute across pauses (format **225**). Name-reference bindings and closing
descriptors retain their distinct behavior. Removed the overly broad readonly
precedence for declared unassigned arrays: scalar readonly variables still
report protection, while actual arrays reject invalid indices first.

All **49 recorded scripts in both modes** and three dedicated recovery tests
pass, including local/subshell scopes, signal-installed readonly protection,
invalid snapshot metadata, retained file effects and one host-key invocation.
The combined descriptor regression run passed **334 tests**. Full checks, build
and fresh-process validation follow.


Descriptor integer verification passed **16,891 full-suite tests**, lint, both
typechecks and build. The initial build caught the stale literal snapshot-version
type; updating it to 225 resolved the check without changing execution behavior.
The **52-case format-225 source fresh-process sweep** is active (0:26, 26:52).
Do not rebuild dist while these workers run.


Descriptor integer local commit `80882c657613` is verified on remote main as
`7da6eb4a319f2feb49538a4c6397a6f140f92901`. Root CI **52024676660** passed;
package publisher **52024676667** and Pages **52024676607** are running.
The source fresh-process sweep remains active. An exploratory installed yes
0.0.42 command correctly rejected registration with the core's different
Contracts instance; a real-command integration check must explicitly install
both packages against one shared Contracts runtime, as the public API requires.


The format-225 source sweep passed **52 cases / 1,642 fresh-process restarts**,
with one host-key invocation across three recovery handoffs and the retained
file marker intact. The initial signal fixture targeted declaration rather than
descriptor publication; the runner now selects value 10, matching the maintained
recovery tests. Cases 49:52 were rerun cleanly; totals use only passing rows.

A real-command integration check passed **six installed scenarios** with the
exact downloaded core **0.0.302** and yes **0.0.42**, explicitly sharing Contracts
**0.0.73** through the host consumer's npm override. Pipe capacities 1, 3 and 16
all produced the expected line and pipefail status 141, uninterrupted and with
restore at each boundary (63/55/53 steps). No tasks, pipes or file handles
remained. The normal mixed-runtime registration correctly rejected the earlier
setup. No package dependency or consumer integration changed, and the temporary
consumer was removed.


Descriptor integer publisher **52024676667** succeeded with **0.0.303**; Pages
and root CI passed too. The exact downloaded artifact matched its source revision
and SHA-512, passed payload/install checks, **118 Node and Bun installed tests**,
and seven background-recovery scenarios. Its **52-case installed fresh sweep**
is active; retain `out/durable-descriptor-integer-artifact` until it finishes.

A subsequent direct-descriptor audit confirmed `{ref[0]}` incorrectly replaced
the nameref itself instead of writing the referenced array. Descriptor-target
frames now retain their resolved scalar binding, hidden local ownership, invalid
referent or circular-reference selection. Direct writes preserve original
diagnostic labels; close operations skip invalid/unassigned subscript expansion.
Local self-references retain their warning order and hidden outer attributes.
Format **226** validates these additional retained fields.

The focused suite passed **45 recorded scripts in both modes** plus four recovery
tests (**94 checks**), covering chained/invalid/circular references, readonly
errors, local and child scopes, streaming/lastpipe stages, signal retargeting,
rejected snapshot metadata, one host-key call and retained file effects.
Full package checks and a new source fresh-process sweep follow.


The **0.0.303 installed sweep** passed **52 cases / 1,642 restarts**, matching
source with one host-key invocation, three recovery handoffs and retained file
effects. Its installed consumer was removed after both workers completed.

Direct nameref-root verification passed **16,985 full-suite tests**, lint, both
typechecks and build. The original red regression run failed **62 / 66 checks**.
The **49-case format-226 source sweep** is active (0:25 and 25:49); keep dist
unchanged until both workers finish. The change is ready for delivery.


Direct nameref-root local commit `54dd7b3e8396` is verified on remote main as
`5c34ceedf98d2211bf2f9f7f47a7b10d353c29dd`. Publisher **52026143153**, root
CI **52026143210** and Pages **52026143151** are active. The source fresh-process
sweep remains active. Purged 77 superseded verification files for the completed
0.0.299–0.0.302 descriptor releases; their qualification summaries remain above.


The **49-case format-226 source sweep** passed **1,823 fresh-process restarts**,
including one host-key invocation across three recovery handoffs and retained
file effects. Root CI **52026143210** passed. Publication and exact-artifact
qualification remain pending for the direct nameref-root change.


Direct nameref-root publisher **52026143153** succeeded with **0.0.304**. Root
CI and Pages passed. The downloaded artifact matched source revision
`5c34ceedf98d2211bf2f9f7f47a7b10d353c29dd` and SHA-512, passed payload/install
checks, **109 installed Node tests**, and seven background-recovery scenarios.
Bun tests and the **49-case installed fresh sweep** are active; retain
`out/durable-descriptor-nameref-root-artifact` until all four sweep workers finish.


The **0.0.304 installed fresh sweep** passed **49 cases / 1,823 restarts**,
matching source, with one host-key invocation across three recovery handoffs
and the file marker retained. The same **109 installed tests passed in Bun**.
All four sweep workers exited successfully; the installed consumer was removed.
This completes exact-artifact qualification for both changes delivered in this
turn. Source and dist are format **226**, package source is clean, and only this
plan's final verification notes remain uncommitted. The 96-hour goal stays active
through 2026-12-28 04:51:24 UTC. No known failing maintained test is pending.

Published SHA-512 receipts:
- **0.0.303**: `H9iAPnh2vbOV9nB5nZFUH0P9nBrWNB3iEg99Zqua+ng33j02lEbzjaMOcIkeArAN7XEklmN9V/YLhw7s5M0+rA==`
- **0.0.304**: `6KPyumTOihtvJz7nUhMqQqginGQxDxmBYlF8uPPJ2qG0/fbV9m39e+GvXIntgtQ365hOya+Q15dQz+k6hwFzAQ==`

Completed verification logs/receipts were purged after recording the results.
Retained `out/durable-descriptor-nameref-root-fresh.mjs` as the current format-226
fresh-process harness for subsequent work; shared artifact/delivery helpers
remain available. No durable-core dependency was added to existing consumers.


The next continuation reproduced invalid indexed arrays after a host signal
changed a descriptor target's type between selection and publication. Normal
execution threw a BigInt conversion exception; restoring rejected the corrupted
snapshot. Mid-subscript signals could also discard pending arithmetic progress.
The initial regression suite failed **16 / 16 checks**.

Descriptor-target frames now retain their array kind during arithmetic evaluation
(format **227**), and restore requires an indexed kind for saved arithmetic.
Direct and name-reference descriptor writes reject incompatible array types
with ordinary command-failure diagnostics, preserve handler data/attributes, and
release opened descriptors. Invalid indices retain diagnostic precedence;
readonly failures retain their fatal behavior under errexit. Arithmetic side
effects continue exactly once. Native Bash probes confirmed it defers these
traps until after descriptor publication; the finer host-signal boundaries are
covered by explicit durability and state-validity invariants.

Added nine interruption scenarios in uninterrupted/restored modes and nine
recovery tests, including root/pipeline/background/subshell file cleanup,
negation/errexit, selected-type validation and readonly precedence. Additional
red tests caught stale integer attributes being copied onto replacement arrays;
those assignments now preserve the replacement's attributes. **139 focused
checks** pass. Full package checks and source fresh-process verification follow.


Type-change verification passed **17,012 full-suite tests**, lint, both typechecks
and build. The **18-case format-227 source fresh-process sweep** is active
(0:9, 9:18). The fixture driver checks arithmetic and array-assignment signal
boundaries separately, including a real pending host-key invocation and retained
file effects. Keep dist unchanged until both source workers finish.


The format-227 source sweep finished: **18 cases / 896 fresh-process restarts**.
Local type-change commit `77e31db4bd6a` was delivered and verified on remote main
as `660cb190654d2ae66a276313662eebd834cb5b9f`. Publisher **52028904123**, root CI
**52028904077**, and Pages **52028903963** all passed. Published **0.0.305**
matched that source revision and SHA-512, passed payload and fresh installation
checks, **42 installed Node tests**, the same **42 Bun tests**, and seven
background-recovery scenarios. The installed fresh-process sweep also passed
**18 cases / 896 restarts**, including one host call across three recovery
handoffs and retained file effects. Published SHA-512:
`sBTH7UrSZvrGABzPCg7If5mQ4tMsOI1XHwZCl6duJWiUqZr+gsVxnuVEF7qeu+gmcs1axsyIqMRlYQo7EL8TRg==`.

The next validated mismatch concerns descriptor name references into another
name reference. Native Bash converts the root reference for global descriptor
variables before expanding a subscript, but follows it for local descriptor
variables. Alias chains follow the original descriptor variable's local scope.
The original 37-case matrix failed 72/74 checks; adding local, alias, integer,
circular, readonly and inherited-scope cases exposed 30 further failures after
the initial global-path correction.

The implementation retains local descriptor targets in existing AST destination
frames, preserves reference parsing context and integer attributes, and uses
the original descriptor variable for secondary diagnostics. Snapshot format
**228** validates the saved reference source and rejects incompatible metadata.
The recorded Bash matrix now covers 53 scripts in uninterrupted/restored modes;
**334 combined reference/readonly checks** and six dedicated recovery checks
pass. Recovery tests cover retained files, exactly one host-key invocation,
warning emission once, target retargeting, replacement-array rejection and
invalid snapshot fields. Full checks and the 57-case source fresh-process sweep
are being collected before delivery.

Full validation passed **17,124 tests**, lint, both typechecks and build.
The format-228 source fresh-process sweep runs in three ranges (0:19, 19:38,
38:57); keep dist unchanged until all workers finish. The 0.0.305 consumer and
completed verification output were purged after recording its receipt.

The format-228 reference conversion source sweep passed **57 cases / 2,134 restarts**,
including two independent host-key cases with one invocation and three recovery
handoffs each. Local commit `349d9db9a668` is verified on remote main as
`475aea552ead3a4e359ea984a1f700384c66b631`. Root CI **52030372468** passed;
publisher **52030372396** and Pages **52030372312** are being monitored.

A follow-up native probe found bare `[@]`/`[*]` descriptor name-reference
subscripts were incorrectly accepted for local associative targets. Quoted
literal keys and expanded key values remain valid; the original reference text
determines the distinction. The recorded matrix reproduced **16 failures**.
The fix rejects only bare wildcard references before descriptor publication,
including readonly error precedence. All **56 recorded checks** plus four
root/pipeline/background/subshell retained-file recovery checks pass. Full
validation passed **17,184 tests**, lint and both typechecks; build and a
32-case fresh-process sweep follow. Snapshot format remains **228**.


The wildcard source sweep passed **32 cases / 1,285 fresh-process restarts**.
Local commit `e6afab05f211` is verified on remote main as
`859d59cd653d3ccf227a604e3e6cdadbd2028eb6`. Root CI **52030808029** and Pages
**52030808064** passed; publisher **52030808088** is running. The preceding
reference-scope publisher **52030372396** and Pages **52030372312** passed.
Published **0.0.306** matched source `475aea552ead3a4e359ea984a1f700384c66b631`
and SHA-512, passed payload/install checks, **133 installed Node tests**, the
same **133 Bun tests**, and seven background-recovery cases. The 57-case
installed restart sweep remains active. SHA-512:
`T/hLAfMrIvvkizDPpYqxMgnNfiHN7Vr0vWXakLtfiegIhS02TQUPu8wxlaRtptPwHmWnlS5c2+qdZba2LCgb2Q==`.

A further native comparison found unresolved circular descriptor targets kept
the old reference text as indexed element zero and accepted negative indices
against that text. They also emitted warnings at the wrong phase. The fix treats
the unresolved destination as absent during index evaluation, retains pending
warning progress in format **229**, and discards the reference value and its
attributes only after selecting a valid destination. A signal that replaces
the reference with a readonly ordinary variable retains its protection.
Subscript arithmetic cycles are kept separate from destination-cycle state;
additional red tests caught an invalid snapshot when those paths were mixed.
Recorded coverage is 46 scripts plus four recovery checks for warning counts,
retained files, one host-key invocation and readonly signal replacement.

Separately observed parser follow-up, to investigate after these deliveries:
`arr=(old); : {arr['2']}<<< text; declare -p arr` succeeds in the core but Bash
returns arithmetic syntax failure for the retained single quotes. Double-quoted
`["2"]` is valid in Bash. Unquoted direct `{arr[(1+1)]}` is rejected by Bash's
parser, while the core accepts it; escaped parentheses reach Bash arithmetic
and fail there. These are direct descriptor source parsing differences, distinct
from the circular destination write fixed here. Reproduce with dedicated
failing tests before changing the parser.

Circular descriptor validation finished with **17,280 passing tests**, lint,
both typechecks and build. The original 30-script matrix failed **50/60 checks**;
the expanded 46-script matrix and four recovery checks now pass. The 49-case
format-229 source fresh-process sweep is active in three ranges (0:17, 17:34,
34:49). Keep dist unchanged until these source workers finish.

Published **0.0.306** also passed **57 cases / 2,134 installed fresh-process
restarts**, matching source, with both host-key scenarios invoking once across
three recovery handoffs. The installed consumer and completed conversion
verification output were purged after recording the receipt.
Circular-destination commit `ceb4d947d749` is verified on remote main as
`329fb787e90de33375e7c42b193f13e11b6064b8`. Root CI **52031701378**, publisher
**52031701389** and Pages **52031701339** are being monitored.

The circular-destination source sweep passed **49 cases / 1,568 restarts**,
including two host-key calls (one invocation and three recovery handoffs each)
and the readonly signal replacement. Dist is now format **229**.

The next quoting probe compared 48 direct/global/local descriptor cases against
Bash and found **nine mismatches**: single-quoted numeric indices, single-quoted
parameter references and a backslash before a numeric index. All are indexed
arrays; the corresponding associative cases match. The issue also affects name
references, not only direct descriptor syntax. Retained evidence:
`out/durable-descriptor-quoting-probe.mjs` and its JSON-line output. The existing
subscript word parser removes shell quoting before deciding whether the target
is indexed, while Bash retains single quotes/backslashes in indexed arithmetic.
Do not globally change associative subscript expansion when fixing this.

Published **0.0.307** is fully qualified: publisher **52030808088** passed,
source revision `859d59cd653d3ccf227a604e3e6cdadbd2028eb6` and SHA-512 matched,
payload/install checks passed, **78 installed Node tests**, the same **78 Bun
tests**, seven background-recovery cases, and **32 cases / 1,285 installed
fresh-process restarts** passed. SHA-512:
`4qI2TnZRq21gvQcoFl9Erg8dwVrm9PKYYOtjYhrhh5Z8g3Jdn8pS3eyVdf8fvECnOrZvUl8Fnc5ZCiBynY6SkQ==`.
The consumer and completed wildcard evidence were removed after recording
results. Circular publisher **52031701389** remains active; root CI
**52031701378** passed. No package source changes are pending.

Publisher **52031701389** and Pages **52031701339** passed. Downloaded
**0.0.308** matched source `329fb787e90de33375e7c42b193f13e11b6064b8` and SHA-512,
passed payload/install checks, **117 installed Node tests**, the same **117 Bun
tests**, and seven background-recovery scenarios. Its 49-case installed
fresh-process sweep is active. SHA-512:
`cGiF8mXEcDHuMELThrb/OHn82hWbWoEKR6rM99DZtTpVAX11wF3JIEics0QJyjC/2eKab4mKC0FXEXO5TZmNzQ==`.

Published **0.0.308** passed **49 cases / 1,568 installed fresh-process
restarts**, matching source. Both host-key cases invoked once across three
recovery handoffs, and file markers survived. This completes artifact
qualification for all three changes in this continuation and the pending
0.0.305 verification inherited from the prior continuation. Completed logs,
receipts and installed consumers were purged. Retained the format-229
`out/durable-circular-descriptor-fresh.mjs` harness and the nine-mismatch quoting
probe for the next implementation pass. Package source and dist are clean at
format **229**; no maintained test is failing. The nine quoted-index mismatches
remain validated follow-up work, and the 96-hour goal remains active through
2026-12-28 04:51:24 UTC. No existing consumer was connected to this package.


### Indexed descriptor quoting and recovery (2026-12-27)

The recorded Bash matrix initially failed **24/120 checks**. Descriptor targets
now choose indexed arithmetic or associative shell quoting before subscript
expansion, retaining that choice across command recovery and signal handlers.
Direct, global-reference and local-reference targets preserve indexed single
quotes/backslashes, expand substitutions inside those quotes, and handle
nested array lookups and direct ANSI-C quotes. Associative quoting stays intact.
Dynamic source identity and validation retain the indexed parsing mode;
format **230** rejects missing/forged mode flags and inconsistent owners.

The expanded recorded matrix has **96 scripts / 192 uninterrupted and restored
checks**, plus **13 recovery tests** covering host effects, single truncation,
mode tampering and signal-driven type changes. All **17,485 package tests**,
lint, both typechecks and build passed. The **108-case format-230 source
fresh-process sweep** is active in three ranges; dist must stay unchanged until
it finishes. The same harness will qualify the downloaded published artifact.

The next independent lexical probe confirmed direct descriptor syntax absorbs
unquoted spaces and shell operators that Bash treats as word/command boundaries.
For example, `{arr[1 + 1]}` must remain ordinary arguments, and `{arr[(1+1)]}`
is a shell syntax error. Global/local name references allow the parenthesized
arithmetic form. A separate nested indexed-subscript quoting discrepancy also
remains: `arr[nested['(1+1)']]` loses quotes while Bash rejects the arithmetic.
Keep these follow-ups separate from the delivered top-level quoting change.


The indexed-quoting source sweep passed **108 cases / 4,020 fresh-process
restarts**, with six host invocations and eighteen recovery handoffs. Local
commit `4e0db27dd403` is verified on remote main as
`cb0cf49276e74905048b6d36ceb642a1308d1b89`. Root CI **52035242513** passed;
package publisher **52035242485** and Pages **52035242329** are being monitored.

### Arithmetic carriage returns (2026-12-27)

The lexical follow-up exposed shared arithmetic handling that discarded carriage
returns. An independent recorded Bash matrix failed **12/22 checks**: leading,
trailing, infix and increment/decrement carriage returns were accepted instead
of producing syntax errors. Arithmetic tokenization, unary lookahead and error
formatting now preserve that character; spaces, tabs and newlines still work.
All **22 uninterrupted/restored checks** pass. Snapshot format **231** prevents
restoring arithmetic frames compiled under the older whitespace rules.
Full package checks and an eleven-case fresh-process sweep qualify this atomic
correction before the descriptor lexer change resumes. Its own new tests and
parser patch are temporarily retained under `out/`, outside this commit.

Arithmetic correction validation passed **17,507 tests**, lint, both typechecks
and build. Its eleven-case source restart sweep is active against format 231.


Arithmetic source recovery passed **11 cases / 143 restarts**. Local commit
`ea0f79dca709` is verified on remote main as
`a2dfb0cfae5011cb757813b6a14d9c9842fa39ba`; owning CI/publication is pending.

### Direct descriptor lexical boundaries (2026-12-27)

The first recorded Bash matrix failed **44/80 checks**. Direct descriptor
recognition now stops at unquoted shell whitespace/operators and falls back to
ordinary word parsing when the token is not a complete descriptor reference.
Quoted indices, escapes, substitutions, and enabled extended pattern groups
remain inside the token. Unquoted parentheses still trigger ordinary shell
syntax errors. Arithmetic name references retain their distinct expanded-input
rules. Carriage returns and vertical tabs remain literal descriptor characters.

An expanded matrix of **84 recorded scripts / 168 uninterrupted and restored
checks**, plus **three recovery checks**, passes. The recovery cases verify
substitutions and ordinary command invocations run once, opened outputs stay
open across restores, and no descriptor-variable event is emitted for ordinary
words. Format **232** binds recovery to the corrected lexical interpretation.
The prior 17,624-test pass preceded the extended-pattern/control-character
expansion; final full checks and the **75-case source restart sweep** qualify
the final implementation. Do not count that earlier pass as final evidence.


Final lexical validation passed **17,678 tests**, lint, both typechecks and build.
The 75-case source sweep is active in three ranges (0:25, 25:50, 50:75).
A separate 84-case nested-subscript probe found **three mismatches** on current
format-232 dist: direct/global/local descriptor targets with indexed
`nested['2']` discard the inner quotes. The corresponding associative targets
and parameter/command forms in that probe match. Retain
`out/durable-nested-descriptor-quotes-probe.mjs` and its output for the next
independent failing-test/implementation cycle; this is not fixed by lexical
word-boundary recognition.


The lexical source sweep passed **75 cases / 1,632 restarts**, including six
host invocations and twelve recovery handoffs. Local `14c945e6d1ad` is verified
on remote main as `ff3b8defc7f95e5e2efd4f889e5f59a4b30fff96`. Root CI
**52036238565** passed; publisher **52036238173** is queued behind arithmetic
publisher **52035874470**. Arithmetic root **52035874440** also passed.

Quoting publisher **52035242485** and Pages **52035242329** passed. Downloaded
**0.0.309** matches source `cb0cf49276e74905048b6d36ceb642a1308d1b89`, has the
expected payload, and passed **226 installed Node tests**, the same **226 Bun
tests**, and seven background-recovery checks. Its 108-case installed restart
sweep is active. SHA-512:
`VosJ0pg9EcA9qKKQ1oQ23qDd6kEECRjYKi7rtjO3UknJ3OiBeA+a3jwx/uk5WI2Hmp8I5Etp7v8+qJW5rQDQUA==`.

Nested-subscript investigation against GNU Bash 5.2 source explains the apparent
inconsistency: `expand_arith_string` (subst.c:4007) chooses the expansion path
only when the whole expression contains an arithmetic expansion trigger (`$`,
backtick, CTLESC, or `~`). GNU Bash 5.2 patch 8 removes `<` and `>` from that
selection; the initial unpatched-source investigation incorrectly included them.
Otherwise it applies
`string_quote_removal` with arithmetic/double-quote flags. The expansion path's
`expand_array_subscript` (subst.c:10815) uses shell subscript expansion and
backslash-protects its output against a second expansion. Consequently,
`nested['2']` fails on retained quotes but `nested['$x']` fails on literal `$x`
without those quotes. `nested[2'']`, `nested[''2]`, and `nested[\2]` also preserve
their invalid static spelling. The current core always expands nested words.
The three relevant reference source files are temporarily in
`out/durable-bash-5.2-{subst.c,arrayfunc.c,expr.c}`; remove after investigation.
Do not fix this with a target-type-only heuristic: whole-expression expansion
selection and the later indexed-reference expansion both matter.


Published **0.0.309** passed **108 cases / 4,020 installed fresh-process
restarts**, exactly matching source, with six host invocations and eighteen
recovery handoffs. This completes its installed-artifact qualification.
Its installed consumer, intermediate logs and generator scripts were removed
after retaining the receipt here; the format-230 restart harness remains until
the new lexical release is qualified. Arithmetic and lexical publication remain
active, and the 96-hour goal is not complete.


Arithmetic publisher **52035874470**, root **52035874440**, and Pages
**52035874350** passed. Downloaded **0.0.310** matches
`a2dfb0cfae5011cb757813b6a14d9c9842fa39ba` and its SHA-512, passed payload/install
checks, **54 installed Node tests**, the same **54 Bun tests**, seven background
recoveries, and **11 cases / 143 installed fresh-process restarts**, matching
source. SHA-512:
`VObtywmor7x2PvjQyWcr8KOB5Imn+o1d1G1jyv4bMz3ImDsW+PP38atUrjfztDXqIgrDhvR0eXeC4zziyvudjQ==`.
The completed arithmetic consumer and intermediate output were removed.
Lexical Pages **52036238584** passed; its publisher **52036238173** is active.


A 54-case whole-expression probe confirmed **twelve mismatches** (static quoted
or backslashed indexed subscripts across direct/global/local descriptors), while
adding `$zero`, arithmetic/command substitution, backticks, or `~` selects Bash's
expansion path and matches the core. The restored event trace shows both static
`nested['2']` and dynamic `nested['2']+$zero` reach `arithmetic-reference` with
subscript `'2'`. Current `quoteLiteral(frame.value)` protects every expanded
nested value with a single-quoted wrapper, conflating that wrapper with literal
quotes in unexpanded input. Bash instead backslash-protects only `[`, `]`, `$`,
backtick, `~`, backslash and quote characters (`abstab` in subst.c:10815).
A correct follow-up needs whole-expression expansion selection, unambiguous
protection of expanded nested results, and arithmetic-context parsing of indexed
reference subscripts. It must also test `let`, ordinary arithmetic expansion,
associative keys and effects that must run once. Evidence is in
`out/durable-nested-arithmetic-selection-probe.*` and
`out/durable-nested-arithmetic-trace.*`.


Lexical publisher **52036238173**, root **52036238565**, and Pages
**52036238584** passed. Downloaded **0.0.311** matches
`ff3b8defc7f95e5e2efd4f889e5f59a4b30fff96` and its SHA-512, passed payload/install
checks, **218 installed Node tests**, the same **218 Bun tests**, seven background
recoveries, and **75 cases / 1,632 installed fresh-process restarts**. Each case's
restart/invocation/recovery counts exactly matches source; all three host cases
invoke both commands once and retain the output marker. SHA-512:
`pLI4TTuXsncw/Zeln5/S6uIifbCi/BP2/ELQ9r3uIbQ8kvmjOO8GwMSecYqzrRaj1QNhb/nRbwr6uQUgeT83qg==`.

All three implementation commits in this continuation are verified on remote
main and in their published artifacts (**0.0.309–0.0.311**). Final local source
checks passed **17,678 tests**, lint, both typechecks and build. Package source
and dist are clean at format **232**; existing consumers remain unconnected.
Completed consumers and intermediate output were purged. Retain the format-232
`out/durable-descriptor-lexical-fresh.mjs` harness and the nested-quoting probes,
trace and reference source files for the next failing-test/implementation pass.
The nested-index discrepancy remains validated follow-up work; the 96-hour goal
remains active through 2026-12-28 04:51:24 UTC.


### Nested arithmetic quoting and retained reference selection (2026-12-27)

The initial maintained 144-script comparison reproduced **74 failures in 288
checks**. Static indexed subscripts retained quotes incorrectly or lost them,
expanded nested values were protected with a conflicting quote wrapper, and
nested arithmetic errors could continue after Bash would terminate the shell.
The final recorded matrix covers **236 scripts / 472 checks**, plus twelve
recovery cases and six raw-byte scripts / twelve checks: **496 focused checks**.

Static arithmetic now preserves single quotes and relevant backslashes, removes
double quotes, and selects whole-expression expansion using Bash 5.2's patched
trigger set. Expanded nested results protect special characters with backslashes.
Arithmetic reference AST frames capture indexed/associative selection before the
pause event and keep it through signal handlers, hidden local/global bindings,
and restore. Indexed references use the existing indexed parsing mode. Nested
arithmetic errors use the fatal unwind while prompt errors retain their existing
prompt-local behavior. Invalid-token lookahead rejects malformed references
before evaluating their side effects and charges the work budget.

Checkpoint format **233** validates captured array kind, source mode, error
phases and arithmetic unwind ownership. Recovery tests reject forged kind/mode,
retain changed array bindings across signals, preserve raw invalid UTF-8, run
host commands once and truncate descriptor output once. Ten prompt regressions
found by the full suite were corrected; the combined prompt/arithmetic checks
then passed **543 tests**. Final package checks passed **18,174 tests**, lint,
both typechecks and build. The 254-case fresh-process source sweep is running;
publication and installed-artifact qualification remain pending.

Prior receipt commit local `82137b7ac7cc`, remote
`3d4bf118230bd2f31d3dd8f061a04ce2f8caa555`, passed root CI **52038068811** and
Pages **52038068730**. The active 96-hour goal remains unchanged.


Nested quoting local commit `9d17a571ae4a` is verified on remote main as
`9bd792b232a795e1da01d9ac46fbb08f1bd99200`. Root CI **52040223666** passed;
publisher **52040223677**, Pages **52040223679** and the source restart sweep
remain active. Its package was not yet available when the registry was checked.

### Malformed arithmetic subscript scanning (2026-12-27)

A separate 138-script Bash comparison reproduced **66 mismatches** in the
format-233 implementation. The maintained test reproduced **132 failures in
276 checks**. Unclosed quoted or escaped subscripts had the wrong diagnostic
and token extent. The scanner also required plain parentheses and braces to
balance inside subscripts, incorrectly rejecting valid associative keys and
preventing indexed arithmetic from producing its proper error.

The scanner now balances plain brackets at the subscript level and handles
parentheses/braces inside substitutions. Unclosed subscripts retain their root
variable offset and report `bad array subscript`. Arithmetic lookahead retains
that lexical failure through adjacent names, postfix effects, short-circuit
branches and conditional branches; completed assignments retain their effects.
The recorded matrix was extended to **174 scripts / 348 restore/plain checks**.
Together with error-token and nested-quoting tests, **838 checks passed**.
Checkpoint format **234** rejects snapshots using the previous arithmetic AST
shape. Full checks, fresh-process checks and delivery are pending.


The nested-quoting source sweep passed **254 cases / 8,858 fresh-process restarts**, with ten host invocations and thirty recovery handoffs.
The malformed-subscript full suite passed **18,522 tests**, lint and both
typechecks. Build and its 174-case source restart sweep are next.


Malformed-subscript build passed. The 174-case source restart sweep is active
in six ranges. The package remains standalone with unchanged dependency pins.


Nested-quoting publisher **52040223677**, root CI **52040223666** and Pages
**52040223679** passed. Downloaded **0.0.312** matches remote source
`9bd792b232a795e1da01d9ac46fbb08f1bd99200`, passed payload and installation
checks, **686 installed Node tests**, the same **686 Bun tests**, and seven
background-recovery checks. Its 254-case installed restart sweep is running.
SHA-512: `6DH1cmsyJpvZP+Yyr2nJedVSoysNhXycoyGoWc+UqzC/rRuN4bXJlsG3SHRGfTCYD0wBKackn9r307XTI5hzDQ==`.

Malformed-subscript local `1278edd1ee78` is verified on remote main as
`c9b9f08b038fa860499da3bb177e3bd4c4f586fc`. Its source sweep passed **174 cases /
3,875 fresh-process restarts**. Publisher **52040849399**, root **52040849496**
and Pages **52040849432** are being monitored.

### Arithmetic numeric lookahead and subscript adjacency (2026-12-27)

A 63-script comparison reproduced **44 mismatches**; the maintained tests
failed **88 of 126 checks**. For `let 'arr[i++] 09'`, Bash rejects the invalid
octal token before incrementing `i`; the core incremented `i` and emitted a
later syntax error. Invalid bases and digits have the same ordering issue.
Whitespace before `[` was also incorrectly accepted as an array subscript.

Numeric tokens encountered during name lookahead now use the existing bounded
integer parser before reference evaluation. Lookahead after completed operands
retains those effects, including postfix increments. Brackets must immediately
follow the name to become subscripts. The expanded recorded matrix covers
**81 scripts / 162 checks**, including spaces, tabs and newlines. The initial
lookahead/error-token/malformed-subscript checks passed **492 tests**. Format
**235** retains the new arithmetic error-node structure. Full checks, source
restart checks and delivery remain pending.


Numeric-lookahead final package checks passed **18,684 tests**, lint, both
typechecks and build. The 81-case source restart sweep is active. Malformed
subscript root CI **52040849496** passed; publication remains active.


Numeric-lookahead local `4b22749ad518` is verified on remote main as
`4a9ed7547986b15852928fecaf7e3e7d4b22c9d7`. Publisher **52041298803**, root CI
**52041298781** and Pages **52041298711** are queued/running. Malformed Pages
**52040849432** was cancelled by the newer Pages run; its package publisher
continues independently. Completed reference-source and exploratory probe files
were removed; recorded tests and active artifact/restart evidence remain.


Numeric-lookahead root CI **52041298781** passed. Its source sweep passed
**81 cases / 2,210 fresh-process restarts**. Malformed-subscript **0.0.313** is
published from `c9b9f08b038fa860499da3bb177e3bd4c4f586fc`; the exact-artifact
download gate has started. The remaining publisher and installed sweeps are
still required before final qualification.


Published **0.0.312** passed **254 cases / 8,858 installed fresh-process
restarts**, exactly matching source in every case, with ten host invocations
and thirty recovery handoffs. This completes its installed-artifact
qualification. Its consumer, restart logs and intermediate evidence were
removed after retaining the receipt here. Malformed publisher **52040849399**
passed; downloaded **0.0.313** matches its exact source and SHA-512, passed
payload/install checks, **372 installed Node tests**, the same **372 Bun tests**
and seven background recoveries. Its installed restart sweep is nearly done.
SHA-512: `LTfGGAQSMOPDIyQd/Dh9/AvfCUNR3FTYVjS/2bmRT0AGdyVC0yjLfB11rdPkXc9WUDKXRupM/UBCVLZmc0UpfA==`.


Published **0.0.313** passed **174 cases / 3,875 installed fresh-process
restarts**, exactly matching source for every case. This completes its
installed-artifact qualification. Its consumer and intermediate evidence were
removed; the numeric-lookahead publisher and final artifact checks remain.


Numeric-lookahead publisher **52041298803**, root CI **52041298781** and Pages
**52041298711** passed. Downloaded **0.0.314** matches source
`4a9ed7547986b15852928fecaf7e3e7d4b22c9d7` and its SHA-512, passed payload/install
checks, **534 installed Node tests**, the same **534 Bun tests**, and seven
background-recovery checks. Its 81-case installed restart sweep is active.
SHA-512: `y+oWtWtJZFDEHtIchkdqhFPOdmsu5oY9pzBooQX01nGfoDButPVrMUzsEL9+KViyVvoqypY3vPhhZ/PMIaq5/Q==`.


Published **0.0.314** passed **81 cases / 2,210 installed fresh-process
restarts**, exactly matching source for every case. All three implementation
commits are verified on remote main and in their published artifacts
(**0.0.312–0.0.314**). Across these releases, source and installed sweeps completed
**29,886 fresh-process restarts**. Final local checks passed **18,684 tests**,
lint, both typechecks and build. Package source and dist use format **235**;
existing Safe Bash consumers remain unconnected.

Completed consumers, probes and intermediate logs were removed. Retain only
`out/durable-arithmetic-lookahead-fresh.mjs` as the current restart harness, plus
the shared delivery/artifact/background helpers. The 96-hour implementation
and testing goal remains active through **2026-12-28 04:51:24 UTC**.


### Associative expansion audit (2026-12-27, active)

Prior receipt commit local `0a56de06744c`, verified remote
`01eae86db34de47eb8db2778c9c40ab7b86da46b`, passed root CI **52042628277** and
Pages **52042628246**.

A 126-case paired Bash probe identified **34 behavior changes** with
`assoc_expand_once`. The core rejects that option. Recorded **256 scripts / 512
checks** all fail before implementation; those pending feature tests are retained
in `out/durable-assoc-once-pending.test.ts` while the prerequisite default
read/write selection bug receives its own atomic fix. This does not reduce the
option's implementation scope: after the default fix, implement the option's
arithmetic and builtin behavior with complete checkpoint ownership.

Default Bash separately evaluates an associative subscript for the read and
write in quoted `let` expressions and recursively evaluated arithmetic values.
The core currently preserves one selected key for both. Shared input provides a
concrete effect witness: the first `key` call reads `0`, the second reads `1`, so
`let 'a[$(key)]++'` must write the incremented first value to the second key.
Indexed arrays retain their single selected arithmetic index. A 72-script
matrix covers prefix/postfix increments, compound assignments, simple writes,
recursive values and preexpanded arithmetic; its failing run is in progress.

The option needs more than a Boolean. Bash's `already_expanded` arithmetic
context is initialized by `let` and reset by nested indexed arithmetic. Native
Bash 5.2.21 confirms that with the option enabled, `a[$k]` can read literal `$k`,
while `indexed[0]+a[$k]` expands `$k` after the indexed evaluation. Lexical bracket
recognition also differs when keys are literal. Preserve these decisions and
transitions in explicit continuations; do not add a flag with partial semantics.
Eight GNU Bash reference source files are in `out/durable-assoc-bash-*` for this
investigation. No upstream implementation code is copied into production.


The default read/write selection matrix reproduced **28 failures in 144
checks**. Associative element updates now enter the existing write-selection
continuation after computing the value; indexed elements retain their original
index. All **144 matrix checks** pass. Twelve host-recovery cases verify one
invocation per required evaluation, and three signal cases retain the computed
value while changing the array between read and write. Combined recovery/array/
nameref checks passed **38 tests**. Checkpoint format is **236**. Final full
package checks passed **18,843 tests**, build, lint and both typechecks. The **87-case source fresh-process sweep** is running.


Default write selection local `b3e054077b21` is verified on remote main as
`4ad947b4d06e3a2c5d30c28c18e07678ac93bf9a`. Publisher **52043950959**, root CI
**52043950941** and Pages **52043950898** are active. Source fresh-process checks
continue against immutable format-236 dist; do not rebuild while they run.

The uncommitted `assoc_expand_once` work adds the shell option to saved/copyable
environments, listings and snapshot validation (provisional format **237**).
The pending 256-script fixture file is back in package `src/`; the option-only
implementation passes **432 / 512** checks and fails **80**. This is explicitly
unfinished and must not be released as complete. Production `dist` is still
format 236 for the active source sweep.

Further native evidence: literal associative keys suppress quote/backslash/
substitution parsing. `read` and `printf -v` reject a closing bracket before the
end of the operand, accept an otherwise unclosed quote as literal key data, and
reject an empty key. `unset` has different invalid-target diagnostics. A durable
literal reference source mode may reuse the existing compiled-reference/source
inventory, but it has not been implemented yet. Preserve its selection across
signals and validate mode/owner consistency. Full `let` behavior also needs the
`already_expanded` transition described above; an eager parse of the whole
expression with one fixed mode is insufficient.

The option matrix also exposes an existing default `[[ -v 'a[$(key)]' ]]` gap:
it must expand that subscript and run `key` once for both option settings.
Investigate/fix this as part of the same complete expansion work; do not treat
these six default/on failures as unrelated or count them as passes.

### Conditional array-presence continuation — 2026-12-27

Associative-write release **0.0.315** is verified at remote revision
`4ad947b4d06e3a2c5d30c28c18e07678ac93bf9a`. Publisher **52043950959**, root CI
**52043950941**, and Pages **52043950898** passed. The downloaded artifact's
source revision, SHA-512 and 77-file runtime payload passed qualification;
**178 installed Node tests**, **178 Bun tests**, and seven background recovery
checks passed. Both source and installed sweeps passed **87 cases / 5,382
fresh-process restarts**, with **21 host invocations / 63 recovery handoffs**;
every source/installed result record matches.

The `assoc_expand_once` investigation exposed an independent default `[[ -v
'a[$(key)]' ]]` defect: the subscript was never evaluated. A recorded 112-script
matrix reproduced **88 failing checks / 224**. Expanded coverage now includes
**165 recorded scripts / 330 checks**, plus six recovery, signal and forged
snapshot checks; all **336 pass**. Indexed arithmetic and associative key
expansion use the existing binding-reference frames. Conditional frames retain
the selected root independently of a later name-reference change. Negative
indices, absent elements, wildcard operands, nested arithmetic, short-circuit
logic and fatal arithmetic unwind are covered. Format **237** represents this
conditional continuation. Build, lint and both typechecks passed; full package
checks and a **170-case fresh-process sweep** are running.

The unfinished option work is preserved in `out/durable-assoc-option-state.patch`
and `out/durable-assoc-once-pending.test.ts`, with its reference evidence still
under `out/`. It is temporarily removed from package source so this prerequisite
can be delivered independently. Reapply it after delivery and advance its
provisional format; do not publish the option until all semantics pass.

Final conditional package checks passed **19,179 tests**, lint, both typechecks
and build. The matching source fresh-process sweep remains active against
immutable format-237 dist.

Conditional continuation local `429f8e89387f` is verified on remote main as
`ffa278973abafc46653d3df3eca7be5c17e5b0a6`. Publisher **52045579019** and root
CI **52045579082** passed; Pages **52045579060** is still being monitored.
The source fresh-process sweep passed **170 cases / 4,791 restarts**, including
**4 host invocations / 12 recovery handoffs**. Published artifact qualification
is pending.

The option work is restored to source with provisional format **238**; dist is
still the committed format **237**. Literal reference sources now preserve raw
quotes, backslashes and byte values for associative builtin targets. Source
metadata retains the selected parsing mode. A new 66-script builtin matrix
reproduced **60 failures / 132 checks**; all **132 now pass**, including direct
and named-reference read/printf/unset targets. Read frames retain resolved
array references; malformed read operands include Bash's identifier quotes.
The combined option matrices pass **594 / 644**, with **50 arithmetic checks
still failing**. This remains unfinished and must not be published. Existing
builtin/name-reference regression checks passed **1,919 / 1,920**; the only
failure was the newly supported option missing from the listing expectation.
That expectation was updated, and the listing + target rerun passed **138**.
Typechecking exposed a literal byte/text distinction in the parser, now fixed;
lint/typechecks are being rerun. Arithmetic still needs retained evolving
expansion context and context-sensitive bracket recognition, including mixed
indexed/associative expressions. Do not implement a fixed whole-expression
literal flag or count only the easy cases as complete.

The option's builtin work now passes five dedicated checks: read, printf and
unset retain selected literal keys through an option-changing signal; non-UTF-8
key bytes survive every checkpoint; incompatible literal source modes and
conditional owners reject before host invocation. Literal parsing uses byte
parts for byte data, not replacement text. Lint and both typechecks passed
before these final recovery checks and are being rerun with them included.

An additional **88-script / 176-check arithmetic-context matrix** is recorded
from Bash 5.2.21. It currently passes **120** and fails **56**; every option-off
case passes. It covers indexed evaluation resetting context, recursively
expanded variable values, short-circuited operands, assignment destinations,
and context-sensitive unmatched quotes/brackets. These are additional concrete
requirements for the arithmetic implementation. The combined original option
matrix still has its **50** arithmetic failures. No arithmetic implementation
change has been made yet.

Conditional release **0.0.316** has the expected source revision and SHA-512,
and its 77-file downloaded payload passed qualification. **359 installed Node
tests**, **359 Bun tests**, and seven background recovery checks passed.
Publisher, root CI and Pages passed. The matching 170-case installed restart
sweep remains active; do not record it as complete until collected and compared.

Conditional release **0.0.316** qualification is complete. All six installed
sweep ranges exited successfully. The source and downloaded package both passed
**170 cases / 4,791 fresh-process restarts**, with **4 host invocations / 12
recovery handoffs**. Every result record matches. The current uncommitted
format-238 option implementation remains separate and unpublished.

Receipt documentation local `08e92cd97729` is verified remotely as
`0bca0a1cebe962122cc76311c51b7464b2b36e3a`. Root CI **52046889144** and Pages
**52046889163** are being monitored. Completed conditional consumers and logs
were removed; the format-237 restart harness is retained.

The arithmetic-context matrix now has **94 scripts / 188 checks**, with **124
passing / 64 failing**. Six added cases inspect actual destinations after RHS
indexed evaluation: `let 'a[$k]+=indexed[0]+3'` reads literal `$k`, then writes
the computed value to expanded `slot`. Similarly `a[$(key)]+=indexed[0]+3`
executes `key` only for the write. Lexical bracket recognition and later
reference expansion are separate decisions: `a['unclosed]=indexed[0]+3` is
lexically accepted in literal mode, then the normal write expansion reports
`let: ...: not a valid identifier`, preserves the array, and retains a successful
numeric expression status. These recorded effects must survive restore.

Current pending option checks: **50 failures** in the original 512-check
matrix, **64 failures** in the 188-check arithmetic-context matrix; all **132
builtin-target checks**, five dedicated recovery/security/byte checks, and the
corrected option-listing checks pass. Lint and both typechecks pass. There has
been no full format-238 suite or build, and no arithmetic production change.

The builtin scope matrix adds **18 scripts / 36 checks**: **24 pass / 12 fail**.
The six failing scripts are direct `read`, `printf -v`, and `unset` through
`local -n a=a`, both option settings. Native Bash reaches the hidden outer
associative array; the core currently targets the visible local reference.
The literal mode must use that hidden array's type too. Ordinary local aliases
and local associative arrays pass. The fixture is
`src/assoc-expand-once-scope.test.ts`; failure log is
`out/durable-assoc-once-scope-red.log`.

Relevant existing machinery: `#resolveNameref` returns the hidden root name for
local self references; `#binding` retains its `local` frame index for plain
bindings. `#writeVariable` / `#writeElement` already honor an active binding's
local index via `globalWrites`, and `#readonlyAttribute` / `#integerValue` use
that selected scope. Direct read targets now retain `readReference`, but do not
yet retain hidden-local ownership; printf's direct-reference branch does not
set `binding.local`; unset's array branch uses visible variables throughout.
Reference evaluation also needs the retained scope. Warning counts differ by
lookup stage; preserve actual stages instead of hardcoding extra warnings.
No production fix for these six scope cases has been made yet.

Receipt root CI **52046889144** passed. Pages **52046889163** remains monitored
by its background watch. The active goal remains within its requested 96-hour
window; do not mark it complete or publish the partial option work.

### Hidden builtin reference ownership fixed locally — 2026-12-27

The 12 hidden-scope failures are fixed in the still-uncommitted option work.
Read targets and direct printf bindings retain the hidden local frame index;
reference evaluation uses it, and writes flow through the existing scoped
write helpers. Unset retains the selected scope, checks its readonly attribute,
reads its array during evaluation/removal, and publishes through `globalWrites`.
Snapshot validation checks the added read/unset binding ownership.

`#builtinReference` now performs the option-dependent type lookup and syntax
validation shared by builtin stages. Read validates the first destination
before consuming input, then validates each destination before binding. Printf
validates its `-v` target before formatting and again for assignment; unset uses
its own validation stage. This preserves Bash's circular-reference diagnostics
through actual lookups, without hardcoded warning multiplicities. Eight new
recorded scripts reproduced **8 failures / 148 target checks** before the
first-read validation fix; invalid first operands now leave shared input unread.

Final focused checks passed **189**: **148 target**, **36 scope**, and **5
recovery/byte/security** checks. All **1,920 existing read/printf/nameref/unset/
shopt regression checks** passed. Lint and both typechecks passed. The original
and arithmetic-context option matrices were rerun together: **700 tests,
586 pass / 114 fail** (50 + 64 arithmetic failures). Arithmetic production code
is still unchanged, and the incomplete option must not be published. Source is
provisional format **238**; dist remains committed format **237**.

Receipt Pages **52046889163** passed and its watch was collected; both receipt
workflows are now successful. The active plan's next step is evolving arithmetic
context with explicit serializable parsing/evaluation continuations. Preserve
lexical bracket decisions separately from later read/write expansion decisions;
assignment RHS evaluation can change the latter. No incremental arithmetic
parser implementation has been written yet.

### Associative expansion context implemented locally — 2026-12-27

The 114 remaining arithmetic failures are fixed. The arithmetic evaluator now
advances through explicit expression and token AST frames instead of eagerly
building a complete expression tree. Frames retain lexical spans/modes,
precedence, skipped branches, selected references, numeric operands and pending
writes. Lexical lookahead validates without effects; subsequent token reads use
the then-current context. `let` initializes expansion suppression, recursive
values inherit it, and indexed arithmetic resets it. Associative reads and
writes select independently, including host substitutions required only by the
write. Format **238** retains this context in each shell environment.

The original **512 option checks**, **188 context checks**, **148 builtin target
checks**, **36 scope checks**, and **12 recovery/security/byte checks** pass.
The new recovery cases count host invocations and inspect array contents before
each pending write. The incremental validator rejects tampered lexical spans,
modes, destinations, operator positions, and missing current tokens. The latter
was independently reproduced as a failing mutation test before validation was
added. Existing arithmetic mutation tests now target source positions instead
of the removed eager-tree paths.

A complete package run passed **20,075 tests**. Its preceding run exposed three
read-target bookkeeping regressions in the unfinished builtin changes: direct
array-element reads must not refresh OPTIND scanning or GLOBIGNORE patterns.
The scoped write helper now preserves those rules; all **198** targeted
getopts/globignore/arithmetic/recovery checks pass. A nullable hidden binding
found by type checking was corrected before rebuilding.

Build, lint and both typechecks passed. The final focused arithmetic, nested
quoting and option run passed **2,356 checks**. Fresh-process verification is
running **448 recorded/host-call cases**, restoring after every boundary. The
standalone package remains disconnected from consumers. Publication and
downloaded-artifact qualification are still pending.

### Associative context delivered; arithmetic token follow-up — 2026-12-27

The associative-context implementation is local commit **ee74531a1bbe**, verified
on remote main as **4155614d0ac2f3a2cd0d6fbd05405bcf495388fe**. Publisher
**52050271713**, root CI **52050271775**, and Pages **52050271710** passed.
GitHub Packages published **0.0.317** with that exact gitHead. The downloaded
SHA-512 and 77-file payload were verified; **907 installed Node checks**, **907
Bun checks**, and seven background recovery cases passed. The 448-case
fresh-process source/artifact comparison remains in progress; do not count it
as completed.

A separate, deterministic 1,200-case generated arithmetic comparison found
**22 mismatches** against Bash 5.2.21. Fourteen involve increment-token selection:
parenthesized/numeric values do not admit a postfix operator, adjacent signs can
instead split into binary/unary operators, and a second increment following a
prefix operation reports a lexical lvalue error after retaining the first write.
The maintained 120-script matrix reproduced **162 failures / 240 checks**.

The local follow-up saves each token's preceding lexical context and the pending
post-increment/prefix-increment read context. It fixes all 240 checks and retains
ordinary diagnostics, short-circuit parsing, earlier writes and restore behavior.
The focused run passed **2,599 checks**, and the full package passed **20,315**.
Snapshot mutation checks reject changed token contexts and increment ownership.
The provisional next format is **239**. Its build is in
`out/durable-increment-build/dist` so the ongoing format-238 fresh-process run
continues against the unchanged `packages/safe-bash-core-durable/dist`.

The generated comparison now has **8 remaining mismatches**: seven concern
negative-exponent checking/results in skipped arithmetic and the error-token
position after grouped exponents; one concerns the missing-parenthesis diagnostic.
Concrete records are in `out/durable-arithmetic-followup-after-increment.json`;
additional native probes are in `out/durable-arithmetic-skipped-probes.json`.
These follow-ups remain to be implemented and tested separately.

The increment-token follow-up also passed lint, both typechecks and its isolated
build. Its **124-case** fresh-process harness (120 recorded scripts plus four
host-command recovery cases) is running against `out/durable-increment-build`.
The new token-context mutation checks passed after the full-suite run. No
negative-exponent or missing-parenthesis production fix is included in this
increment-token change.

### Increment-token delivery and skipped-exponent follow-up — 2026-12-27

Increment-token source commit **0c84131d52e8** is verified on remote main as
**46d704c9ee32a17f5d215f20b56eaabe63fff1d7**. Root CI **52051300870** passed;
publisher **52051300855** and Pages **52051300880** are monitored. Downloaded
artifact qualification has not started for this revision.

The next maintained matrix records **108 scripts / 216 checks** for negative
exponents inside skipped branches and grouped exponent error positions. It
reproduced **156 failures** before the fix. Bash suppresses variable reads and
writes in skipped arithmetic, while still computing numeric operands; zero
divisors are replaced for those computations, and a negative exponent remains
an error. The evaluator now follows those rules and retains the current error
token after grouped powers. All **245 targeted exponent/error-token/arithmetic
checks** pass, and the 1,200-case generated comparison is down to one mismatch:
the missing-parenthesis diagnostic. No snapshot shape changed; format stays 239.
Full checks and an isolated `out/durable-exponent-build` build are running.

The skipped-exponent follow-up passed the full **20,531-test** package suite,
lint, both typechecks and the isolated build. A **110-case** fresh-process
harness (108 recorded scripts and two host-call cases) is running against that
fixed build. The host cases distinguish a completed selected-branch mutation
from an entirely skipped subscript command. All earlier source/artifact restart
runs remain in progress against their original builds.

### Skipped-exponent delivery and grouping diagnostics — 2026-12-27

Skipped-exponent commit **e0e1e5e7043c** is verified on remote main as
**719855dde1ce7a9248f68afa923b478a3c8e0f77**. Its root CI **52051767071** passed;
publisher **52051767005** and Pages **52051766934** are monitored. Publication
is queued behind the increment-token revision, whose publisher remains active.

The final generated-corpus mismatch prompted a recorded grouping/conditional
syntax matrix: **78 scripts / 156 checks**, with **108 failures** before the fix.
Missing parentheses and conditional colons now retain Bash's diagnostic wording
and last token at EOF. Empty conditional arms report `expression expected`,
while errors inside a nonempty arm keep their operand diagnostic. Earlier
mutations remain applied. All **1,576 focused arithmetic checks** pass; full
checks and an isolated `out/durable-group-build` build are running. Format
remains 239; this change adds no snapshot fields.

The grouping diagnostic follow-up passed all **20,687 package tests**, lint,
both typechecks and its isolated build. The original **1,200-case** generated
arithmetic comparison now matches Bash with zero mismatches. Fresh-process
qualification and publication remain separate outstanding checks.

### Grouping delivery and incremental recovery verification — 2026-12-27

Grouping-diagnostic local commit **583e39959b20** is verified on remote main as
**1102b4044861ee9efbf15267a3d2c7c3c7adf2a9**. Publisher **52052355440**, root CI
**52052355582** and Pages **52052355464** are monitored. An additional **800-case**
precedence/conditional comparison matched Bash with zero mismatches.

The increment source harness completed **124 cases / 4,053 fresh-process
restarts**, with exactly **6 host invocations / 18 recovery acknowledgements**.
The exponent source harness completed **110 cases / 2,397 restarts**, with
**2 host invocations / 6 recovery acknowledgements**. Increment publisher
**52051300855** passed and registry metadata binds **0.0.318** to the expected
remote revision. Downloaded artifact qualification is running; these source
results do not yet establish installed-artifact equivalence.

### Numeric literal parsing and source recovery — 2026-12-27

The grouping source harness completed **78 cases / 1,893 fresh-process restarts**.
Increment artifact **0.0.318** matches its expected revision and SHA-512, contains
the expected **77-file** payload, and passed **258 installed Node checks**,
**258 Bun checks** and seven background recovery cases. Its full fresh-process
source/artifact comparison remains active. Skipped-exponent publisher
**52051767005** passed; downloaded verification is next.

A numeric-literal comparison exposed incorrect base-prefix ordering, missing
64-bit wrapping before radix selection, and diagnostic suffixes extending beyond
the failed token. For example, Bash accepts `18446744073709551618#1` as base 2.
The **188-script / 376-check** recorded regression matrix failed **156 checks**
before implementation. Parsing now consumes digits and radix markers in order,
wraps accumulated values to signed 64 bits, and retains the failed token end for
diagnostics. No snapshot fields changed; format remains 239.

All **712 focused checks** passed, as did the full **21,063-test** suite and the
isolated build. Three additional host-command scripts passed **six checks**,
including restore after a completed subscript command and lexical errors that
prevent that command from starting. The expanded literal file passes **382
checks**. A further **500-case** generated numeric comparison has zero mismatches.
The **191-case** fresh-process source harness is running.

Numeric-literal lint and both typechecks also passed. The full suite ran before
the six additional host checks; those passed separately. No tests were skipped.

### Literal delivery and recursive arithmetic correction — 2026-12-27

Numeric-literal local commit **51faa56aea50** is verified on remote main as
**331fefa5e30bc981feec9409e6978c614adf1cf4**. Root CI **52052990718** passed;
publisher **52052990759** and Pages **52052990691** are monitored.

The associative-context source run completed **448 cases / 17,647 restarts**,
with **3 host invocations / 9 recovery acknowledgements**. Its installed run
remains active. Increment **0.0.318** completed the identical installed run:
all **124 result records** exactly match source, including **4,053 restarts**,
**6 invocations**, and **18 recovery acknowledgements**. The downloaded exponent
**0.0.319** artifact matches its revision/SHA-512 and **77-file** payload, passed
**234 Node** and **234 Bun checks**, and seven background recovery cases; its
full fresh-process comparison remains active.

A new recorded **36-script / 72-check** matrix exposed premature cycle rejection:
`x='(x=0,x+1)'` and `x='i++<3?x:1'` terminate in Bash, but were rejected merely
for rereading an active variable. All **72 checks failed** before the correction.
Evaluation now permits repeated references with distinct retained source frames.
Snapshot validation counts actual program frames instead of unique names.
Nonterminating expressions exhaust the same explicit depth/work budgets as
other arithmetic; they no longer produce an early name-cycle shell diagnostic.
The old alias-cycle diagnostic assertion is replaced with depth-failure checks
for alias cycles and mutating recursion, both uninterrupted and restored. The
next snapshot version is **240**, because duplicate-name frames were previously
rejected. Full verification remains pending.

The recursive arithmetic correction passed **95 focused checks** and the full
**21,146-test** package suite. Two additional host-substitution scripts passed
four more checks (the expanded reentry file passes **81 checks**). They retain
three nested key commands or one key after changing the active array element,
respectively. Another **240-case** bounded-recursion comparison matches Bash.
Lint/typechecks and the final isolated rebuild are still being collected.

Exponent **0.0.319** now has an exact source/artifact match across all **110 cases**,
**2,397 restarts**, **2 invocations**, and **6 recovery acknowledgements**.
Grouping publisher **52052355440** and Pages **52052355464** passed; **0.0.320**
matches its expected revision/SHA-512 and **77-file** payload, passed **156 Node**
and **156 Bun checks**, and seven background recovery checks. Its installed
fresh-process comparison remains running.

Reentry lint, both typechecks and the final isolated build passed. Its **38-case**
fresh-process source harness is starting against the format-240 build. Numeric
literal source qualification completed **191 cases / 3,545 restarts**, with
**2 invocations / 6 recovery acknowledgements**; installed comparison awaits
publication.

### Reentry delivery, completed artifact comparisons, and cancellation cleanup — 2026-12-27

Recursive arithmetic local commit **72b8eb6b019b** is verified on remote main as
**aa9dca20fc18e75cba5ef4e774f06ecb4a2338bd**. Publisher **52053824069** and root CI
**52053824119** are monitored. Its Pages run **52053824072** was cancelled before
creating jobs; it did not report a code failure. The source harness completed
**38 cases / 978 fresh-process restarts**, with exactly **4 host invocations /
12 recovery acknowledgements**.

The full **0.0.317** associative-context artifact run is complete: all **448
records** exactly match source, including **17,647 restarts**, **3 invocations**,
and **9 recovery acknowledgements**. The **0.0.320** grouping artifact also
exactly matches all **78 source records / 1,893 restarts**. Neither unfinished
ranges nor unavailable checks are included in these completed counts. Completed
increment/exponent temporary build trees and installed consumers were removed.

A cancellation-lifetime audit found that the constructor registered a host abort
listener which survived failures and rejected restores. **Seven of nine new
checks failed** before the fix. The scheduler now registers its wake listener
only for an active step and always removes it on leaving that step. The run
listener still handles cancellation while paused. Focused lifetime/scheduler/
continuation/descriptor checks pass, as do all **nine Bun checks**. No snapshot
fields changed; format stays 240. Full tests, lint/typechecks and build are running.

Cancellation cleanup passed **41 focused checks**, all **21,159 package tests**,
lint, both typechecks and its isolated build. Completed associative/grouping
consumers and the temporary evidence for versions 0.0.317–0.0.320 were purged
after recording their completed results. Reentry root CI **52053824119** passed.
Numeric-literal publisher **52052990759** passed; its exact registry revision and
downloaded artifact remain to be qualified.

### Abort cleanup delivery and command-byte admission — 2026-12-27

Abort-listener local commit **4946eabaad62** is verified on remote main as
**02af4b27cacbb109b078615d20dd2db4dcef09c5**. Publisher **52054468323** is monitored.
Root CI **52054468380** and Pages **52054468348** were cancelled before jobs ran;
no successful root/Pages result is claimed for this revision.

Numeric-literal **0.0.321** matches its expected source revision/SHA-512 and the
**77-file** payload. Its installed **382 Node checks**, **382 Bun checks**, and
seven background recovery checks passed. Full fresh-process comparison is running.

A command-byte admission audit reproduced **two failures in five new checks**:
shadowed Uint8Array metadata could reserve zero bytes while its overridden
iterator supplied different output. Admission now reads the actual typed-array
brand/byte length and copies its intrinsic iterator after reserving that size.
Plain JSON arrays remain the representation of restored receipts. All **26
focused invocation/descriptor checks** and **five Bun checks** pass, covering
quota failure, immutable checkpoint bytes, view offsets, Buffers, foreign realms
and detached buffers. Full tests, lint/typechecks and the normal package build
are running. The older format-238 source run is complete, so the normal build
can now replace `packages/safe-bash-core-durable/dist` with current format 240.

Command-byte admission passed all **21,164 package tests**, lint, both typechecks
and the normal build. Two source fresh-process cases completed **19 restarts**,
**2 host invocations**, and **6 recovery acknowledgements**, with exact bytes
and pending-byte limits preserved across stdout and redirected stderr.

### Byte-admission delivery and command-result observation — 2026-12-27

Byte-admission local commit **49598a848a2b** is verified on remote main as
**73e85ba13143d90fdb01f2c21eb863c055bb7984**. Publication verification is pending.
Reentry publisher **52053824069** has passed; exact downloaded qualification is
starting.

A completion probe showed that `exitCode` was read once for validation and again
for use. A getter returning 7 and then 300 produced final status 44 instead of
the validated 7. `launchFailure` was likewise observed twice, changing `execfail`
behavior. **Eight of nine new checks failed** before the fix. Completion now
retains the value returned by `validateExitCode` and captures launch metadata
once, after status validation. Focused invocation/exec/background checks and
**nine Bun checks** pass; full validation is running. Snapshot shape remains 240.

Numeric-literal **0.0.321** qualification is complete: all **191 installed
records** exactly match source, including **3,545 restarts**, **2 invocations**
and **6 recovery acknowledgements**. Command-result observation passed **64
focused checks**, and its isolated build passed. Its four-case fresh-process
source harness is starting; installed qualification will follow publication.

Command-result observation passed all **21,173 package tests**, lint and both
typechecks. Its fresh-process source cases cover ordinary, pipeline, background
and exec-replacement completion; their results are being collected separately.
Reentry **0.0.322** matches its expected revision/SHA-512 and **77-file** payload;
its **81 installed Node checks** and seven background recovery checks passed.
Bun and full fresh-process installed comparison are next.

### Completion delivery and file-read byte ownership — 2026-12-27

Command-result local commit **4b4024139023** is verified on remote main as
**98e3fca953cc53e6bfbed5cffb663ce61bf85cb3**. Publisher **52055461402**, root CI
**52055461437**, and Pages **52055461329** are monitored. Its four fresh-process
source cases completed **55 restarts / 4 invocations / 6 recovery acknowledgements**,
retaining exactly one observation of status/launch metadata. The byte-admission
publisher **52055080486** was cancelled while pending, superseded by this newer
revision; downloaded qualification must cover both improvements in a containing
release instead of assuming a byte-admission-only version exists.

File-read results used `result.slice()`, which returns an alias for Node Buffers.
Reusing a Buffer after the backend completed could change bytes before the
completion checkpoint. The same admission path trusted shadowed length/slice
properties and rejected legitimate foreign-realm views. **Five of six new
checks failed** before the fix, including a public `FileReadRecovery` Buffer
case. Accepted reads now validate intrinsic view size and copy native byte
contents into owned Uint8Array storage. **37 focused checks** and **six Bun
checks** pass; full tests, lint/typechecks and the isolated build are running.
No checkpoint fields changed; format stays 240.

File-read byte ownership passed all **21,179 package tests**, lint, both
typechecks and its isolated build. Its fresh-process Buffer recovery scenario
is running; the initial harness count included its own filesystem capture reads,
so that harness was corrected to count execution reads only. No production
change was needed for that counting error.

Reentry **0.0.322** qualification is complete: **81 Node**, **81 Bun**, seven
background recovery checks, and an exact source/artifact match across **38 cases /
978 restarts / 4 invocations / 12 recovery acknowledgements**.

The corrected file-read fresh-process harness passed **18 restarts**, with
**one backend invocation / one recovery acknowledgement**, retaining `held`
after the returned Buffer was reused. Running that harness against the preceding
build reproduced changed input, so it detects the original ownership bug.
Abort-listener publisher **52054468323** passed; exact artifact qualification
remains pending.

### Downloaded command receipts and append-position admission — 2026-12-27

File-read ownership local commit **75a973ed6f5e** is verified on remote main as
**481700789999f2e9089d580a28383080200494ad**. Root CI **52056051991** passed;
publisher **52056051971** and Pages **52056051928** remain under verification.
Their watch encountered GitHub API rate limiting; that is not a package failure.

Abort-listener **0.0.323** qualification is complete: expected source revision,
SHA-512, **77-file payload**, **nine Node**, **nine Bun**, and seven background
recovery checks passed. Completion publisher **52055461402**, root CI
**52055461437**, and Pages **52055461329** passed. Its exact downloaded **0.0.324**
artifact matches **98e3fca953cc53e6bfbed5cffb663ce61bf85cb3**, SHA-512 and the
**77-file payload**. Installed **14 Node**, **14 Bun**, and seven background
checks passed. Fresh-process installed records exactly match source: completion
**4 cases / 55 restarts / 4 invocations / 6 recoveries**; byte admission
**2 cases / 19 restarts / 2 invocations / 6 recoveries**. This containing release
qualifies the earlier superseded byte-admission publication.

Append receipt inspection reproduced **12 failures in 13 new checks**. The core
read `position` twice and could persist a different value from the first
observation, producing a checkpoint rejected on restore. Invalid receipt types
and out-of-range positions also entered state; invalid write counts still
triggered position getters. Append now validates the accepted count first,
captures position once, and validates its bigint range before storing it.
Unknown positions remain supported. Snapshot format stays **240**.

All **21,192 package tests**, **51 focused checks**, **13 Bun checks**, and the
isolated build passed. A test-only optional-property typing correction was
required; lint/typechecks are being rerun. Source fresh-process qualification
passed **2 cases / 46 restarts / 4 invocations / 4 writes / 4 position observations /
12 recovery acknowledgements**, preserving known and unknown positions without
repeating completed appends.

Append receipt lint and both typechecks now pass. No production changes followed
the successful full test/build run; the correction only made test getter types
explicit. Completed 0.0.323 and 0.0.324 installed consumers were purged after
recording their qualification results.

### Input byte storage and append delivery — 2026-12-27

Append receipt local commit **f726ea6de1f** is verified on remote main as
**4a243d8c8910f52434a1313d9bb29e0fef94e4c9**. Workflow discovery remains pending
while the GitHub API rate limit resets at 04:40 UTC; no publication is claimed.

Six new input tests all failed before correction. Stdin used a caller-controlled
iterator, binary source used that iterator when UTF-8 decoding failed, and
foreign-realm Uint8Array inputs were rejected. Source/restore admission now
checks the intrinsic typed-array brand; stdin and undecodable source copy native
byte storage without observing shadowed iterators or lengths. The Buffer test's
mutation initially invoked its own shadowed length through `Buffer.fill`; it now
uses the intrinsic typed-array fill so only runtime observations are counted.

All **21,198 package tests**, **48 focused byte/value checks**, **six Bun checks**,
lint, both typechecks and the isolated build passed. Fresh-process qualification
completed **two cases / 17 restarts / zero iterator observations**, preserving
binary stdin and exact binary source identity. The first harness launch preceded
build completion and failed to find its entrypoint; rerunning after the completed
build passed. Snapshot format remains **240**.

### Live command-write types and downloaded Buffer recovery — 2026-12-27

Input-byte local commit **0971d184ac5** is verified on remote main as
**1c01bf1bb783949334dc5a42234af5ae2d848d81**. CI/publication verification remains
pending the API reset.

A live command could pass an empty JavaScript array whose iterator yielded three
bytes and emit them with **maxPendingBytes: 0**. The queue accepts JSON arrays for
restored receipts, but live commands must honor the Uint8Array output contract.
All **four new checks failed** before the fix. Live writes now check the native
byte-view brand before entering the receipt queue. Invalid admission remains
fatal when the handler catches its rejection, and it never runs an array's
iterator or the following command. Existing restored JSON receipts are unchanged.

All **21,202 package tests**, **30 focused checks**, **four Bun checks**, lint,
both typechecks, and the isolated build passed. The test generator needed an
explicit undefined return type for the installed TypeScript iterator contract;
only that test typing changed after the full test/build run. Fresh-process
qualification passed **two cases / four process launches**, each rejecting the
write after a restored before-command boundary with zero output and no iterator
observations. Format remains **240**.

Downloaded **0.0.325** matches **481700789999f2e9089d580a28383080200494ad**,
SHA-512 and its **77-file payload**. Installed **23 Node**, **23 Bun**, and seven
background recovery checks passed. Its Buffer-reuse record exactly matches
source: **18 restarts / one backend read / one recovery acknowledgement**.
Publisher completion status will still be collected after the API reset;
registry publication and downloaded-artifact verification are established.

### Boundary observer control-flow isolation — 2026-12-27

Live-write type local commit **f63255a3b95** is verified on remote main as
**0b34883608d4a292cbded6882a0f174a17609456**. Publication remains pending.

An observer probe changed its received `before-command` event to `finished`;
`run()` then returned successfully with **zero command calls** and a still-paused
execution. The same event object drove observer delivery and run-loop decisions.
All **three new checks failed** before correction. The loop now retains its own
event and gives the observer a separate structured copy. Changing the observed
kind cannot terminate early, repeat the final boundary, or suppress a requested
pause. No serialized fields changed.

All **21,205 package tests**, **19 focused checks**, **three Bun checks**, and
the isolated build passed. Lint/typechecks are running. Fresh-process recovery
from the first completed command passed across **two process launches**, with
**two total command calls**, exactly **one final observation**, and status **7**
after the observer changed every received event's kind and sequence.

After the API reset, file-read publisher **52056051971** and Pages
**52056051928** both report success; **0.0.325** qualification is complete.
Append root CI **52056963446** and Pages **52056963344** passed. Its publisher
**52056963370** was cancelled before jobs started, so append must be qualified
through a later containing release. Input root CI **52057370129** and write-type
root CI **52057786901** passed; publishers **52057370043** and **52057786796**
are active/pending respectively. No publication success is inferred for them.

Observer tests needed Object.assign for intentionally changing discriminants
that TypeScript correctly narrows after an event-kind check. The corrected
three tests pass; lint/typechecks are rerunning with production code unchanged.

Observer lint and both typechecks now pass. The production change remains the
two-line separation validated by the full tests/build and fresh-process check.
Completed Buffer and command-completion source builds were removed after their
published-artifact qualification.

### Abort-signal cleanup identity — 2026-12-27

Observer local commit **a552e25a73f** is verified on remote main as
**72c47b20274563e5dcab2602a2ab1363b920dfd8**. Root CI **52058224963** passed;
publisher **52058224944** and Pages **52058224906** are monitored. The pending
write-type publisher **52057786796** and Pages **52057786838** were superseded
and cancelled; qualify that fix through a containing release.

A listener probe replaced `options.signal` during an observer callback and
found one listener still retained by the original signal after completion.
Five regression tests all failed, covering observer replacement and command
replacement during run/step on success/failure. Run and scheduler cleanup now
retain the signal used for each listener registration and remove from that same
signal. This is cleanup ownership; it adds no checkpoint fields or configuration.

All **21,210 package tests**, **17 focused checks**, **five Bun checks**, lint,
both typechecks and the isolated build passed. Fresh-process recovery completed
**two launches / two total command calls / one final observation / status 7**,
with both original and replacement signals free of listeners in each process.

Input publisher **52057370043** passed and downloaded **0.0.326** matches
**1c01bf1bb783949334dc5a42234af5ae2d848d81**, SHA-512 and the **77-file payload**.
Installed **19 Node**, **19 Bun**, and seven background recovery checks passed.
Both fresh-process comparisons match source exactly: input **2 cases / 17
restarts / zero iterator observations**; append **2 cases / 46 restarts / 4
invocations / 4 writes / 4 position observations / 12 recoveries**. This containing
release qualifies append despite its superseded individual publisher.

### Constructor stdin ownership after initialization — 2026-12-27

Signal-identity local commit **13d14e34f67** is verified on remote main as
**fc32a3cbd6032fcec60e70100c7dc7a8611c89ac**. Root CI **52058588300** passed;
publisher **52058588344** and Pages **52058588233** are monitored.

A failed constructor imported `SECONDS=1` with `maxPatternSteps=0` after claiming
its borrowed stdin. It threw the budget error but retained the binding in the
provided map and ownership table, so a new execution could not retry with that
handle. Two regressions reproduce this with implicit and supplied binding maps.
Initial additional translation cases did not trigger a constructor error and
were removed rather than treating their incorrect expectations as product bugs.

Initialization now finishes before stdin ownership transfers. Both regressions
pass, retry reads the original data across every boundary, and the successful
execution releases the handle once. All **138 focused checks** and **two Bun
checks** pass; full tests, lint/typechecks and the isolated build are running.
No checkpoint shape changed. The fully qualified **0.0.326** consumer and its
completed source builds/logs were purged after recording their results.

Constructor ownership passed all **21,212 package tests**, lint, both typechecks
and its isolated build. The focused regression checks include restoration after
every successful retry boundary and verify one final release, so no additional
checkpoint representation or recovery protocol was needed.

### Source/catalogue byte accounting — 2026-12-27

Constructor ownership local commit **6eec66d4720** is verified on remote main as
**74e552255d224b87f9a7d8b7549513520621c605**. Root CI **52058954141** passed;
publisher **52058954134** and Pages **52058954038** are monitored. Signal-identity
publisher **52058588344** was superseded while pending; qualify its cleanup fix
through a containing release.

Regular source-file and translation-catalogue reads had separate bulk admission
paths. Shadowed lengths could turn nonempty input into EOF and evade byte limits;
overridden iterators could replace the accepted contents. **Six of eight new
checks failed** before correction. Both paths now validate the native byte-view
brand, account intrinsic byte length and consume native byte storage. The tests
cover accepted content and rejecting insufficient input/read budgets across
interpreter replacement. All **241 focused checks** and **eight Bun checks** pass.
Full tests, lint/typechecks and the normal package build are running; this normal
build refreshes the package's previously older dist tree.

Observer publisher **52058224944**, root CI **52058224963**, and Pages
**52058224906** passed. Exact published version **0.0.327** matches the observer
revision; downloaded qualification is starting and includes the superseded
write-type fix. Input Pages **52057370052** also passed.

Bulk byte admission passed all **21,220 package tests**, lint, both typechecks
and the normal build. Four fresh-process cases completed **eight launches**,
with exactly **two original reads per case** (data and EOF), no shadowed metadata
or iterator observations, and no reads after restoration. The source and MO
catalogue were absent in the restored filesystem; retained input still produced
the original command/translation. Input accounting remained **13 source bytes**
and **272 catalogue bytes** per corresponding case.

Downloaded **0.0.327** qualification is complete: exact observer source revision,
SHA-512, **77-file payload**, **seven Node**, **seven Bun**, and seven background
recovery checks passed. Both fresh-process records exactly match source:
observer **two launches / two commands / one final observation / status 7**;
write-type **two cases / four launches**, each rejecting invalid output with
zero retained bytes and zero iterator observations. This release qualifies the
superseded write-type publisher as well.

### Detached bulk-read views — 2026-12-27

Bulk byte-accounting local commit **27cbeaea0fb** is verified on remote main as
**52ab0842eae9e42c6a02b960887592a6c8385bea**. Root CI **52059440804** passed;
publisher **52059440791** and Pages **52059440860** are monitored.

Two additional regressions reproduced detached Uint8Array results being accepted
as EOF by the bulk source/catalogue loops. An intrinsic zero byte length alone
does not establish a live empty view. Both paths now acquire their native byte
iterator before accepting EOF, which rejects detached storage before later
commands run. Both regressions pass; all **243 focused checks** and **ten Bun
checks** pass. Full tests, lint/typechecks and the normal build are running.
The previously qualified **0.0.327** consumer, source builds and recorded logs
were purged after its results were recorded above.

Detached-view handling passed all **21,222 package tests** and the normal build;
the last typecheck is still running. Signal-identity Pages **52058588233** passed.
Constructor Pages **52058954038** was cancelled while pending; its package
publisher remains active. No failed implementation check is inferred from the
superseded Pages/publication runs.

Detached-view lint and both typechecks now pass; the full **21,222-test** package
and normal build are green. Constructor publisher **52058954134** has completed
successfully. Its exact registry version and downloaded artifact are being
resolved separately; no version is guessed from the publication order.

Detached-read local commit **84511482cb0** is verified on remote main as
**a5b94e8943aaaefa468e31a5a56dfcac142b90f5**. Publisher **52059812871**, root CI
**52059812912**, and Pages **52059812822** are monitored.

Registry resolution confirmed constructor release **0.0.328** at exactly
**74e552255d224b87f9a7d8b7549513520621c605**. One full metadata response was
truncated; retry succeeded. The registry does not support a /latest manifest
endpoint and returns full metadata even with the abbreviated-install Accept
header. Downloaded qualification is running and includes signal-identity cleanup,
whose individual publisher was superseded.

Downloaded **0.0.328** qualification is complete: expected constructor revision,
SHA-512, **77-file payload**, **seven Node**, **seven Bun**, and seven background
recovery checks passed. The signal-identity fresh-process record exactly matches
source (**two launches / two commands / one completion / status 7**) with no
listeners retained on either signal. Constructor tests cover retry with both
implicit and explicit binding maps and restoration at every retry boundary.
This containing release qualifies the superseded signal-identity publisher.

At 2026-12-27 05:00 UTC the 96-hour work window remains active through
2026-12-28 04:51:24 UTC. Implementation is at format **240**, **21,222 passing
package tests**, and a current normal dist build. Bulk-source publication
**52059440791** is active; detached-read publication **52059812871** is pending.
Their downloaded artifacts still require qualification after publication.


### Regular source loading checkpoints — 2026-12-27 05:18 UTC

Three failing regressions showed that a pending regular-file source read blocked
pause and exposed no read/close checkpoints. Source loading now retains its
file descriptor and captured bytes in AST frames. Each backend read uses the
existing prepared/started/done receipts; the complete script remains captured
before source-enter. Explicit close progress preserves release ownership and
ordinary source filesystem-error diagnostics. Invalid backend responses remain
fatal, separately from filesystem read failures. Children launched during a
signal handler discard copied parent loader ownership; a new failing signal
regression established why this is necessary.

Snapshot format is **241**. **21,241 package tests**, lint, both typechecks and
the normal build pass. The new **20-test** source-loading suite also passes Bun.
It covers held-read pause, explicit recovery at each read phase, pipeline
progress, cancellation and KILL, partial-read failure, corrupt checkpoints,
release failures, and nested source/trap launches through background jobs,
pipelines, process substitutions and coprocesses. Existing source restore tests
now transfer retained file bindings. The obsolete test requiring pause to wait
for an entire source read was replaced by the pending-read regression.

Fresh-process verification against the current normal build passed: success
needed **11 launches / three backend reads / three explicit reconciliations /
one release**, retained **65,539 input bytes**, and executed the captured command
once; failure needed **five launches / one read / one reconciliation / one
release**, returned source status 1, and ran no source body. This includes a
multibyte character split across the read boundary. Local source commit
**04a5bb158b24e70dd2ee43ca07c1c6121cc167a2** is verified on remote main as
**4405479270eafe46346bf85acf09631d08a53e83**. Publication remains separate and
must be qualified from its exact downloaded artifact.

Bulk-read release **0.0.329** matches revision
**52ab0842eae9e42c6a02b960887592a6c8385bea**. Downloaded SHA-512 and **77-file
payload** passed; **eight Node**, **eight Bun**, and seven background-recovery
checks passed. Detached-read release **0.0.330** matches revision
**a5b94e8943aaaefa468e31a5a56dfcac142b90f5** with verified SHA-512, **77 files**,
**ten Node**, **ten Bun**, and seven background checks. Both downloaded packages
exactly match the source fresh-process records: four source/catalogue cases,
two launches and two original reads each, no overridden iterator/length
observations, 13 source bytes or 272 catalogue bytes. Restored filesystems lack
the original source/catalogue and issue no repeated reads. Publishers
**52059440791** and **52059812871** passed. The prior receipt Pages run
**52059990018** was cancelled before jobs; root CI **52059990128** passed.

The 96-hour work window remains active until **2026-12-28 04:51:24 UTC**.
Next audit: translation catalogue loading still performs its reads in one
scheduler step; first reproduce pause behavior before changing it.

Source-loading publisher **52061815273**, root CI **52061815366**, and Pages
**52061815159** are monitored.


### Translation catalogue loading checkpoints — 2026-12-27 05:30 UTC

Four failing regressions reproduced blocked pause and missing read/close
boundaries for both ordinary parsed scripts and streamed source units. Catalogue
readers now retain their descriptor, captured bytes and close progress in the
owning AST frame, using the existing file-read recovery protocol. Child launches
discard copied catalogue ownership. Missing catalogues still follow language
fallbacks; filesystem read, invalid response and release failures remain fatal.
Input and catalogue byte limits still apply before commands execute.

Two further failing snapshot tests showed that changing the retained language to
C could leave an impossible live catalogue loader. Validation now requires an
actual selected candidate as well as the correct cursor, byte count, descriptor,
owner and close phase. The existing budget test now runs through the added read
boundaries and still verifies that no command output occurs before rejection.

Format is **242**. The final **21,259 package tests**, lint, both typechecks, and
normal build pass. **18 catalogue tests** also pass Bun. Fresh-process tests for
ordinary and streamed input each complete in **eight launches / two backend
reads / two explicit reconciliations / one release**, with exactly one translated
command and **272 / 289 input bytes** respectively. Restored filesystems lack
the original catalogue path and receive retained descriptor authority explicitly.
Local commit **7fae237a3ed96887ba69f88f23cc1596d66bd0be** is verified on remote main
as **5b047c0afc8fe6a0b2bebbaa177378f2f08f286b**. Its publication still requires
qualification after the owning publisher completes.

Source-loading publication **0.0.331** is fully qualified against exact revision
**4405479270eafe46346bf85acf09631d08a53e83**, downloaded SHA-512 and **77-file
payload**: **60 Node**, **60 Bun**, seven background checks, and an exact match
with both fresh-process source-loading records passed. Its publisher, root CI
and Pages all passed. Source-loading receipt revision
**895b59b3176ff09e96793c01857c4e5615b6dfa0** has passing root CI **52061933769**;
Pages **52061933580** was cancelled.

The 96-hour window remains active. The next read-boundary audit is prompt identity
loading: `/etc/passwd` and `/etc/hostname` still use a bulk read inside the prompt
frame. Reproduce held-read pause before changing that code.

Catalogue publisher **52063011242**, root CI **52063011251**, and Pages
**52063011163** are monitored.


### Prompt identity loading checkpoints — 2026-12-27 05:40 UTC

Four failing tests reproduced blocked pause during hostname/passwd reads and
missing read/close boundaries. Prompt AST frames now retain loading descriptors,
captured bytes, unavailable-read outcomes and close progress. Reads use the
existing prepared/started/done receipts and explicit recovery API. Whitelisted
filesystem errors retain fallback behavior; invalid backend values, other read
failures, cancellation, byte-limit exhaustion and cleanup failures remain fatal.
Child jobs, pipeline stages, process substitutions and coprocesses discard copied
parent loader ownership. Snapshot validation checks the owner, identity cursor,
byte accounting, descriptor, pending read and close/unavailable phases.

Snapshot format is **243**. The final **21,279 package tests**, lint, both
typechecks and normal build pass. All **20 new tests** also pass Bun, including
pending pause, each read recovery phase, exact release behavior, signals,
pipeline progress, corrupt snapshots, cancellation/KILL, and byte budgets that
cannot be raised by restore. Fresh-process hostname and passwd cases each use
**eight launches / two reads / two reconciliations / one release**, retain
**13 / 26 input bytes**, and invoke the command once. Unavailable input recovers
across **five launches / one read / one reconciliation / one release**, retains
zero bytes and invokes the fallback command once. Restored filesystems lack the
original identity paths.

Local commit **217c52b3b521566c025ef98cd5df63e3e036fc45** is verified on remote
main as **cdb4e2f29befcb10aa474d37fb645b496150e0ea**. Publisher **52064181998**,
root CI **52064182033**, and Pages **52064181988** are monitored. Publication
qualification remains pending.

Catalogue publisher **52063011242** initially failed while parsing registry
metadata in the version-selection step, before package checks or upload. Failed
job retry **attempt 2** passed. Root CI **52063011251** passed and Pages
**52063011163** was cancelled. Catalogue receipt revision
**8eaff7931dddf59624b141492d023d2ebd0b346b** has passing root CI **52063151688**;
Pages **52063151656** was cancelled. The exact catalogue artifact is now being
resolved and qualified separately.

Next boundary audit: `#readGlobDirectory` currently reads every directory page
inside one scheduler step and holds its directory handle only in live locals.
A held readdir regression and a retained directory-handle/recovery design are
needed before changing it. The requested 96-hour window is still active.


Downloaded catalogue release **0.0.332** matches exact revision
**5b047c0afc8fe6a0b2bebbaa177378f2f08f286b**, its SHA-512, and the expected
**77-file payload**. **247 Node**, **247 Bun**, seven background-recovery checks,
and exact matches with both fresh-process catalogue records passed. Prompt root
CI **52064182033** passed; its publisher is still running.

Directory and file handles have distinct SafeFS brands. The directory audit must
preserve that distinction, with retained directory authority and explicit page
recovery, rather than pretending directory handles are file handles.

### Prompt artifact verification — 2026-12-27 06:09 UTC

Downloaded prompt-loading release **0.0.333** matches exact revision
**cdb4e2f29befcb10aa474d37fb645b496150e0ea**, its SHA-512 and the expected
**77-file payload**. **236 Node**, **236 Bun**, seven background-recovery checks,
and exact matches with all three fresh-process prompt records passed. Publisher
**52064181998**, root CI **52064182033** and Pages **52064181988** passed.
Receipt revision **df17a37c0d12d7dcbc90e10dd26248058c1429fd** also has passing
root CI **52064500257** and Pages **52064500203**. Prompt-loading consumers,
runners and logs are purged after this record.

Directory page scheduling is implemented locally and undergoing final validation.
The held-read pause regression, explicit recovery, descriptor-table ownership,
cleanup error priority and cycle-cursor tampering have concrete regressions.
The 96-hour window remains active through **2026-12-28 04:51:24 UTC**.

### Retained directory pages — 2026-12-27 06:17 UTC

The held-readdir regression reproduced blocked pause acknowledgment. Directory
handles now have separate `DirectoryBinding` authority, retained page cursors and
prepared/started/done receipts. The scheduler can pause while a page is pending
and run sibling pipeline stages. Restore consumes completed receipts without
reading again, transfers live handle ownership, or requires an explicit
`directoryReadRecoveries` entry for a detached started operation. Directory close
has its own boundary. Raw names, partial unavailable reads, pagination-cycle
progress, cleanup error priority and cumulative quotas survive recovery.

A second failing test caught `/dev/fd` enumeration using the old host descriptor
table after restore; retained device wrappers now follow the current owner.
Copied ancestor frames do not inherit directory ownership. Validation rejects
malformed names/cookies, forged page sizes, cycle-cursor resets, incompatible
owners and quota reservations. Shell recovery callers now pass the retained
`directories` map at directory boundaries.

Snapshot format is **244**. **21,303 package tests**, lint, both typechecks and
normal build pass. The **24 new tests** pass Node and Bun; the combined directory,
unavailable-page and descriptor-directory suites pass **69 tests** in both.
Fresh-process ordinary and partial-unavailable cases each use **eight launches /
two reads / two reconciliations / one release**, retain **two / one entries**, and
invoke the final command once. Their names include a raw `0xff` byte. Restored
filesystems lack the original directory.

Local implementation **d8541645558746103fd496c06200414b41a066d9** is verified on
remote main as **b0417006d7eced65e7d01711859dd760fbcd84a6**. Root CI
**52067097040** passed; Pages **52067096989** was cancelled. Publisher
**52067097010** passed. Downloaded release **0.0.334** matches that exact source
revision, its SHA-512 and the expected **79-file payload**. **194 Node**,
**194 Bun**, seven background-recovery checks, and exact matches with both
fresh-process directory records passed. Directory qualification consumers,
runners and logs are purged after recording the result.
Prompt verification record **2bdddbfb179d45354a6ceb2c134fc709f5b06c03** is verified
on remote main as **8cf34e57f2caf72b3073574a5915a2ea70ae6bc1**, with passing root
CI **52066952300** and Pages **52066952315**.

The next audit has **five failing tests**, currently uncommitted in
`src/file-write-scheduler.test.ts`: held regular writes, held appends and held
builtin output block pause; partial writes and appends perform multiple backend
operations in one scheduler step. No write implementation has been changed.
`#writeFile` keeps partial progress in a local `written` counter and awaits the
whole loop. File output from builtins currently bypasses the shell write queue;
external command writes call the same path from `#advanceInvocation`. The next
implementation must retain each accepted partial outcome and tie pending writes
to their original shell or invocation request, preserve shared file positions,
and explicitly reconcile started writes after a crash. Review command cancellation,
read/write serialization and detached retained files before choosing the receipt
shape. Existing shell-write snapshot validation requires a file write's offset
to be zero and will need to reflect retained partial progress. The 96-hour goal
remains active.


### Retained file output — 2026-12-27 06:55 UTC

File writes and appends now retain their queued owner, partial offset and
prepared/started/done backend receipt. `before-file-write`, `file-write-started`
and `after-file-write` expose each bounded backend call. Held writes acknowledge
pause and permit sibling pipeline progress. Accepted counts advance the shared
file cursor once; output accounting remains cumulative. Fresh restores require
explicit `fileWriteRecoveries` for started operations and accept native backend
write/append results. Completed effects are not repeated. Snapshot format is
**245**; the package remains independent of Safe Bash consumers.

Five initial failures covered blocked pause and multiple backend calls per step.
A deterministic command-failure test also exposed double deferral masking the
original error after a partial write; the original failure now survives while
unsent bytes retire. The final **32 new tests** cover reconciliation, raw bytes,
65,536-byte chunks, shared cursors, cancellation, malformed results, stale live
receipts, snapshot tampering and cumulative reservations. The full run passed
**21,324 tests** before the last eleven cases were added; the final focused group
passes **89 Node / 89 Bun**. Lint, both typechecks and normal build pass.
Fresh-process writes and appends each pass with **seven launches / two backend
writes / two reconciliations / one release**, exactly nineteen output bytes and
one final command invocation. The append retains its existing prefix.

Local source **e950f236ddcc89fbd8601c1094b5856318ea575d** is verified on remote
main as **7a7badb1c04e1d767f32576ca0362e1899d7d022**. Publisher **52070537981**
and root CI **52070538025** passed; Pages **52070537924** was cancelled.
Downloaded release **0.0.335** matches this exact gitHead and SHA-512 and has the
expected **81-file payload**. **89 installed Node / 89 installed Bun**, seven
background-recovery checks, and exact matches with both fresh-process write
records passed. The first installed runner needed its direct Invocation import
pointed at the shipped module; rerunning that corrected consumer passed.
Directory verification revision **f8b1dff27c579db8c062d6044bf26c839428aa86** has
passing root CI **52068075721** and Pages **52068075617**.

Readiness probing is the next active increment: two failing regressions proved
that held `read -t0` observations block pause and sibling pipeline output.
The local implementation retains pending operations and accepted results on AST
frames, including trap polling of the same descriptor and descriptor replacement.
Its full run passes **21,357 tests**, with two additional child/unwind cases
passing afterwards. Three fresh-process readiness values each pass with **four
launches / one probe / one reconciliation / one release** and zero consumed bytes.
This increment is still uncommitted. The 96-hour goal remains active through
**2026-12-28 04:51:24 UTC**.


### Retained file readiness — 2026-12-27 07:08 UTC

Readiness probes now expose `before-file-probe`, `file-probe-started` and
`after-file-probe`. Pending observations acknowledge pause and allow sibling
pipeline work. Completed readiness belongs to its original read AST frame;
traps can poll or read the same retained file independently. Pending opens are
not involved in this release. File replacement, child copies, cancellation and
unwind preserve probe ownership and retire its one-operation reservation.
`fileProbeRecoveries` explicitly reconciles started observations; completed
results are not sampled again. Prepared probes cancelled by KILL never dispatch.
Snapshot format is **246**.

The full run passed **21,357 tests**, followed by two additional child/unwind
cases. The final **24 new tests** and related read/write cases pass **113 Node /
113 Bun** across local and downloaded-package checks. Lint, both typechecks and
normal build pass. Fresh-process ready/blocked/unknown cases each pass with
**four launches / one probe / one reconciliation / one release**, zero consumed
bytes and the expected status. Seven installed background recovery checks pass.

Local source **31388c1b3ea18c9c4119d4f7aebe27718b506dbe** is verified on remote
main as **5af634e4b173d777eadd6c21894702a7bbb46ccb**. Publisher **52071855873**,
root CI **52071855917** and Pages **52071855913** passed. Downloaded release
**0.0.336** matches that exact gitHead, SHA-512 and the expected **83-file payload**;
its three fresh-process records exactly match the local build.
File-output verification record **ae87b2d9ee4439a8f7c8b930ecb0ba9fb58b73c6** is
verified on remote main as **59c477b92c57621aa11c1b3c137af44b457cd6a5**, with
passing root CI **52071787890** and Pages **52071787821**.

The next increment has three reproduced failures: held redirection opens for
`<`, `>` and `>>` blocked pause. An uncommitted file-acquisition implementation is
in progress, with borrowed live openings separate from serializable operation
receipts, explicit uncertain-open reconciliation, retained path/flags/source
handles, and scheduler acceptance before descriptor publication. Its first three
regressions now pass, but restore validation, cancellation, quota, cleanup and
broader suites are unfinished. Do not treat this increment as delivered. The
96-hour goal remains active through **2026-12-28 04:51:24 UTC**.


## Redirection acquisition verified; source acquisition delivered — 2026-12-27

Redirection acquisition now retains prepared/started/done operation receipts,
path bytes, flags, permissions and descriptor-source authority. It exposes
`before-file-open`, `file-open-started`, `after-file-open` and cancellation
boundaries. Live recovery transfers `fileOpenings`; detached recovery requires
explicit `fileOpenRecoveries` for uncertain acquisitions. Completed acquisitions
publish their retained file under the operation ID without reopening or
retruncating the path. Quotas, KILL, late results and cleanup preserve ownership.
Invalid recovery results fail execution before subsequent commands. Format **247**.

The full run passed **21,382 tests**, followed by the sibling-pipeline regression.
The final group, including **24 new tests**, passed **97 Node / 97 Bun** locally
and against the downloaded package. Lint, both typechecks and build passed.
Four fresh-process cases (`<`, `>`, `>>`, `<>`) each passed with **four launches /
one acquisition / one reconciliation / one release / one final command** and
exact filesystem bytes. Installed results match the local build. Seven installed
background recovery checks passed.

Local source **81c965e34b21fef18ff7feeece4498dc7164bcd7** is verified on remote
main as **70c65ab2fca7289f0c5d4640d09803a41a6d5f59**. Publisher **52074778918**,
root CI **52074778945** and Pages **52074778952** passed. Downloaded release
**0.0.337** matches the exact gitHead and SHA-512 and has the expected **85-file
payload**. The broad test migration supplies the newly borrowed opening map;
the package remains disconnected from consumers and root workspaces.

The next atomic source-acquisition change is committed locally as
**9d1ebc9ada24fb2d9f5acdb2cebe5fca2754c35c**, verified on remote main as
**53b0947e7decdae3f24a2b5fb3a17beb4395aa6c**. It adds retained PATH selection and
candidate progress, with the same opening receipts and cancellation cleanup.
Format **248**. Its full run passed **21,385 tests**, then eleven added recovery,
signal, cancellation and sibling tests brought the focused group to **100 Node /
100 Bun**, including **13 new tests**. Lint, typechecks and build passed. Three
fresh-process cases (`source`, `.`, PATH lookup) each passed with four launches,
one acquisition, one reconciliation, one release and one sourced command.
Publisher **52075735401**, root **52075736696** and Pages **52075735355** are
still pending verification; no source-acquisition release is yet qualified.

Two further failures reproduced blocked prompt identity opens (`/etc/hostname`
and `/etc/passwd`). Their uncommitted acquisition change now passes the initial
**201-test** focused group. It is not delivered. The goal remains active through
**2026-12-28 04:51:24 UTC**.


## Source and prompt acquisition releases verified — 2026-12-27

Source-acquisition release **0.0.338** is now downloaded and qualified. Its
`gitHead` is **53b0947e7decdae3f24a2b5fb3a17beb4395aa6c**, its SHA-512 matches,
and its **87-file payload** contains only the expected runtime distribution.
The exact artifact passes **100 installed Node / 100 installed Bun** checks and
seven background recovery checks. Its source, dot and PATH fresh-process records
match the local build exactly. Publisher **52075735401**, root **52075736696**
and Pages **52075735355** passed.

Prompt identity acquisition for `/etc/hostname` and `/etc/passwd` now uses the
same prepared/started/done receipts, `fileOpenings` live authority and explicit
`fileOpenRecoveries`. KILL cancels acquisition before the enclosing command;
unavailable results retain fallback selection and unexpected backend failures
remain fatal. Format **249**. The full suite passed **21,411 tests**. The focused
**214 Node / 214 Bun** group includes **15 new tests**, and lint, both typechecks
and build passed. Two fresh-process identity cases each pass with **four launches /
one acquisition / one reconciliation / one release / one command** and exact
expanded values.

Local prompt source **79a47c7d2e319b05f3d562122eda7019f4003682** is verified on
remote main as **1e53c1cfbfc326e5f15df9cf01dd8513ecb33262**. Publisher
**52076403525** and root **52076403647** passed; Pages **52076403534** was
cancelled. Downloaded release **0.0.339** matches the source commit and SHA-512,
has the expected **87-file payload**, and passes **214 installed Node / 214
installed Bun** checks plus seven background recovery checks. Its two fresh
identity records exactly match the local build.

Verification commit **1f6336aceb8177724601ae7eb27167870f7b1db9** is verified on
remote main as **03567b0102a4b298ae27460f56429c472071de95**; root **52076014589**
and Pages **52076014500** passed.

Catalogue acquisition is committed locally as
**89ed42c53546fbf52c805f0feb6985bad4fb5167**, verified on remote main as
**7572d4449efb4d37a6963166aa08857bbf152dbc**. Format **250** retains locale-selected
opening ownership in ordinary scripts and streamed source frames. The full run
passed **21,427 tests**, followed by four fallback/late-handle cases; **20 new
tests** are included in **274 Node / 274 Bun** focused checks. Lint, both
typechecks, build and two four-process checks passed. Each fresh process sequence
performs one acquisition, reconciliation, release and translated command.
Publisher **52077109793** is still running; root **52077109762** passed. No
catalogue release is yet qualified.

Directory acquisition has two reproduced pause failures, during lookup and
opendir. An uncommitted format-251 implementation now passes its initial pause,
explicit recovery, cancellation, late-handle, validation and quota cases. It
adds borrowed `directoryOpenings` and explicit `directoryOpenRecoveries`, and
migrates live-restore fixtures to pass the new authority. The first full run found
two missed fixture authorities and one insufficient step bound; those are fixed
and a second full run is underway. Do not treat this increment as delivered.
The goal remains active through **2026-12-28 04:51:24 UTC**.


## Catalogue and directory acquisition verified — 2026-12-27

Catalogue release **0.0.340** is downloaded and qualified. Its `gitHead` is
**7572d4449efb4d37a6963166aa08857bbf152dbc**, its SHA-512 matches, and its
**87-file payload** contains the expected runtime distribution. The artifact
passes **274 installed Node / 274 installed Bun** checks and seven background
recovery checks. Its two four-process catalogue records match the local build.
Publisher **52077109793** and root **52077109762** passed. Source/prompt
verification commit **3b69aae02d5** is verified on remote main as
**c086303571df0d0c9898e941ecb40b728c0aba43**; Pages **52078190902** passed and
root **52078191000** was cancelled in the queue.

Directory acquisition exposes prepared/started/done and cancellation boundaries,
retains exact path bytes and borrowed `directoryOpenings`, and requires explicit
`directoryOpenRecoveries` for uncertain detached acquisitions. Lookup and opendir
can remain pending while pause is acknowledged and sibling stages advance. Late
handles are released, stale owners are rejected, invalid recovery results fail
execution, and request reservations carry through restore. Format **251**.

The corrected full run passed **21,443 tests**, followed by four final ownership,
validation and sibling cases. The focused group passed **85 Node / 85 Bun**;
lint, both typechecks and build passed. Two four-process cases preserve text and
raw-byte paths with one acquisition, one reconciliation, one release and one
command. Local source **ec29d87c8109f47c9d2880aa53566d9d3eb859fc** is verified on
remote main as **eb56888b5a271717a7a701f647dc811372e2befa**. Publisher
**52078893242**, root **52078893249** and Pages **52078893174** passed.
Downloaded release **0.0.341** matches that revision and SHA-512, contains the
expected **89-file payload**, and passes **94 installed Node / 94 installed Bun**
checks plus seven background recovery checks. Its two fresh-process records match
the local build exactly.

The next increment reproduced two blocked pauses during literal-suffix and
recursive-glob inspection. Its uncommitted format-252 implementation has passed
**21,469 tests** and four fresh-process cases. Two additional quota/late-result
cases and a strict result-shape regression now pass in the **144-check** focused
group. Final lint/build and delivery remain pending. Do not treat this increment
as released. The 96-hour goal remains active through **2026-12-28 04:51:24 UTC**.


## Pathname inspection and directory release verified — 2026-12-27

Pathname inspection now exposes prepared/started/done and cancellation receipts
for literal suffixes and recursive-glob candidates. Lookup and temporary-reference
cleanup can remain pending while pause is acknowledged. Accepted file types and
missing-path outcomes survive restore without querying the path again. Live
`globStats` transfer ownership; detached started observations require explicit
`globStatRecoveries`. Snapshot validation rejects forged paths, owners, quotas
and non-string result shapes. Format **252**.

The full run passed **21,469 tests**, followed by two added quota/late-result
cases and a strict result-shape regression. The final group passed **144 Node /
144 Bun** with **24 new tests**; lint, both typechecks and build passed. Four
fresh-process cases (text, bytes, missing, trailing slash) each use four launches,
one inspection, one reconciliation and one command. Local source
**b6f52bceca5ae1ef97a22035cf180b1c6e3b33e5** is verified on remote main as
**2a20f3c30cc1a6ad6070d876b856fca5549bfa2d**. Publisher **52080142337**, root
**52080142339** and Pages **52080142425** passed. Downloaded release **0.0.342**
matches the exact revision and SHA-512, contains **91 runtime payload files**,
and passes **144 installed Node / 144 installed Bun** checks plus seven background
recovery checks. All four installed fresh-process records match the local build.

Directory release now exposes `before-directory-close`, `directory-close-started`
and `after-directory-close`. Pending release and lookup-reference cleanup allow
pause and sibling progress. Started closes transfer with their live directory
bindings or explicit `directoryCloseRecoveries`; accepted closes require no live
handle. KILL retains cleanup, errors remain fatal without repeat release, and
stale ownership/invalid recovery results reject. Format **253**.

The corrected full run passed **21,483 tests**. The focused group, including
**12 new tests**, passed **112 Node / 112 Bun**; lint, both typechecks and build
passed. Text and byte-entry fresh-process cases each use four launches, one
release, one reconciliation and one command. Local source
**d25453daef2718f2b587365577effd6304a3c858** is verified on remote main as
**feba0c4e3e98015a7092e0cd2324ebd799c8f39b**. Publisher **52081266318**, root
**52081266272** and Pages **52081266246** passed. Downloaded release **0.0.343**
matches the revision and SHA-512, contains **93 runtime payload files**, and passes
**112 installed Node / 112 installed Bun** checks plus seven background recovery
checks. Both installed fresh-process records exactly match the local build.

Catalogue/directory verification commit **ee6eb180732** is verified on remote
main as **425073378c72cfe042b556b6cd712edf5d666d84**, with passing root
**52080066258** and Pages **52080066246**.

File release is the next uncommitted increment. Four initial held release/forget
cases reproduced blocked pause in redirection and source loading. Format **254**
now retains started/done close receipts and explicit `fileCloseRecoveries`, with
accepted releases requiring no live file handle. A separate failing regression
caught command reordering during retained cleanup; the collector now preserves
its previous ordering while allowing pause. Stage-owned release allows sibling
progress. The first full run passed **21,497 of 21,499 tests**; two old close-timing
assertions have been updated. A corrected full run is underway. The **21 new
file-close tests** pass, including KILL, detached recovery, stale owners, invalid
reconciliation and fatal release without retry. Final broad checks, fresh-process
verification and delivery remain outstanding. The 96-hour goal remains active
through **2026-12-28 04:51:24 UTC**.

## File release verified — 2026-12-27

File release now exposes `before-close`, `file-close-started` and
`after-file-close`, retaining started/done receipts and explicit
`fileCloseRecoveries` through pause and cancellation. Accepted closes restore
without file handles or repeated release. Retained global cleanup preserves
command ordering; stage-owned cleanup permits sibling pipeline progress. Snapshot
format **254** validates release ownership, including streamed catalogue handles.

The final full run passed **21,504 tests**. The focused group passed **162 Node /
162 Bun** checks; lint, both typechecks and build passed. Five fresh-process cases
(redirection, source, prompt, catalogue and streamed catalogue) each use four
launches, one release, one reconciliation and one final command. Local source
**9f311cb6dc36dd0367f84cf8d86341eebe8f4bbd** is verified on remote main as
**10f6a5784e98dc2c21c5819098fd67db1685eba6**. Publisher **52082729966**, root
**52082730048** and Pages **52082729867** passed. Downloaded release **0.0.344**
matches that revision and SHA-512, contains **95 runtime payload files**, and
passes **162 installed Node / 162 installed Bun** checks plus seven background
recovery checks. All five installed fresh-process records match the local build.
The preceding verification-doc delivery **95a2f429c4c401827530ba052b04a73c9beba260**
also has passing root **52082538512** and Pages **52082538505** checks.

Descriptor resolution is the next increment. Four held lookup/forget regressions
reproduced blocked pause before redirection and source acquisition. Format **255**
now retains prepared/started/accepted resolution receipts, canonical path bytes,
explicit detached recovery, quotas and cancellation cleanup. A prepared-copy
regression exposed swallowed stale-ownership errors; these now remain fatal.
The initial corrected full run passed **21,538 tests**. The final focused group
passes **90 Node / 90 Bun** checks, including six subsequent ownership, quota and
signal cases. Four fresh-process cases pass. Final checks and delivery remain
pending; this increment is not yet released. Continue the 96-hour goal through
**2026-12-28 04:51:24 UTC**.

Descriptor-resolution final checks passed: **21,544 full-suite tests**, **90
focused Node / 90 Bun** checks, lint, both typechecks and build. Four separate
process recovery cases (redirection, source, raw operand bytes and denied lookup)
each perform one resolution, one reconciliation and one final command across
four launches. Prepared forks now reject transferred authority before shell
error handling can swallow the ownership failure. This source increment is ready
for delivery; publication verification will follow.

The next concrete gap is directory change: held `lookup`, `access` and `forget`
each prevent `cd` from acknowledging pause. The three-case reproduction completes
cleanly only after the backend is released, then fails the pending-pause assertion.
Move directory-change progress, including logical parent checks and directory-stack
callers, into AST frames and retain filesystem observation receipts before changing
cwd or shell variables.

## Descriptor resolution verified — 2026-12-27

Local source **3bde0ce25c6** is verified on remote main as
**4ce8abf28fd1118ea9766846b1ba6437a79f3565**. Publisher **52084589656**, root
**52084589607** and Pages **52084589573** passed. Downloaded release **0.0.345**
matches that revision and SHA-512, contains **97 runtime payload files**, and
passes **90 installed Node / 90 installed Bun** checks plus seven background
recovery checks. All four installed fresh-process records match the local build.
The file-release verification document is verified on remote main as
**c974191099f2597cfbeef17e06305539cef29e11**, with passing root **52084438026**
and Pages **52084437939** checks.

Directory changes are now the uncommitted increment. Nine failing regressions
covered `cd`, `pushd` and `popd` during lookup, search permission and reference
cleanup. Explicit AST frames now retain candidate searches, logical-parent
traversal, cwd publication and pending stack mutations. Format **256** retains
prepared/started/accepted directory-check receipts with live transfer and explicit
detached reconciliation. KILL preserves the old cwd before publication and the
new cwd afterward; pending checks allow sibling pipeline progress.

The first full run passed **21,552 of 21,553 tests**; the only failure was a fixed
step limit that did not include the new boundaries. That case now passes. The
expanded group passes **67 Node / 67 Bun** checks. Additional failing regressions
caught an accepted string status in completed frames and changed cleanup-error
precedence when authorization also failed; both are fixed. Final full checks,
fresh-process verification and delivery remain pending. Continue the goal through
**2026-12-28 04:51:24 UTC**.

Directory-change final checks passed: **21,595 full-suite tests**, **67 focused
Node / 67 Bun** checks, lint, both typechecks and build. Five fresh-process cases
(logical parents, physical paths, pushd, popd and denied authorization) each use
four launches. Every selected check runs once, including the logical parent's
separate final-directory check; each case reconciles once and runs one final
command. This increment is ready for delivery; publication remains to be verified.

## Directory-change delivery and predicate checks — 2026-12-27

Directory-change source **66a17f6dba9** is verified on remote main as
**52a1a303aa72f146f14735023890cb21379c7663**. Root **52086138600** passed;
publisher **52086138695** and Pages **52086138629** remain under observation.
Publication and downloaded-artifact verification are still outstanding. The
preceding verification document is verified on remote main as
**faebf0b145a27ab448e02b5bc71abb235237cbdd**, with passing root **52086078236**
and Pages **52086078184** checks.

Four failing regressions then reproduced blocked pause in filesystem predicates:
pathname lookup, search/access checking, retained file metadata and reference
cleanup. Format **257** now retains prepared/started/accepted predicate receipts,
raw operands, cwd, cancellation cleanup and explicit detached reconciliation.
Filesystem observation follows transferred descriptor authority; accepted true
and false results do not repeat filesystem calls. Boolean short-circuiting and
sibling pipeline progress remain intact.

The full run passed **21,599 tests**, followed by **26 added cases** covered in
**72 focused Node / 72 Bun** checks. Lint, both typechecks and build passed.
Four fresh-process cases (existing file, denied access, raw filename and inode
identity) each use four launches, one observation, one reconciliation and one
final command. This predicate increment is ready for delivery; it is not yet
published. Continue the goal through **2026-12-28 04:51:24 UTC**.

## Directory-change release verified — 2026-12-27

Publisher **52086138695**, root **52086138600** and Pages **52086138629** passed.
Downloaded directory-change release **0.0.346** matches remote source
**52a1a303aa72f146f14735023890cb21379c7663** and SHA-512, contains **101 runtime
payload files**, and passes **67 installed Node / 67 installed Bun** checks plus
seven background recovery checks. All five installed fresh-process records match
the local build.

Predicate source **f277b888a52** is verified on remote main as
**ffa2226ba38eef8c68c84ecb0042d82c13ff1fa0**. Root **52087259041** passed;
publisher **52087258553** and Pages **52087258584** remain under observation.
Its downloaded-artifact verification is outstanding.

A complete Bun portability run found a reproducible fixture discrepancy:
Bun **1.4.2** rewrites Unicode in the raw template `\🙂\é` into escaped Unicode
source text before the shell parser receives it. A standalone Node/Bun comparison
confirmed the differing code points. The ANSI-C fixture now uses an equivalent
ordinary string literal, which has identical input bytes on both runtimes.
Its **10 Node / 10 Bun** tests and focused ESLint check pass. This changes only the
fixture. The full Bun run and correction delivery remain under observation.


## Predicate release verified and directory bindings — 2026-12-27

Downloaded release **0.0.347** matches remote source
**ffa2226ba38eef8c68c84ecb0042d82c13ff1fa0** and SHA-512, contains **103 runtime
payload files**, and passes **72 installed Node / 72 installed Bun** checks plus
seven background recovery checks. All four installed fresh-process records match
the local build. Publisher **52087258553**, root **52087259041** and Pages
**52087258584** passed.

The Bun fixture correction **f30b1332652** is verified on remote main as
**bf8e49cb192a8e24038d6280d79ab40718a981a8**. Its corrected full Bun run passes
**21,625 tests across 435 files**. Root **52087551726** passed; publisher
**52087551604** remains under observation. Downloaded-artifact verification of
that revision remains pending.

The corrected directory reference harness registers printf and matches Bash on
all ten path-resolution cases. An independent attribute audit reproduced improper
PWD/OLDPWD nameref overwrites and missing integer assignment semantics. The new
regressions fail both directly and with restoration at every boundary. Format
**258** now retains cwd publication, previous PWD, separate variable assignments,
nameref selection and arithmetic progress. The first **109 focused tests** pass;
extra cancellation, validation and nested-command tests, the full suite and lint
are running. No source delivery or publication claim is made for this increment.

The expanded manual audit also exposed separate temporary-assignment discrepancies:
a readonly nameref prefix is incorrectly rejected by its root attribute, and a
prefix targeting a readonly referent is admitted. Reproduce these independently
and repair their generic assignment behavior after the directory-binding increment.
Continue the goal through **2026-12-28 04:51:24 UTC**.


The directory-binding full run initially passed **21,672 tests**. Fresh-process
restores of index increment and integer conversion each use three launches,
retain exactly one mutation and execute the final command once. A final manual
comparison then reproduced the distinction between null array slots and empty
strings, and Bash's successful cd status after an invalid nameref subscript.
The implementation now retains null slots and preserves that status; the
expanded group passes **136 Bun tests**. Final full/lint/build checks are running.

One further generic nameref follow-up is concretely reproduced: with
`local -n a=a OLDPWD="a[1]"`, directory binding overwrites the local array-name
reference rather than the saved outer array. The standalone reproduction is
currently `out/durable-directory-binding-null-arrays.mjs` (third case). Fix root
selection in the shared binding path with separate failing tests after delivery.


Directory-binding final checks passed: **21,694 full-suite tests**, **136 focused
Bun tests**, lint, both typechecks and build. The final build also passes both
three-launch fresh-process assignment checks. This increment is ready for delivery.

Fixture-correction publisher **52087551604**, root **52087551726** and Pages
**52087551603** passed. Downloaded release **0.0.348** matches remote revision
**bf8e49cb192a8e24038d6280d79ab40718a981a8** and SHA-512, contains **103 runtime
payload files**, and passes **82 installed Node / 82 installed Bun** tests,
seven background recovery checks and four fresh-process predicate cases matching
the local results.


## Directory-binding delivery and temporary namerefs — 2026-12-27

Directory-binding local commit **2c82d12064d** is verified on remote main as
**ca8a3c162b3f5c61d85de27b71d24a5be89307fb**. Root **52089625071** and Pages
**52089625101** passed. Publisher **52089625076** remains under observation;
its downloaded-artifact verification remains outstanding.

An independent environment comparison reproduced scalar nameref prefix errors:
`ref=value command` passed `ref` rather than its resolved target to the command,
rejected a readonly reference whose target was writable, and admitted a writable
reference whose target was readonly. **18 of 28 initial regression executions**
failed. Format **259** retains the selected destination in the word frame before
value expansion and uses it for temporary values, appends and readonly checking.

The first full run caught two existing export/readonly regressions. Bash confirms
that operations through a reference into a temporary binding must leave the outer
binding intact; directly naming the temporary target can retain it. Expanded
recorded fixtures cover that distinction, multiple declaration operands, requested
integer/case attributes, shell functions, eval and outer local bindings. **221
focused Node tests** currently pass; final expanded/full checks are outstanding.
The separate generic self-referencing array-root follow-up remains pending.


## Directory-binding release verified — 2026-12-27

Publisher **52089625076**, root **52089625071** and Pages **52089625101** passed.
Downloaded release **0.0.349** matches remote source
**ca8a3c162b3f5c61d85de27b71d24a5be89307fb** and SHA-512, contains **103 runtime
payload files**, and passes **136 installed Node / 136 installed Bun** tests plus
seven background recovery checks. Both installed three-launch assignment checks
match the local build.

The temporary-nameref full run found one remaining regression: `+i` on a temporary
declaration must preserve the outer integer attribute when retaining the result.
Bash confirms the existing test's expectation; the implementation now preserves
that attribute. A targeted audit then reproduced combined case attributes during
retention (for example `lu`, `cl` and `cu`). Sixteen additional executions failed.
The snapshot and attribute operations now retain canonical combinations, conversion
precedence, individual removal, and local/global/subshell scope. Final full checks,
lint, build and expanded Bun checks are running. The prefix-substitution
fresh-process check used four launches, one effect, one command invocation and the
correct target environment without modifying the outer variable; repeat it against
the final build after the attribute changes.


Temporary-nameref final checks passed: **21,808 full-suite tests**, **493 focused
Bun tests**, lint, both typechecks and build. Ordered recorded fixtures pass
**102 focused tests**. The final build's fresh-process check uses four launches,
one substitution effect and one command invocation, passes `{target:"value"}`
to the command and leaves the outer target unset. Format **259** is ready for
scoped delivery; the generic array-root follow-up remains pending.


## Temporary-nameref delivery and local array roots — 2026-12-27

Temporary-nameref local commit **70782efaa9a** is verified on remote main as
**8db659e70c402c53c2f763c853f512873090669a**. Root **52091535209** and Pages
**52091535039** passed; publisher **52091535065** remains under observation.
Downloaded-artifact verification remains pending.

The generic array-root reproduction failed **18 of 26 initial executions**. Local
references now resolve an array's root and retain the selected outer scope before
subscript expansion. Expanded fixtures caught six append failures: export was
reading the visible nameref instead of the saved outer array. That read now follows
the retained binding. **88 focused Node** and **420 focused Bun** checks pass,
including invalid ownership snapshots and KILL before subscript side effects.
Format **260** is under final full-suite/lint/build verification. The first broad
run caught an accidental conditional edit and a TypeScript narrowing error; both
were corrected, and all checks are being repeated against the final source.

Further reproduced cases remain: arithmetic writes through a self-referencing
local array root; global array-root nameref conversion (Bash removes the root
nameref attribute); readonly array-element unset through a nameref. Recorded
manual comparisons are in `out/durable-array-root-audit.log`. Keep these as
separate test-first increments after this delivery.


Local-array-root final checks passed: **21,896 full-suite tests**, **420 focused
Bun tests**, lint, both typechecks and build. Fresh-process verification uses four
launches, invokes the subscript command exactly once and updates the outer array
once. The scoped format-260 increment is ready for delivery.


## Temporary-nameref release and arithmetic roots — 2026-12-27

Publisher **52091535065**, root **52091535209** and Pages **52091535039** passed.
Downloaded release **0.0.350** matches remote source
**8db659e70c402c53c2f763c853f512873090669a** and SHA-512, contains **103 runtime
payload files**, and passes **493 installed Node / 493 installed Bun** tests plus
seven background recovery checks. The installed four-launch prefix-substitution
check matches the local build.

Local-array-root commit **827939603b2** is verified on remote main as
**96ef26a72f0023e6a5d44cf64499ebc9079586cc**. Root **52092378665** passed;
publisher **52092378650** and Pages **52092378558** remain under observation.
Downloaded-artifact verification remains pending.

The arithmetic-root reproduction failed **48 of 56 initial executions**. Local
array references now retain the resolved root and hidden outer binding separately
for reads and writes. Format **261** passes **108 focused Node tests**, including
repeated subscript increments, associative keys, nested functions, subshells,
outer declaration replacement, nounset, malformed ownership and KILL after index
side effects but before the destination write. The initial focused Bun group
passes **205 tests**. Full-suite, lint/build and fresh-process checks are pending.
The global root-conversion and readonly-unset follow-ups remain outstanding.


Arithmetic-root final checks passed: **22,002 full-suite tests**, **108 final
focused Node tests** (including two later cancellation/ownership additions),
**205 focused Bun tests** plus the final **108-test Bun rerun**, lint, both
typechecks and build. Four fresh processes preserve two distinct subscript
command effects and produce the expected outer array `[3, 10]`. Format **261**
is ready for scoped delivery.


## Local-root release verified and global-root follow-up — 2026-12-27

Publisher **52092378650**, root **52092378665** and Pages **52092378558** passed.
Downloaded release **0.0.351** matches remote source
**96ef26a72f0023e6a5d44cf64499ebc9079586cc** and SHA-512, contains **103 runtime
payload files**, and passes **420 installed Node / 420 installed Bun** tests plus
seven background recovery checks. The installed four-launch local-root check
matches the source build.

Arithmetic-root commit **113ca265b1d** is verified on remote main as
**a07a662034ceda4e144b00d2039decb2a21555b8**. Root **52092871038** passed;
publisher **52092871058** and Pages **52092871073** remain under observation.
Downloaded-artifact verification remains pending.

Global-root cases failed **86 initial executions**. Writes now clear the root
nameref before evaluating its subscript; arithmetic reads follow the referenced
array. Element unset resolves nested roots without converting them. Further
recorded cases reproduced readonly element removal through bare nameref operands
and scalar element no-ops; direct element syntax retains readonly checks. A bare
nameref can remove scalar element zero and its readonly attribute. Format **262**
is in progress. **188 focused checks** now pass, including cancellation after
conversion but before index effects.

The first full run caught overly broad negative-scalar handling, duplicate
self-reference warnings and conversion during descriptor reads. The correction
limits scalar handling to assigning reference frames, avoids resolving direct
unset roots twice and preserves read-only select/descriptor paths. Final broad
checks and fresh-process verification remain pending.


The narrowed global-root implementation passed **22,192 full-suite tests**,
**667 focused regression checks**, **533 focused Bun tests**, lint/typechecks
and build. Fresh-process conversion preserves two distinct subscript effects,
leaves the original array `[3, 4]` unchanged and writes `[10]` into the converted
root. A follow-up declaration audit then exposed **20 failing executions** for
nonassigning export/readonly operands and attributed declarations. These now
preserve references or follow the referenced array according to Bash; the
expanded **220 focused tests** pass. Full checks are running again against this
final declaration correction. No delivery claim is made yet.

A separate manual audit reproduced stale case/trace attributes after scalar
element-zero removal through a nameref: six of ten cases differed. Export and
integer attributes already clear correctly. Keep the next increment test-first;
reproduction and recorded expected values are in
`out/durable-scalar-unset-attribute-audit.log`.


Global-root final checks passed: **22,224 full-suite tests**, **565 focused Bun
tests**, lint, both typechecks and build. The rebuilt four-launch conversion
check still preserves exactly two subscript commands and produces `[3, 4, 10]`
across the original and converted arrays. Format **262** is ready for delivery.
The next scalar element-attribute regressions have been added separately and
remain failing; they are excluded from this scoped commit.


## Arithmetic release verified and scalar attribute cleanup — 2026-12-27

Publisher **52092871058** and root **52092871038** passed. Pages **52092871073**
was cancelled in favor of a newer run. Downloaded release **0.0.352** matches
remote source **a07a662034ceda4e144b00d2039decb2a21555b8** and SHA-512, contains
**103 runtime payload files**, and passes **207 installed Node / 207 installed
Bun** tests plus seven background recovery checks. The installed four-launch
arithmetic check matches the source build.

Global-root commit **ab098d64441** is verified on remote main as
**b1a02c26c2c55ff33a9b713fb2a2d7e20aa88e14**. Publisher **52094486482**,
root **52094486518** and Pages **52094486446** remain under observation;
downloaded-artifact verification remains pending.

Scalar element-attribute removal failed **12 of 20 initial executions**. Deleting
a scalar now clears case/trace attributes along with readonly/nameref attributes.
Expanded checks caught a scope distinction: a self-referencing local over an outer
scalar removes the local reference and preserves the outer variable. Array
elements continue to use the selected outer array. Format **263** passes **78
focused checks**, including preserved array attributes, global/local/subshell
scopes, combined flags and KILL before removal. Full checks, lint/build, Bun and
fresh-process verification remain pending.


Scalar cleanup now passes **22,302 full-suite tests**, **422 focused Bun tests**
and both three-launch fresh-process scenarios: ordinary removal clears attributes
and yields `new`; self-referencing local removal leaves outer `OLD` intact.
Build, lint and both final typechecks passed. Format **263** is ready for scoped
delivery. Global-root root **52094486518** and Pages **52094486446** passed;
publisher **52094486482** remains in progress.

A separate nested-root audit reproduced six differences across sixteen cases:
local array references whose root itself points at an array element can overwrite
the local root instead of rejecting; arithmetic writes through unresolved local
cycles can also convert the root; nested/circular element unset can delete the
reference itself. Recorded comparisons are in
`out/durable-nested-array-root-audit.log`. Reproduce in committed regression tests
and fix as the next atomic increment after scalar cleanup delivery.


## Global-root release verified and nested-root recovery — 2026-12-27

Publisher **52094486482**, root **52094486518** and Pages **52094486446** passed.
Downloaded release **0.0.353** matches remote source
**b1a02c26c2c55ff33a9b713fb2a2d7e20aa88e14** and SHA-512, contains **103 runtime
payload files**, and passes **565 installed Node / 565 installed Bun** tests plus
seven background recovery checks. Four fresh processes preserve both subscript
commands exactly once and retain the original and converted arrays.

Scalar cleanup commit **6c7e8e399b2** is verified on remote main as
**e60f4dd7231eeed76a402ceff7c8d300132cd48a**. Root **52095276712** and Pages
**52095276727** passed. Publisher **52095276690** remains in progress; downloaded
artifact verification is pending.

Nested-root regressions reproduced **12 initial failures**. Expanded fixtures
cover reads, writes, declarations, nounset, circular roots and subscript effects.
Bash evaluates a rejected assignment subscript before reporting its invalid root;
unset skips that subscript. The AST reference frame now retains the rejected root
through expansion and recovery, preserving effects without converting/deleting
the reference. Rejected arithmetic reads yield zero or the nounset error.

The first full run caught two direct-reference regressions and three KILL unwind
validation failures. Direct syntax retains its existing resolution; terminal
signal unwinds can remove the reference child while retaining the interrupted
frame. TERM reproduced the same validation gap and is covered too. Format **264**
is in progress. Final full checks, lint/build, Bun and fresh-process verification
remain pending.


The corrected nested-root suite passed **22,493 full tests**, then a 32-case
declaration audit reproduced a remaining readonly status mismatch. Rejected
readonly assignments now retain subscript effects and failure status; circular
readonly roots keep their no-op result. The expanded focused suite and final
broad checks are running. Three fresh processes already preserve one subscript
command and the untouched array `[3, 4]`; this will be repeated on the final build.
Publisher **52095276690** passed; release **0.0.354** artifact verification is
running.


Release **0.0.354** is verified against source
**e60f4dd7231eeed76a402ceff7c8d300132cd48a**, SHA-512 and **103 runtime payload
files**. Installed checks pass **422 Node / 422 Bun** tests, seven background
recovery checks, and both three-launch scalar cleanup scenarios (`new`, `OLD`).
All three owning/root/Pages workflows passed.

Final nested-root focused checks pass **275 Node** tests and **769 Bun** tests.
A separate 48-case audit found eight differences for `@`/`*` arithmetic subscripts
through nested/circular roots: the runtime exits the shell where Bash keeps
executing. Recorded comparisons are in
`out/durable-nested-root-subscript-audit.log`. Keep this as the next test-first
increment after the current ordinary-root fix is delivered.


Format **264** passes **22,559 full-suite tests**, **275 focused Node tests**,
**769 focused Bun tests**, lint, both typechecks and build. Three fresh processes
retain the rejected root, invoke its subscript command once, and preserve `[3, 4]`.
The increment is ready for scoped delivery.


## Nested-root delivery and whole-array arithmetic — 2026-12-27

Commit **52ebeb75379** is verified on remote main as
**b9d52aec386fe508276930497001f158c9b6d640**. Root **52096999483** passed;
publisher **52096999423** and Pages **52096999359** remain under observation.
Downloaded-artifact verification is pending.

Whole-array subscript tests initially failed **28 executions**. Indexed `@`/`*`
reads now warn and yield zero; writes warn without mutation. Associative direct
keys remain valid, while arithmetic writes through a nameref to `a[@]`/`a[*]`
retain Bash's separate rejection. Nounset checks preserve missing-root behavior.
Expanded tests caught four readonly/increment failures and forged warning keys;
both corrections now pass. Format **265** passes **444 focused Node tests**,
including TERM/KILL cleanup and snapshot validation. Full checks, lint/build, Bun
and fresh-process warning recovery are running.


Whole-array subscript checks pass **22,746 full-suite tests**, **444 focused Node**
and **570 focused Bun** tests. A validator type-narrowing error was corrected;
build, lint and both final typechecks pass. Manual recorded
audits match all **36 quoted/expanded subscript cases** and **14 arithmetic
context cases** (expansion, let, conditionals, integer declarations and loops).
Three fresh processes preserve the two distinct warning emissions and leave the
readonly array `[3, 4]` unchanged. Format **265** is ready for scoped delivery.


## Nested-root release verified and diagnostic selection — 2026-12-27

Publisher **52096999423**, root **52096999483** and Pages **52096999359** passed.
Downloaded release **0.0.355** matches remote source
**b9d52aec386fe508276930497001f158c9b6d640**, SHA-512 and **103 runtime payload
files**. **583 installed Node / 583 installed Bun** tests, seven background
recovery checks and the three-launch nested-root check passed.

Whole-array warning commit **04cb0ba8165** is verified on remote main as
**1b3a3088e760414a3cc6958c49d6e48a20c34882**. Root **52097991813** passed;
publisher **52097991778** and Pages **52097991630** remain under observation.
Downloaded-artifact verification is pending.

A diagnostic audit found 16 differences across 48 cases. The current increment
addresses invalid-subscript diagnostics: invalid roots no longer supply a fake
scalar length for negative indexing, and a rejected key emits its subscript error
without a second name-reference error. The initial **80-test** suite reproduced
**16 failures**. Expanded checks pass **540 focused tests** and **99 final
diagnostic tests**, including dynamic negative indices, nounset and TERM/KILL
after the completed increment. Format **266** full checks, lint/build, Bun and
fresh-process verification are running.

The remaining audit differences concern circular warning counts. Keep them as a
separate next increment; their recorded reproduction is in
`out/durable-nested-root-diagnostic-audit.log` and the expanded scope audit is
`out/durable-circular-root-warning-audit.log`.


Diagnostic selection passes **22,845 full-suite tests**, **561 focused Bun** tests
and build. Final lint and both typechecks passed. Three fresh processes preserve
one negative-index command, the original subscript diagnostic and `[3, 4]`.
Format **266** is ready for delivery. The follow-up warning audit reproduces
**12 differences in 24 cases**.
A six-case signal audit further validates a behavioral distinction: `read` must
resolve the root again after subscript effects, while arithmetic retains its
original rejected destination. A USR1 handler replacing the root with an array
allows `read` to assign the new array in Bash; the current durable core still
rejects or uses the old hidden binding. See
`out/durable-root-signal-resolution-audit.log`. Preserve the matching arithmetic
behavior while fixing the read destination and warning order next.


## Read destination reselection — 2026-12-27

Diagnostic commit **356449f2fbe** is verified on remote main as
**3956ae4e50e1c25e27592a0305065d1915011a7f**. Root **52098711457** and
Pages **52098711383** passed; publisher **52098711406** is still running.
Whole-array publisher **52097991778** passed and produced **0.0.356**; its
downloaded SHA-512 and source revision match. Installed checks are in progress.

The read-root increment stores the original root on the AST reference frame,
resolves it again after subscript effects, and retains arithmetic's original
destination. Replacement readonly targets reject writes; indexed writes to a
replacement associative array retain Bash's conversion behavior. A synchronized
reference audit distinguished actual semantic differences from native signal
delivery races. Recorded type/rebinding cases initially failed 24 executions.

Format **267** now passes **22,920 full tests**, **739 focused Bun tests**, lint,
both typechecks and build. Three fresh processes invoke the index command once,
assign the replacement array `[7]`, and preserve the original `[3, 4]`. Restoring
at every boundary, TERM/KILL cancellation, malformed roots and missing read-root
state are covered. This increment is ready for scoped delivery.


Read-root commit **6e75cd4e5f6** is verified on remote main as
**ed5e557246300ce74beb9bfb39f3fa3d1842819e**. Root **52100018151** passed;
publisher **52100018197** is running. The disposable delivery checkout was removed.

Published **0.0.356** is verified with **532 installed Node / 532 installed Bun**
tests and three-process warning recovery. Published **0.0.357** matches
**3956ae4e50e1c25e27592a0305065d1915011a7f**, its SHA-512 and **103 archive files**;
**543 installed Node / 543 installed Bun** tests and three-process negative-index
recovery pass. Its publisher **52098711406**, root and Pages all passed.

## Arithmetic circular warning order — 2026-12-27

Recorded warning-order cases initially failed **42 executions**. Reads now retain
both warnings before subscript effects; rejected writes retain their second
warning after those effects. A cycle reached through another root emits no
arithmetic-root warning, matching the six additional failing recorded cases.
Delayed warnings belong to the explicit reference frame and are validated on
restore; TERM/KILL skip the interrupted effect and pending warning.

Format **268** passes **23,031 full tests**, **729 focused Bun tests**, build and
three-process warning recovery with one subscript invocation. Final lint and both
typechecks also passed. The broader scope audit in
`out/durable-circular-root-warning-scope-audit.log` also reproduces assignment
differences when a local reference targets a global circular or uninitialized
root. Keep those mutation/empty-root cases as the next test-first increment.


Circular-warning commit **6c96cccec45** is verified on remote main as
**dbf5f60a3100726162732892ac477acf67cfded5**. Root **52100809359** passed;
publisher **52100809215** is queued behind read-root publication **52100018197**.

## Empty arithmetic roots and signal ordering — 2026-12-27

Uninitialized arithmetic roots reproduced **12 failing executions**. Arithmetic
resolution now distinguishes an empty target from a circular target, retaining
the empty-target diagnostic after subscript effects without mutating the root.
Format **269** passes **23,100 full tests**, **512 focused Bun tests**, lint, both
typechecks and build. Three processes preserve the empty rejected target, invoke
the subscript once and emit the original diagnostic once. TERM/KILL and negative,
whole-array and side-effecting subscripts are covered.

The global circular-target audit needs two distinct fixes, not an inferred
variable-lifetime workaround. Native instrumentation shows caught signals are
deferred through arithmetic assignment but can run during read subscript
evaluation. Recorded ordered output is in
`out/durable-arithmetic-signal-order-recorded.json`; the handler marker appears
after arithmetic's final warning, and before read's subscript completion.
The global target mutation cases are recorded in
`out/durable-circular-global-root-recorded.json`, with scope probes in
`out/durable-circular-global-root-lifetime-audit.json`. Global declarations in
handlers must be distinguished from new function-local declarations. Next,
reproduce deferred arithmetic signal delivery with explicit marker assertions
before changing destination mutation behavior.


Empty-root commit **2c2423e9ec9** is verified on remote main as
**8f3a2d1d731f76790064f88e75bbfda5a2698642**. Root **52101540015** passed;
publisher **52101540066** is queued. Its Pages run was cancelled by a newer push.
Read-root publisher **52100018197** passed. Downloaded **0.0.358** matches
**ed5e557246300ce74beb9bfb39f3fa3d1842819e** and SHA-512; **431 installed Node /
431 installed Bun** checks and three-process read-root recovery passed.

## Arithmetic signal origin — 2026-12-27

Statement signal-order cases reproduced **8 failures**. A broad deferral guard
also reproduced two compatibility failures: explicit host `deliverSignal()`
events intentionally permit intervention at a checkpoint. The implementation
now retains a subset of queued signals identifying shell `kill` delivery. Caught
shell signals and automatic CHLD handling defer through an arithmetic statement;
explicit host signals keep their existing checkpoint semantics. A host event for
an already queued signal takes precedence. KILL and untrapped termination remain
immediate. Signal provenance is retained in each saved shell environment and
validated as a unique subset of its queue.

Focused checks pass **47 Node** tests plus the expanded 15-case origin suite,
and **159 Bun** tests cover signal, kill, pipeline, background and host arithmetic
recovery. Full tests, lint/typechecks, build and fresh-process verification are
running for format **270**. Native read marker timing is scheduling-dependent
without an actual child wait; its early-handler timing is not used as a strict
arithmetic test. The recorded read destination behavior remains covered by the
read-root suite.


Format **270** passes **23,115 full tests**, **159 focused Bun tests**, lint, both
typechecks and build. Three fresh processes retain the pending shell signal and
its origin, invoke the subscript once, and let the handler observe completed
value `7`. Publisher **52100809215** passed; downloaded **0.0.359** checks are
running. Empty-root publisher **52101540066** is now active.


Signal-origin commit **b0d60eb4ffd** is verified on remote main as
**9c0f74f63131ab18340573c518f98b7e50b2e8ba**. Root **52102520687** passed;
publisher **52102520713** is queued. Downloaded **0.0.359** matches
**dbf5f60a3100726162732892ac477acf67cfded5**, SHA-512 and **103 archive files**.
**373 installed Node / 373 installed Bun** checks and three-process circular
warning recovery passed. Verified release consumers have been removed.

## Global circular-root creation — 2026-12-27

Recorded cases reproduced **32 failures**. A local reference to a global circular
root now retains its global-creation intent through subscript evaluation. Valid
indices convert that global target to a new indexed array, clearing its old
attributes; rejected indices preserve the original binding. Local circular roots
keep their original no-op behavior. Named negative-index writes retain the
original subscript diagnostic rather than substituting the computed index.
Snapshots validate the creation flag and its owning arithmetic write. TERM/KILL
cancel before the subscript and target creation.

All **24 scope-audit cases now match Bash**, covering the previously distinct
warning, empty-root and global-mutation failures. **363 focused Node** and
**546 focused Bun** checks pass. Format **271** full tests, lint/typechecks, build
and fresh-process verification are running.


Format **271** passes **23,180 full tests**, **546 focused Bun tests**, lint, both
typechecks and build. Three fresh processes retain the global-creation intent,
invoke the index command once and produce global array `[7]` with the original
warning order. This increment is ready for scoped delivery.


Global circular-root commit **239dab8d0f1** is verified on remote main as
**641286b65477871416473bae35268ca3e82c9183**. Root **52103350893** passed;
publisher **52103350863** is active. The queued signal-only publisher was
superseded by this combined revision. Empty-root publisher **52101540066** passed;
downloaded **0.0.360** matches its source SHA, SHA-512 and **103 archive files**.
**255 installed Node / 255 installed Bun** checks and three-process recovery
passed.

## Arithmetic for signal timing — 2026-12-27

Thirteen recorded loop cases reproduced early shell trap execution in every
header phase and missing arithmetic diagnostic prefixes. Six delayed native
runs per case confirmed stable results. Header signals now wait through the
initialization or increment and subsequent condition, reaching existing body
admission or loop-completion checkpoints before dispatch. Host signals retain
checkpoint intervention; child signal scope and loop-body signals remain
independent. Arithmetic for errors retain the native `((:` diagnostic prefix.
No snapshot fields or versions changed.

The **39 new tests** cover all header phases, break/continue, false conditions,
errors, coalesced signals, handler mutations, child scopes, host overrides and
TERM/KILL/STOP/CONT, including restore at every boundary. **86 focused Node**
checks passed. Full tests, focused Bun, lint/typechecks, build and three-process
recovery are running.


The loop increment passes **23,219 full tests**, **142 focused Bun tests**, lint,
both typechecks and build. Three fresh processes preserve the shell signal and
run the subscript once; the handler observes initialized `x=7` and completed
condition `y=1`. This increment is ready for scoped delivery.


Loop-header commit **800e35c34953** is verified on remote main as
**c81b439a71940c00ad321a904e585276aed1bc49**. Root **52104458704** and publisher
**52104458701** passed. Downloaded **0.0.362** matches that source SHA, SHA-512
and **103 archive files**; **86 installed Node / 86 installed Bun** checks and
three-process recovery pass. The verification helper now handles both quote
styles in public imports; its initial missing-local-import failure was corrected
before successful installed verification. Downloaded **0.0.361** also passed
**335 Node / 335 Bun** checks and three-process global-root recovery.

## Assignment and EXIT signal recovery — 2026-12-27

Recorded tests reproduced early signal handlers before assignment-only commands
finished, missing earlier assignments after a later expansion failure, and EXIT
handlers that suppressed pending shell signals. Assignments now defer shell
signals through mutation and redirection cleanup. Failed expansions preserve
completed assignments. EXIT handlers establish their own shell-signal scope,
while host signals keep their existing fatal-unwind behavior. At end of input,
shell signals wait for the installed EXIT scope, including after input discard.

An EXIT handler can change the final status without erasing the original failure
status used to validate its unwind. Format **272** retains `initialStatus` for
that case and validates the completed EXIT ownership and status bounds. Required
parameter errors use the same root/child status distinction as nounset: **127**
in the main shell, **1** in child shells. Existing expectations were checked
against Bash 5.2 before correcting them.

**68 new tests** pass, covering scalar, indexed, integer, reference and compound
assignments, partial failures, raw parameter diagnostics, separate child scopes,
CHLD, host overrides, TERM/KILL/STOP/CONT, EXIT cancellation and mutation, and
malformed original-status receipts. Full tests, lint/typechecks, build, focused
Bun and four-process recovery are running.


Format **272** passes **23,287 full tests**, **451 focused Bun tests**, lint,
both typechecks and build. Four fresh processes preserve the pending signal,
run the effect once, publish the completed assignment before failure, and retain
original status **1** separately from final handler status **9**. Installed
consumers for verified versions **0.0.360–0.0.362** have been removed.


Assignment/EXIT commit **ccb950a23371** is verified on remote main as
**abeb642ff070113356b14a1bc7b46157be20c625**. Publisher **52106233685**, root
**52106233734** and Pages **52106233586** passed. Downloaded **0.0.363** matches
that source SHA and SHA-512; **242 installed Node / 242 installed Bun** checks
and four-process recovery passed.

## Command expansion signal recovery — 2026-12-27

Recorded comparisons reproduced shell traps running before builtin argument
expansion effects were committed or before function arguments were installed.
The owning AST list frame now retains signals received during argument,
assignment and redirection expansion through builtin frame replacement and redirect cleanup.
Function, eval, source and mapfile callback entry release them after installing
the relevant call context. Builtin-internal subscript signals retain their
independent timing; background notifications outside expansion are unaffected.

Format **273** validates the optional unique signal list and its simple-command
owner. **110 new tests** cover builtin variants, wrappers, dynamic command names,
multiple signals, nested calls, temporary bindings, callbacks, redirect cleanup,
CHLD, hostile snapshots, host overrides, cancellation and STOP/CONT, including
restoration at every boundary. Four mixed argument/subscript cases deliberately
preserve queued traps that Bash 5.2 loses while reparsing a second substitution.

Format **273** passes **23,397 full package tests**, **464 focused Bun tests**,
lint, both typechecks and build. Two four-process recovery runs preserve signals
from argument and descriptor expansion, invoke each completed effect once, and
run the handler after the builtin write. This increment is ready for scoped
delivery.


Command-expansion commit **128185f0f735** is verified on remote main as
**8760e717514d301161ac0bda3a65e57acf3fa57b**. All **509 tracked package files**
matched the checked workspace after rebasing over concurrent changes. Root
**52109172926** passed; publisher **52109172917** is still running.

## Return expansion signal recovery — 2026-12-27

Recorded comparisons reproduced pending signals observing a returned function's
locals, positional arguments and redirects. Direct returns now defer those
signals through caller restoration. Return builtins executing within eval,
source or callback input release them before the transfer, preserving the prior
status and active context. RETURN handlers establish a shell-signal scope, with
validation for nested signal frames in format **274**. Host signals retain
checkpoint intervention.

**58 new tests** pass, covering function and source returns, wrappers, nested
input contexts, callback returns, RETURN-handler mutation/return/exit, child
notifications, corrupted nesting, host override and TERM/KILL/STOP/CONT. Recorded
fixtures also restore at every boundary. Format **274** passes **23,455 full
package tests**, **709 focused Bun tests**, lint, both typechecks and build.
Two four-process runs preserve direct-return caller cleanup and nested RETURN
handler context; each completed effect runs once.


Publisher **52109172917** and Pages **52109172854** passed for command expansion.
Downloaded **0.0.364** matches source **8760e717514d301161ac0bda3a65e57acf3fa57b**,
SHA-512 and **103 archive files**. **272 installed Node / 272 installed Bun**
checks and both four-process argument/redirection recovery runs passed. The
verified consumer directory has been removed.

Return-context commit **617ca611f900** is verified on remote main as
**b07563f4cd1c651dde731f8c7d5634dd8f53f2e6**; all **510 package files** matched
the tested workspace. Root **52110152787** passed; publisher **52110152788** is
running. Pages **52110152696** was cancelled by its concurrent publication queue.

## Nested trap signal recovery — 2026-12-27

Recorded cases reproduced delayed signals within active handlers, coalesced
notifications that should run independently, and shell signals processed in
arrival order instead of native signal-number order. Format **275** lets trap
bodies admit nested shell signals and retains a validated pending-signal batch
on each signal trap. Existing queued signals wait for the active handler; a
new trapped arrival reopens that environment's pending batch. Child completion
notifications observe the same priority and ownership rules. Parent signals
from substitutions reopen parent batches without disturbing private child
handlers. Host signal ordering and cancellation retain their existing behavior.

**47 new tests** cover self-recursion, different nested signals, DEBUG/ERR/CHLD
handlers, both arrival orders, coalescing, ignored and trapped arrivals, nested
shell environments, child notifications, hostile batch snapshots, host override,
TERM/KILL/STOP/CONT, and cumulative command/call-depth limits. **1,371 focused
Node checks** pass. Format **275** also passes **23,502 full package tests**,
**1,371 focused Bun tests**, lint, both typechecks, build and four-process
recovery. The fresh processes retain the pending batch, reopen it on a new
signal, and invoke each handler effect once.


Publisher **52110152788** passed. Downloaded **0.0.365** matches source
**b07563f4cd1c651dde731f8c7d5634dd8f53f2e6**, SHA-512 and **103 archive files**.
**236 installed Node / 236 installed Bun** checks and both four-process return
recovery cases pass. Its installed consumer has been removed.


Nested-handler commit **9c9a05c85b52** is verified on remote main as
**b9c5adb7bf7c5c4aaf8d1ec29d0566e10c3eee71**. All **511 tracked package files**
matched the tested workspace. Publisher **52111394167** and root **52111394120**
are running.

## Pending trap mutation timing — 2026-12-27

A recorded case showed that resetting a pending signal's action inside another
handler terminated execution before that handler finished. Existing pending
batches now retain their boundary when actions are reset or ignored. A new
trapped arrival reopens the batch; a new default/ignored arrival releases its
own pending signal without waking unrelated entries. The checkpoint schema
remains **275**.

**12 new tests** cover reset, ignore and replacement with and without repeated
arrival, including restoration at every boundary. Native trap-table warnings
containing internal pointer diagnostics are deliberately omitted; termination
is normalized to the shell status 128 + signal. **1,383 focused Node checks**
pass. The final implementation passes **23,514 full package tests**, **1,383
focused Bun tests**, lint, both typechecks, build and four-process recovery.
The handler runs its final effect once after resetting the queued trap, then
terminates with status **140** before the following command.

Nested-handler publisher **52111394167**, root **52111394120** and Pages
**52111394066** passed. Downloaded **0.0.366** matches source
**b9c5adb7bf7c5c4aaf8d1ec29d0566e10c3eee71**, SHA-512 and **103 archive files**;
**215 installed Node / 215 installed Bun** checks and fresh-process recovery passed.

Pending-mutation commit **bee578d40524** is verified on remote main as
**98668ddc3bfe1073c473cb11726f8fec042b82b4**. Publisher **52111982651**, root
**52111982695** and Pages **52111982607** passed. Downloaded **0.0.367** matches
that revision, SHA-512 and **103 archive files**; **227 installed Node / 227
installed Bun** checks and four-process recovery passed. Both verified consumer
directories have been removed.

## Compound command signal boundaries — 2026-12-27

Recorded comparisons reproduced pending shell signals running before a loop
variable assignment, before conditional status publication, and before compound
redirections were installed. Format **276** retains those signals on their
owning AST list through expansion, assignment, evaluation and redirect cleanup.
Compound bodies release them after descriptor installation; conditional and
arithmetic commands release them after completion and descriptor cleanup.

**100 new tests** cover loops, select, conditions, arithmetic, compound redirects,
failed redirects, negation, readonly assignments, nested handlers, child
notifications, ERR ordering, hostile snapshots, host overrides, cancellation,
termination and STOP/CONT. Recorded cases restore after every step. The package
passes **23,614 full Node tests**, **1,483 focused Bun tests**, lint, both
typechecks and build. Three four-process recovery cases retain loop assignment,
conditional status and redirected handler output; each completed effect runs
once.

The next validated discrepancy is loop transfer timing: a shell trap triggered
by for-word expansion can request `break` or `continue` before the first body.
Bash executes that body before applying the transfer; the current core skips
it. The recorded reproductions are retained for the next atomic fix.

Compound-boundary commit **cc651856590d** is verified on remote main as
**dfde17f9d681a6cc53358b88e1efd7e167448a12**. Publisher **52115172156**, root
**52115172268** and Pages **52115172250** passed. Downloaded **0.0.368** matches
that revision, SHA-512 and **103 archive files**; **257 installed Node / 257
installed Bun** checks and all three four-process recovery cases passed. Its
verified consumer directory has been removed.

## Signal trap loop transfers — 2026-12-27

Recorded comparisons reproduced skipped admitted body commands, incorrect nested
break/continue counts, and `continue` handlers restarting terminating while
conditions. Format **277** retains signal arrival origin and an explicit pending
loop transfer on the interrupted body script. The admitted command completes;
subsequent command entries are skipped until the appropriate loop consumes the
transfer. This includes skipped function/RETURN bodies, substitutions and child
shells. Host-delivered handlers retain checkpoint intervention. Terminating
while/until conditions consume a continue request without restarting the loop.

**143 new tests** cover single and connected bodies, groups, functions, RETURN
handlers, child shells, substitutions, redirects, nested for/while/until loops,
arithmetic loops, select, multi-level transfers, malformed snapshots, host
signals, termination, STOP/CONT, cancellation and retained command budgets.
Recorded comparisons restore after every step. **23,757 full Node tests**,
**1,626 focused Node / 1,626 focused Bun tests**, build and two four-process
recovery cases pass. The fresh processes preserve the pending transfer and
nested loop count; completed value, handler and body effects execute once.
Lint and both typechecks also passed for the final implementation.

Loop-transfer commit **9463c3a08ea2** is verified on remote main as
**e5eac6a6d4b440d660d731102ed83bec87f50820**. All tested package files and the
plan match the delivered revision. Root **52116557832** passed; publisher
**52116557825** and Pages **52116557831** also passed. Downloaded **0.0.369**
matches that revision, SHA-512 and **103 archive files**; **282 installed Node /
282 installed Bun** checks and both four-process recovery cases passed. Its
verified consumer directory has been removed.

## Overlapping pending loop transfers — 2026-12-27

Six recorded cases reproduced lost break/continue requests when an admitted
body issues another transfer or returns from its function. Format **278** keeps
independent break and continue counts on AST script frames. Each loop consumes
one count; remaining transfers move to the surrounding script and survive
function return. An admitted body's own break/continue updates only its
corresponding count. Restored counters validate their origin, admission state,
loop bounds and progress bounds. Host handlers still act at checkpoints.

**46 new tests** cover both transfer orders, same-kind replacement, nested counts,
returns, exits, caller loops, restoration at every step, malformed counters,
host delivery, TERM/KILL, STOP/CONT and cancellation. The updated package passes
**23,803 full Node tests**, **1,672 focused Bun tests**, build and two
four-process recovery cases. Both counters survive a fresh process; residual
transfers also survive a function return with status **5**. Completed value and
handler effects execute once.
Lint and both typechecks passed for the final format **278** implementation.

Overlap commit **638decdb3134** is verified on remote main as
**520a6209a13d2cc222f2f3b2cc669e9cc7302876**. Publisher **52117606033**, root
**52117606029** and Pages **52117605951** passed. Downloaded **0.0.370** matches
that revision, SHA-512 and **103 archive files**; **289 installed Node / 289
installed Bun** checks and both four-process recovery cases passed. Its verified
consumer directory has been removed.

## Compound trap admission — 2026-12-27

Fourteen recorded Bash mismatches reproduced premature loop transfers after
compound redirection, case-subject and case-pattern expansion. Format **279**
retains shell signals until the selected nonempty group body or compound
condition is installed. Case selection completes its subject and pattern effects
before handlers run; empty and unmatched branches retain cleanup ordering.
Admitted scripts retain pending break/continue counts through recovery. While
and until consume those transfers using the completed condition's status.
Host-delivered signals continue to intervene at checkpoints.

**115 new tests** cover recorded comparisons with and without restoration at
every step, nested loops, empty branches, fallthrough, pattern effects,
multi-command conditions, malformed snapshots, host overrides, TERM/KILL,
STOP/CONT and cancellation. The initial regression run had **28 failing tests**.
The final package passes **23,918 full Node tests**, **1,787 focused Bun tests**,
lint, both typechecks and build. Four four-process recovery cases preserve
group, if, case and pattern admission, redirected handler output and condition
status; completed expansion, handler and body effects execute once.

Compound-admission commit **b6c7a07d11a5** is verified on remote main as
**d27e47c6a1cd186321c728e1a50cb3c7b9955840**. The tested package and plan match
the delivered revision. Root **52120616163** and Pages **52120615908** passed;
publisher **52120615987** also passed. Downloaded **0.0.371** matches the source
revision, SHA-512 and **103 archive files**. **358 installed Node / 358 installed
Bun** checks and all four four-process recovery cases passed. The verified
consumer directory has been removed.

## Streamed source return ownership — 2026-12-27

Recorded Bash comparisons reproduced a signal handler returning from the caller
function instead of the streamed source before its first parsed unit. At the
top level the same bug rejected the return and ran input that should have been
skipped. Format **280** recognizes active input and parse phases as source return
targets. Snapshot validation accepts those handler transfers and rejects a
forged return that bypasses the active source to reach its caller.

The regression run had **16 failures**. **60 new tests** cover recorded results,
restoration at every step, source RETURN-handler behavior, pending input and
parsing before and after a completed unit, temporary assignments, arguments,
caller locals, malformed snapshots, host overrides, TERM/KILL, STOP/CONT and
cancellation. **23,978 full Node tests**, **666 focused Bun tests**, build and
four four-process recovery cases pass. Each fresh process retains the selected
source return target; completed value, first-unit, handler and caller effects
execute once. Lint and both typechecks also passed.

The next validated regular-file source discrepancies concern pending handlers
before malformed input is parsed and after an empty file is read. Twelve
recorded comparisons produced three mismatches; those reproductions are retained
for a separate atomic fix.

Streamed-source commit **ceace71522a3** is verified on remote main as
**8bab6e022b9c025498a6b91a15cce3d600c43ac3**. The tested package and plan match
the delivered revision. Root **52121644206** and publisher **52121644237** passed;
Pages **52121643991** was cancelled. Downloaded **0.0.372** matches the revision,
SHA-512 and **103 archive files**; **277 installed Node / 277 installed Bun**
checks and all four four-process recovery cases passed. The verified consumer
directory has been removed.

## Regular-source parsing admission — 2026-12-27

Nonempty regular sources released pending handlers only after parsing. A syntax
failure therefore printed its diagnostic before a handler could return, and
that return incorrectly targeted the caller function. Format **281** adds the
explicit source `start` phase after arguments, temporary assignments and the
call stack are installed, before compilation. Pending handlers can return or
exit without parsing malformed input. Snapshot validation preserves that return
target and rejects caller bypasses and inconsistent parsing phases.

**78 new tests** cover recorded nonempty inputs, whitespace/comments, malformed
syntax, supplied arguments, temporary assignments, RETURN handlers, exits,
restoration at every step, malicious snapshots, host overrides, TERM/KILL,
STOP/CONT and cancellation. Twelve recorded nonempty-source regression checks
failed before the fix. Two four-process cases retain captured malformed source
without rereading it; pathname, handler and caller effects execute once.
The final implementation passes **24,056 full Node tests**, **744 focused Bun
tests**, lint, both typechecks and build. Both four-process recovery cases also
pass against the final build. Empty-file timing remains unchanged in this fix.

Empty-file timing remains a separate validated discrepancy. Bash runs its pending
handler after caller restoration, or at RETURN-handler entry when one exists;
a signal return can retain source arguments and temporary assignments through
the caller's RETURN handler. Empty regular files do not add a `source` call-stack
entry. Recorded comparisons also found source NUL handling differences and the
native syntax-failure status **257** visible to RETURN handlers. Those remain
explicit follow-up work; they are not counted as passing compatibility cases.

Parsing-admission commit **74af7bc043fd** is verified on remote main as
**1a2f40407b97a7d34d0f95a1ac9c5420b2ff5498**. The tested package and plan match
the delivered revision. Root **52122959887**, Pages **52122959786** and publisher
**52122959871** passed. Downloaded **0.0.373** matches that revision, SHA-512 and
**103 archive files**; **325 installed Node / 325 installed Bun** checks and both
four-process recovery cases passed. The verified consumer directory is removed.

## Source finish context — 2026-12-27

Twelve recorded empty-source cases produced **24 failing regression checks**.
Format **282** skips a source call-stack entry for empty regular files and
retains pending shell signals through cleanup or RETURN-handler entry. Returning
through a completed source transfers its saved temporary bindings to the caller,
so the caller's RETURN handler sees the source's arguments and values before
final restoration. Top-level exits through completed sources retain explicit
cleanup progress before EXIT handlers run; redirections restore before EXIT.

**60 new tests** cover empty and nonempty source completion, top-level and
function callers, return/exit handlers, supplied arguments, temporary bindings,
call-stack identity, restoration at every step, forged exit-cleanup flags,
host signal queues, TERM/KILL, STOP/CONT and cancellation. The full package passes
**24,116 Node tests**, **804 focused Bun tests**, build, lint and both typechecks.
Two four-process recovery cases preserve transferred caller bindings and pending
EXIT cleanup. Pathname and handler effects execute once, and EXIT output uses
restored descriptors after source cleanup.

A separate recorded comparison shows that nonempty source RETURN handlers also
omit the completed source from FUNCNAME. The present fix preserves empty-file
stack identity; nonempty RETURN-stack cleanup, source NUL handling and the native
syntax-failure status **257** remain validated follow-up work.

Source-finish commit **1d93538442c1** is verified on remote main as
**3f37d72f6a4653a2a9af41e855f105cbea959d8d**. The tested package and plan match
the delivered revision. Root **52124154107** and Pages **52124154097** passed;
publisher **52124154098** is running.

## Source RETURN identity and argument stacks — 2026-12-27

Forty recorded comparisons reproduced different cleanup timing for the source
identity and argument stacks; **68 checks failed** with and without recovery.
Format **283** removes the source's FUNCNAME/BASH_SOURCE/BASH_LINENO entries before
RETURN handlers run. Explicit source arguments remain in BASH_ARGC/BASH_ARGV
until source cleanup, including an empty source under extdebug. Implicit filename
argument entries leave with the source identity. Function identity and argument
cleanup retain their existing timing. Snapshot validation counts argument frames
independently and validates source argument ownership after identity removal.

**90 new tests** cover normal returns, explicit return status, empty/whitespace/
comment sources, top-level and function callers, extdebug, supplied/implicit
arguments, restoration at every step, forged stack ownership, host signals,
KILL, STOP/CONT and cancellation. **639 focused Node checks** passed before the
supplemental recovery cases; all **90 final new checks** pass. Focused Bun runs
pass **978 source/trap checks** and **396 argument/function/extdebug checks**.
The final package passes **24,206 full Node tests**, build, lint and both
typechecks. Two four-process recovery cases preserve independent source identity
and argument lifetimes for empty and nonempty files. Completed body and handler
effects run only in their designated processes; source arguments are removed
before execution continues in the caller.


Source-finish publication **0.0.374** is verified from its downloaded artifact:
registry revision **3f37d72f6a4653a2a9af41e855f105cbea959d8d**, SHA-512,
103 packed files, **385 installed Node and 385 installed Bun tests**, and two
four-process recovery cases. Publisher **52124154098** passed; the temporary
consumer was removed.

Source-stack commit **cf5e7a04c11** is verified on remote main as
**59e38f8e8970b4344b51c8e372877e4ef1fd2aba**. Root **52125374229**, Pages
**52125374039**, and publisher **52125374142** passed. The registry identifies
its publication as **0.0.375**. Its downloaded artifact passed revision and
SHA-512 checks, inspection of 103 packed files, **381 installed Node and 381
installed Bun tests**, and two four-process recoveries. The consumer was removed.

## Source syntax failure status — 2026-12-27

Recorded comparisons reproduced **14 initial failures** across regular and
streamed sources, with and without restoration. Grammar failures expose Bash's
internal **257** status and PIPESTATUS to RETURN handlers, while the completed
source command returns **2**. Lexical failures preserve a preceding nonzero
status for RETURN, or expose **2** when that preceding status is zero; their
PIPESTATUS remains unchanged. A streamed parse failure must not retain the
empty-source status.

Format **284** classifies grammar errors in the parser and retains that
classification for deferred input-unit errors. Source failure continuations
store the final status separately from the handler's prior status. Snapshots
accept internal status **257** while rejecting **258** and completed exit codes
above 255. The unfinished arithmetic-expansion path retains lexical failure
classification instead of falling through to the subshell grammar failure.

**176 new tests** cover grammar and lexical failures, regular and streamed
sources, deferred input units, caller and negation contexts, explicit handler
returns, restoration at every step, invalid snapshots, host signals, STOP/CONT,
KILL, and cancellation. Four four-process recovery cases cover immediate and
later grammar/lexical failures, with body and handler effects executed only by
their designated processes. All **24,382 full Node tests**, **1,447 focused Bun
tests**, lint, both typechecks, build and the four fresh-process checks pass.
Seven existing invalid-status probes now use **258** instead of the newly valid
internal **257**; explicit completed-status validation still rejects **257**.

The expanded audit separately reproduces fatal source syntax cleanup under
`set -e`: native Bash skips RETURN and ERR and preserves the preceding
PIPESTATUS for EXIT. This is the next atomic correction. Unfinished compound
array input, missing here-document delimiters, trailing escapes and sourced NUL
handling remain recorded parser/source follow-ups; they are not claimed fixed
by the status correction.


Source-status commit **11e6fb38ab5** is verified on remote main as
**4c4f46e7d6b5a62a8b8ef3f31f13b53eebf59e83**, with matching package and plan
trees. Root **52127242100**, Pages **52127242161**, and publisher
**52127242182** passed. Downloaded **0.0.376** passed revision and SHA-512
verification, inspection of 103 files, **531 installed Node and 531 installed
Bun tests**, and four four-process recoveries. The temporary consumer was removed.

## Fatal source syntax and EXIT context — 2026-12-27

Recorded native comparisons reproduced **42 failures** across grammar and
lexical errors under errexit, including source calls within functions and eval.
Format **285** gives fatal source parsing its own unwind reason. It skips RETURN
and ERR, preserves the preceding PIPESTATUS, and invokes EXIT with the source's
temporary bindings, positional arguments and active call stack. Conditional,
negated and otherwise tested source calls keep the nonfatal RETURN behavior.
The same continuation covers deferred input units and streamed sources.

The EXIT comparisons also exposed top-level FUNCNAME visibility. Source frames
retain their identity internally, but FUNCNAME is unassigned when no function
is active. Entering a function exposes that retained stack. Hidden elements
remain stored so explicit element removals survive visibility changes; an
initial reconstruction approach failed six existing mutation checks and was
replaced with retention of the actual array. Snapshot validation checks hidden
FUNCNAME ownership and constrains syntax exits to exit status 2 without the
ordinary completed-source cleanup flag.

**158 new tests** cover active/suppressed errexit, source arguments and temporary
bindings, functions, eval, streamed input, drained pipelines, option changes in
source input, hidden stack reads and unsets, restoration at every step,
malformed snapshots, KILL, STOP/CONT and cancellation. Final checks pass
**24,540 full Node tests**, **1,551 focused Bun tests**, lint, both typechecks,
build, and **516 focused Node tests** after the final typed array-view correction.
Four four-process recoveries preserve EXIT context for immediate and deferred
failures at top level and inside functions. Body and EXIT effects execute only
in their designated processes.

A separate trailing-escape audit now records **16 mismatches in 36 comparisons**
across direct, eval, regular and streamed input. The NUL audit confirms isolated
NUL removal, consecutive-NUL behavior and binary-input rejection in native
Bash 5.2.21; those semantics need their own source-input correction rather than
a parser-wide NUL policy change.


Fatal-source commit **5dc210ef73a** is verified on remote main as
**4ee04e009db8ff25964ba1409b4d06c5d8fd9de3**, with matching package and plan
trees. Root **52129073811** passed; Pages **52129073653** was cancelled.
Publisher **52129073755** is running.

## Trailing escape at end of input — 2026-12-27

The recorded comparison reproduced **32 failing checks** with and without
restoration. Format **286** retains an end-of-input backslash as a literal
word character. Unfinished quotes and parameter/arithmetic expansions still
raise their enclosing syntax errors. Partial streamed input remains incomplete
until EOF or more input arrives.

**84 new tests** cover direct source, eval, regular files, streamed descriptors,
line continuations, assignment values, incomplete enclosing syntax, raw byte
arguments and restoration at every step. One-byte process-substitution pipes
retain completed commands and invoke the producer only once. The package passes
**24,624 full Node tests**, **460 focused Bun tests**, lint, both typechecks and
build. Two four-process recovery cases reparse the later input unit, stop before
the trailing-backslash command, then complete it and resume the caller without
repeating either command effect.


Fatal-source publication **0.0.377** is verified against remote
**4ee04e009db8ff25964ba1409b4d06c5d8fd9de3**: downloaded SHA-512 and gitHead,
103 archive files, **686 Node / 686 Bun checks**, and four four-process recoveries.
The installed consumer was removed.

Trailing-escape commit **95710bc0b75** is verified on remote main as
**53844c58814de75ca7b0abf418ed28542abccf5a**. Publisher **52129884552**,
root **52129884557**, and Pages **52129884540** passed. Downloaded **0.0.378**
passed integrity/source checks, **430 Node / 430 Bun checks**, and two
four-process recoveries; its installed consumer was removed.

## Regular source-file NUL preprocessing — 2026-12-27

The initial 48-case fixture reproduced **42 failing checks**. Format **287**
removes isolated NULs from regular sourced-file parsing, preserves the native
consecutive-NUL termination behavior, and rejects the 257th removed NUL with
status 126. Empty effective files retain empty-source signal handling. Binary
rejection preserves prior status, arguments and temporary bindings for RETURN.

Original source text/bytes remain in snapshots and events. Parser units retain
their original offsets, and ignored tails cannot become later input units.
File-input mode is part of compilation identity and validated source lineage;
eval, prompts, arithmetic references and captured backticks retain their own
parsing modes. A tampered-mode test failed before the validation correction.

**75 new tests** cover text and raw bytes, UTF-16/byte offsets, source-entry
signals, binary thresholds, arithmetic, substitutions, functions, ignored tails,
and restoration after every step. **24,699 full Node tests** and **641 focused
Node / 641 Bun checks** pass. Two four-process recovery cases retain completed
effects and source bytes without recreating the sourced file after the first
process. Lint, both typechecks and build pass.

A further 24-case Bash comparison found two remaining mismatches: effective
`set -e` inside a function loses FUNCNAME in EXIT after binary-file rejection.
The same mismatch occurs for an ordinary failing command: investigate fatal
cleanup's call-stack lifetime next. Incremental stream NUL handling also remains
separate work; do not replace streaming source execution with EOF buffering.


Regular-NUL commit **416ede83845** is verified on remote main as
**bf6758a890e2b68dffb12f34192f99a76aff46c9**, with identical package/plan trees.
Root **52132052163** passed. Publisher **52132052153** and Pages **52132052124**
are still running.

## Errexit call-stack retention through EXIT — 2026-12-27

Recorded Bash comparisons produced **36 failures in 48 initial checks** for
ordinary command/arithmetic failures and binary-source rejection inside
functions. Format **288** retains call identity and debug argument metadata
while local bindings and descriptor scopes unwind. EXIT and its helper calls
can read those stacks. Completed cleanup releases retained entries, preserving
ordinary finished snapshots and KILL handling. Removed FUNCNAME elements remain
removed; functions redefined or unset during execution keep their original
identity. Validation checks retained call ownership, function body/name,
argument counts, array contents and supported fields.

**84 new tests** now pass. Coverage includes nested functions, helper calls,
raw byte names/arguments, debug mode, function-table mutation, restore at every
step, STOP/CONT, KILL, host abort and malformed snapshots. The full run passed
**24,779 Node tests** before the final four raw-name/redefinition checks were
added; those four pass in the final **84-test Node/Bun file**. The related
seven-file Bun run passed **685 checks**. Two four-process recoveries preserve
the initial failure exactly once and execute EXIT/helper effects only in their
assigned processes. Build, final lint and both typechecks pass.

A separate dynamic-input audit confirms that failures while an eval/source body
is active have different native context teardown. Bash 5.2.21 also emits its
internal `pop_var_context` diagnostic for these cases. This correction preserves
the existing dynamic-input cleanup path; remaining identity, positional and
argument-stack differences from that audit need a separate investigation.
Evidence: `out/durable-errexit-stack-context-audit.json`. Streaming NUL handling
and missing here-document EOF delimiters also remain outstanding.


Regular-NUL publication **0.0.379** is verified: registry gitHead and downloaded
SHA-512 match **bf6758a890e2b68dffb12f34192f99a76aff46c9**. Its 105-file archive
passed **641 Node / 641 Bun checks** and two four-process recoveries. The
installed consumer was removed. Publisher **52132052153**, root **52132052163**,
and Pages **52132052124** passed.

Errexit-stack commit **2239d19738f** is verified on remote main as
**a55b430e0f5111df854989cae0c55d35b6ab10f3**. Matching package/plan trees were
checked. Publisher **52133257588**, root **52133257554**, and Pages
**52133257497** passed; downloaded-artifact verification follows.

## Here-document EOF warnings and recovery — 2026-12-27

The initial recorded matrix reproduced **120 failures in 136 checks**. Format
**289** accepts a missing here-document delimiter at EOF, emits the warning,
and supplies the collected body with a final newline for a nonempty unfinished
line. Partial streamed input remains incomplete until EOF. Pending documents
are also processed when the declaration line has no trailing newline. A missing
enclosing compound terminator still fails, after its warning is emitted.

Warnings belong to the parsed input unit. The new **before-source-warning**
boundary exposes the retained source offset and message before output. The
script frame records its warning cursor and announcement state; restore checks
ownership and bounds and cannot accidentally repeat completed warnings when it
moves to a later input unit.

**164 new tests** cover direct/eval/file/stream input, multiple documents,
quoted bodies, tab stripping, command/arithmetic substitutions, warning ordering,
raw delimiter bytes, malformed warning progress and one-byte streaming pipes.
Three old constructor-rejection fixtures were valid Bash input (group, skipped
conditional branch and subshell); recorded native checks confirmed execution
with warnings, now covered by the execution/restore matrix.

The final full run passed **24,947 Node tests**; the focused suites passed
**198 Bun checks** before the added compound fixtures and **181 Bun checks**
including the completed fixture file and those group/if/subshell suites. Lint,
both typechecks and build pass. Two four-process recoveries preserve one warning,
one nested substitution and one body command without recreating the source file.

The next validated parser discrepancy is malformed expansion inside a here-doc
body, with or without a closing document delimiter. Native Bash produces status
1 and can execute preceding completed substitutions; current parsing rejects it
or produces status 2. The 48-case audit is retained at
`out/durable-heredoc-expansion-audit.json`. Do not catch and discard the entire
word: preceding substitutions that write `mark` to stderr demonstrably execute.
An unterminated parameter fallback does not execute its inner substitution;
`mark` in that diagnostic is quoted source text, not a completed effect.

Errexit-stack publication **0.0.380** is verified: registry gitHead and downloaded
SHA-512 match **a55b430e0f5111df854989cae0c55d35b6ab10f3**. Its 105-file archive
passed **689 Node / 689 Bun checks** and two four-process recoveries. The
installed consumer was removed.

EOF-warning commit **f8422ccab39e** is verified on remote main as
**fdf091f25110035da22ed7b841b3361f825f888a**, with matching package and plan trees.
Publisher **52134591892**, root **52134592081**, and Pages **52134591949** passed.
The downloaded **0.0.381** archive has matching gitHead/SHA-512 and 105 files.
It passed **239 Node / 239 Bun checks** and two four-process recoveries. The
installed consumer was removed.

## Here-document expansion errors — 2026-12-27

Format **290** defers malformed body substitutions to expansion. Completed
preceding substitutions retain their effects, and the receiving command is never
dispatched. Parameter operands are parsed as a unit: malformed fallback syntax
fails before its internal substitutions execute, including when the parameter
already has a value. The parser restores its source/offset maps and discards
partial child scripts when recording an expansion error. Snapshot values retain
canonical text/byte representation for streamed source recovery.

Recorded native checks confirmed that a closed but malformed `$(...)` also fails
the document with status 1. A closed backtick substitution with invalid grammar
instead produces an empty substitution and allows the receiving command to run.
Those cases, unfinished arithmetic/backticks/parameters, nested parameter
operands, text/file/stream input and preceding effects are covered by **393 new
checks**. The initial 96 checks all failed; the enlarged 425-check matrix exposed
192 failures before the nested-operand correction. Sixteen arithmetic-evaluation
fixtures were separated for the next runtime correction.

The full suite caught a prompt-expansion regression in shared parser code.
Document errors now explicitly preserve prompt handling; the focused Node run
passed **827 checks**, and the nine-file Bun run passed **1,049 checks**.
The final full run passed **25,340 Node tests**. Build, lint and both typechecks
pass. Three four-process recoveries (text, raw-byte source, nested parameter
syntax) preserve earlier effects exactly once, never dispatch the failed
command, and resume without recreating the source file.

The next validated discrepancy concerns arithmetic error unwinding, both in
ordinary words and here-documents. Native Bash can continue at the next input
unit or return to an eval/source caller; the durable engine currently exits.
Recorded evidence: `out/durable-arithmetic-recovery-audit.json` (52 mismatches in
96 cases), with conditional/function/trap context comparisons in
`out/durable-arithmetic-context-audit.json`. This is separate from malformed
syntax and must preserve errexit, callback, prompt and child-scope handling.

Malformed-document commit **7917638b9106** is verified on remote main as
**58ebd2c6d2d20a41fd981f03e61a2f38967bf037**, with matching package/plan trees.
Root **52136301704** and Pages **52136301487** passed; publisher **52136301540**
is running. Downloaded-package verification remains required.

## Arithmetic input-unit and external-redirection recovery — 2026-12-27

Format **291** gives ordinary arithmetic expansion errors the input reader's
recovery boundary. It discards the current unit and resumes the next unit, or
returns to an eval/source/trap caller. Earlier writes remain applied, while local
scopes and descriptor redirections unwind before a later EXIT trap. Child scopes,
callbacks and nounset keep their distinct failure paths.

An external command's redirection failure instead completes that command with
status 1, without dispatching it. This preserves following semicolon commands,
`||`, negation, ERR traps and errexit, including in pipeline/background tasks.
The existing unwind frame retains the selected simple-command destination; the
validator checks the matching redirection owner, phase, expression and status.
The failed command consumes one command admission and notifies child completion.

The first **336-test matrix exposed 166 failures**. A larger **880-test matrix**
then exposed **192 failures** around external-command redirections and child
scopes. The final new file has **1,058 checks**, including recorded native
comparisons, restore at every step, descriptor cleanup, malformed destinations,
STOP/CONT, KILL and host cancellation/recovery. Prior command/substitution effects
are counted and never repeat after restore.

Broader tests exposed two old EXIT-routing assumptions that differ from native
Bash: arithmetic failures release locals and file redirections before EXIT. Those
arithmetic-specific assertions are corrected against native recordings. EOF
signal handling also now leaves deferred shell signals undelivered when there is
no following input or EXIT handler; an EXIT handler still receives them in its
proper scope. The final full run passed **26,398 Node tests**; the six-file Bun
run passed **1,716 checks**. Build, lint and both typechecks pass. Three four-process
recoveries (external redirection, internal expansion, raw-byte source) preserve
one diagnostic and one set of effects without recreating the source file.

Further validated work remains separate:
- Malformed command-substitution syntax in external redirections needs the same
  command-level failure boundary; with errexit its native fatal status can be 2.
  Evidence: `out/durable-expansion-routing-audit.json`. The audit uses an external
  executable to count cat dispatches; a shell function would alter the semantics.
- Non-arithmetic substring/parameter and nounset failures still have incorrect
  EXIT redirection cleanup. Existing mixed tests retain their prior assertions
  for those unchanged paths; the arithmetic cases now use the native outcome.
  Evidence: `out/durable-substring-exit-native.json` and
  `out/durable-expansion-exit-native.json`. Extend the native-recorded matrices
  before changing these failure classes, including set-u status differences.
- Streaming NUL input and dynamic eval/source fatal-function stack cleanup remain
  outstanding from the earlier audits.


Malformed-document publication **0.0.382** is verified: registry gitHead and
SHA-512 match **58ebd2c6d2d20a41fd981f03e61a2f38967bf037**. Its 105-file archive
passed **1,049 Node / 1,049 Bun checks** and three four-process recoveries. The
installed consumer was removed. Publisher **52136301540** passed.

Arithmetic-recovery local commit **609d0ef71645** is verified on remote main as
**14ad14c7aac9d198937b4d220ba67bb44aa60d1a**. A shallow isolated clone replaced
the slow history download; delivery still compared package/plan trees, rebased,
pushed and verified remote ancestry. Publication verification remains pending.

The expanded parameter-error audit is recorded at
`out/durable-parameter-error-audit.json` (**148 mismatches in 256 cases**). It
separates malformed substitutions, unterminated delimiters, required parameters,
invalid transforms, negative substring length and nounset, for builtins/external
commands with errexit/nounset options and direct/eval/file/stream input. Negative
substring length is the next bounded correction; the other categories retain
distinct native fatal statuses and need their own recorded cases.


## Negative substring input-unit recovery — 2026-12-27

The initial recorded matrix exposed **240 failures in 320 tests**. Format **292**
uses the existing discard continuation for a negative substring/vector length or
an end before the selected start. Ordinary errors recover at the input reader;
external-command redirections fail only that command. Child-shell failures and
callbacks retain their scope-specific behavior. Snapshot validation admits the
new destination only for a matching substring expression and redirection owner.

The new file passes **338 checks**, including scalar/array slices, errexit/nounset,
functions, traps, subshells, substitution, direct/eval/file/stream input,
restore at each step, destination tampering, STOP/CONT, KILL and cancellation.
The existing negative-length EXIT assertion now follows the recorded native
outcome: redirections close before EXIT output. Nounset cleanup in that mixed
fixture remains outstanding. The final full suite passed **26,736 Node tests**;
the five-file Bun run passed **1,650 checks**. Build, lint and both typechecks
pass. Three four-process recoveries preserve one diagnostic and one set of
effects for external/internal/raw-byte sourced input without recreating the file.


A new fatal-parameter audit records **64 mismatches in 128 cases** at
`out/durable-fatal-parameter-audit.json`. It compares nounset, required parameters,
invalid transforms and missing arithmetic operands across group/function/child
scopes and eval/source readers, with and without errexit. The output-file contents
are recorded alongside stdout/status, so EXIT descriptor cleanup is observable.
Use this to isolate the next correction; do not infer one shared fatal status
for all parameter failures.


Arithmetic recovery publication **0.0.383** is verified: registry gitHead and
SHA-512 match **14ad14c7aac9d198937b4d220ba67bb44aa60d1a**. The downloaded
105-file archive passed **1,716 Node / 1,716 Bun checks** and three four-process
recoveries. The installed consumer was removed. Publisher **52138132805**,
root CI **52138132781** and Pages **52138132738** passed.

## Fatal parameter cleanup — 2026-12-27

Format **293** preserves the native root-shell distinction: nounset and required
parameter failures with status 127 restore locals and descriptors before EXIT;
errexit selects status 1 and keeps the live scope visible to EXIT. Child shells
retain their existing scope behavior. Integer assignment and `let` failures also
select the errexit status. A handler changing options cannot change that selected
fatal status. Integer unwind validation admits the observed streamed-file close
and completed root cleanup checkpoints while checking the retained failure kind.

The initial native-recorded matrix had **128 failures in 256 tests**. An extra
40-case native matrix covers integer assignment, arithmetic commands, `let`,
arithmetic expansion and indexed reads with EXIT changing errexit. These added
80 direct/restore cases exposed integer unwind snapshot rejection and the separate
`let` status path. Existing five incorrect EXIT/status assertions were checked
against native Bash before correction. Evidence is in the fatal-parameter,
fatal-integer and nounset-expectation audit files under `out/`.

Validation: **27,072 full Node tests** passed, followed by the completed **339-test**
fatal-cleanup file including three forged-state checks. Bun passed **379 checks**
in the first focused set and **506** in the integer/arithmetic set. Build, lint
and both typechecks pass. Three four-process recoveries preserve the native
EXIT scope/status, one diagnostic and one set of effects for plain, errexit and
raw-byte sourced input.

Substring recovery is verified on remote main as
**55196a1ea59a49a7cc704efccd181296cb135f12**. Root CI **52138770714** and Pages
**52138770617** passed. Publisher **52138770618** failed while parsing registry
metadata during version selection, before package checks/publication; its failed
job has been retried. Downloaded artifact verification remains pending.

Rerunning the parameter-error audit against format 293 leaves **84 mismatches
in 256 cases**, recorded in `out/durable-parameter-routing-audit.json`: external
redirection recovery and malformed command-substitution fatal status remain.


Fatal cleanup local commit **027384dc8cc2** is verified on remote main as
**ca1069e7f617ceab965a08f85549f12ea658117f** with identical package/plan trees.
Root CI **52140344413** passed. Publisher **52140344222** remains queued behind
the retried substring publisher; downloaded artifact verification is pending.

## External redirection parameter recovery — 2026-12-27

The native matrix reproduced **320 failures in 512 direct/restore tests**.
Format **294** routes external-command nounset, required-parameter, invalid
transform and arithmetic missing-name expansion errors through the existing
command discard continuation. It selects status 1 before cleanup, never dispatches
the receiving command, and preserves list operators, ERR/errexit and scope cleanup.
Builtin and function redirections keep their separate fatal semantics.

The extended native audit adds 256 cases for child shells, substitutions,
pipelines, background jobs, EXIT scope, ordinary file redirects and here strings.
These all match after the fix. Snapshot validation checks matching redirect and
command ownership; it rejects a nounset unwind forged onto a retained parameter
error. The regression file contains 1,024 native-recorded direct/restore cases
and 24 retained-effect, STOP/CONT, KILL and cancellation cases.

The broad run exposed one old sourced-here-string assertion that expected fatal
status 127 for an external receiving command. A native run with external cat
confirms the remaining command runs and EXIT sees status 0; the test now records
that result. Evidence: `out/durable-here-string-recovery-native.json`.
The focused **1,386 Node / 2,783 Bun checks** pass, as do three four-process
recoveries covering nounset, invalid transforms and raw-byte source input.

A separate malformed-substitution audit records **204 mismatches in 336 cases**
(`out/durable-malformed-routing-audit.json`). A targeted status check shows that
malformed `$(...)` in an external redirect reports 1 normally but 2 with errexit,
including the status observed by `||`. Unterminated backticks, parameters and
arithmetic delimiters keep status 1. Keep this parser classification correction
separate from the parameter recovery change.

The final full run passes **28,123 Node tests**. Build, lint and both typechecks
pass; the fresh-process checks above were run against the completed build.


External parameter recovery local commit **af8f86a3ef0** is verified on remote
main as **f45ecbd114f8730a5f9e9c9b94514e1f43e22fb9** with matching package/plan
trees. Root CI **52141297573** passed. The release queue replaced the older pending
fatal-cleanup run **52140344222** with publisher **52141297562**, which includes
both changes; that publication remains pending. The substring publisher retry
**52138770618** has now passed. Downloaded artifact verification follows.

## Malformed substitution redirection recovery — 2026-12-27

The initial native-recorded matrix reproduced **408 failures in 672 tests**.
Format **295** gives malformed command substitutions their parser-selected
fatal status under errexit. This is retained in the bad-substitution AST/frame
and validated against recompiled source. Errors propagated through a parameter
operand keep the same classification without replacing their original parser
error type. Unterminated backticks, ordinary bad parameters and incomplete
arithmetic delimiters retain status 1.

External redirection failures use the existing command discard continuation,
including status 2 when selected; OR lists and ERR traps observe that status.
Builtin input-reader recovery and callback failures keep their separate rules.
An added 192-case nested audit matches native Bash, including operand parsing,
unselected defaults, arithmetic nesting, prior effects and closed backticks.
The regression file has 1,056 direct/restore cases and two source-bound status
validation cases. Full checks and fresh-process recovery are running.

Final checks pass **29,181 full Node tests**, **1,629 focused Bun tests**, build,
lint and both typechecks. Three four-process recoveries preserve earlier effects
and status 1/2 through the malformed expression, command cleanup and OR branch,
including raw-byte sourced input. No source file is recreated after launch zero.

Substring publication **0.0.384** is verified: gitHead and SHA-512 match
**55196a1ea59a49a7cc704efccd181296cb135f12**. Its 105-file downloaded archive
passes **1,650 Node / 1,650 Bun tests** and three four-process recoveries. The
installed consumer was removed. The owning publisher retry passed; the later
external-parameter publisher **52141297562** is now running.

The refreshed NUL audit records **11 remaining mismatches in 24 cases**, all in
streamed source input (`out/durable-stream-nul-audit.json`). Regular sourced
files already match. A streamed correction must retain incremental reads and
raw source addresses, and distinguish a removable isolated NUL from adjacent
NUL termination. Streamed input does not use regular-file binary rejection.


Malformed substitution recovery local commit **ddb83c1ae53** is verified on
remote main as **394ca0af780a27e4e58ac4ff329d3095099663ae**. Root CI
**52142055145** passed. Publisher **52142055103** is pending behind external
parameter recovery; both downloaded verification receipts remain pending.

Further NUL acquisition evidence corrects the earlier assumption: actual Bash
reads sourced pipe input through EOF before executing it, and applies binary
rejection to that captured input too. The package intentionally has a maintained
`source-stream.test.ts` case that requires a sourced line to acknowledge a waiting
producer before that producer closes. Those requirements conflict. A user
clarification is pending: native EOF-before-execution or existing early execution.
No source streaming implementation has been changed. Evidence:
`out/durable-stream-source-readiness-native.json` and
`out/durable-stream-nul-native-pipe.json`.

The refreshed dynamic EXIT audit still has **9 mismatches in 18 cases**, all
associated with Bash's internal `pop_var_context` diagnostic. Do not reproduce
an internal shell failure without separating the intended visible cleanup rules.

A new independent external expansion scope audit has **40 mismatches in 44 cases**:
external-command redirection parameter defaults/arithmetic writes leak into the
caller; readonly and indexed/integer/indirect expansion failures still escape
the receiving command. Evidence: `out/durable-external-expansion-scope-audit.json`.
The new `external-redirection-scope.test.ts` records these native cases for direct
and every-boundary restore runs. Implementation is not yet changed for this audit.

## External redirection child scopes — 2026-12-27

The external scope audit initially failed **80 of 88 direct/restore tests**.
Format **296** now retains an explicit AST child frame around external command
redirection expansion and cleanup. Argument expansion remains in the caller.
Parameter defaults, arithmetic writes, array/nameref assignments and descriptor
moves in the child no longer modify the caller. Fatal expansion failures retain
that child destination through restore. Functions and builtins keep their
existing current-shell redirection semantics.

Whole pipeline stages and standalone background commands reuse their existing
child scope. Initial prototype regressions reproduced two streaming deadlocks:
a redirected producer retained its pipe endpoint, and a detached redirected
writer retained its substitution capture. Both maintained tests now pass.
Monitored foreground commands transfer the unexpanded redirect frame into the
scheduled child, retaining STOP/fg behavior and file identity. Recursive calls
use the nearest child scope when applying negation; four new tests first failed
and now retain inner and outer statuses independently.

The expanded scope file has **223 tests**, including every-boundary restoration,
signal termination, recursion and malformed scope snapshots. Related checks pass
**1,271 focused Node / 2,854 Bun tests**. Two four-process recoveries verify plain
and byte source input: the second process pauses before the arithmetic write,
the third completes the external command, and the fourth restores the caller.
Earlier commands and substitutions run once; sourced input is not recreated.

Native checks corrected two old fixtures that treated registered commands like
shell functions: redirection substitution produces one parent CHLD notification,
and an external descriptor move leaves the parent's descriptor available.
Document signal tests now explicitly use a shell function receiver to retain
coverage of a caught signal changing the current shell during preparation.
Host KILL tests distinguish active external-child termination from caller
termination. The complete suite, lint and publication verification are pending.

Final full Node validation passes **29,404 tests**. The focused Bun run passes
**2,854 tests**. Build, lint, both typechecks and both fresh-process cases pass.

External-parameter publication **0.0.385** is verified against remote revision
**f45ecbd114f8730a5f9e9c9b94514e1f43e22fb9**: downloaded SHA-512 and archive
`gitHead` match. The installed archive passes **1,387 Node / 1,387 Bun tests**
and three four-process recovery cases. Its 105 files contain runtime output,
manifest, README and license. The disposable installed consumer was removed.
Malformed-substitution publisher **52142055103** remains in progress.

The child-scope fix is local commit **5d08d82fcb6**, verified on remote main as
**639d402a01d21bd74ff541678495ab6d43ee62e9** with matching scoped trees. Root CI
**52144959174** passed; publisher **52144959138** is running. The disposable
delivery checkout was removed. Malformed-substitution publisher **52142055103**
passed and published **0.0.386**; downloaded verification is running.

## Monitored redirected command status — 2026-12-27

A follow-up recorded Bash comparison found **six failures in ten direct/restore
cases**. `set -m; ! cat <<< value` inverted the command status in both the child
and the foreground waiter, returning 0 with PIPESTATUS 1 instead of 1 with
PIPESTATUS 0. Redirection failures and OR branches were inverted too.

Completion now leaves raw status in a foreground child that owns the redirect;
its parent waiter applies negation once. The nearest-child ownership check also
continues to stop at recursive substitution boundaries. Snapshot format remains
296 because the serialized state is unchanged. The focused **1,360 Node tests**
pass; full checks and fresh-process verification are running.

Malformed-substitution artifact **0.0.386** now verifies downloaded SHA-512 and
`gitHead` against **394ca0af780a27e4e58ac4ff329d3095099663ae**. Its fresh consumer
passes **2,106 Node / 2,106 Bun tests**, three malformed-status four-process
recoveries, and three external-parameter four-process recoveries. The installed
consumer was removed. These receipts cover publication separately from remote
commit delivery.

The monitored-status follow-up passes **29,414 full Node / 312 focused Bun
tests**. Its completed build passes two four-process recoveries: a successful
negated command restores status 1 / PIPESTATUS 0, while a failed redirection
restores status 0 / PIPESTATUS 1 without dispatching the command. Both restore
the caller's unset variable and execute the earlier marker once.

The monitored-status correction is local commit **df39c909df2**, verified on
remote main as **ef1a1442050b8d2a9a128350e269a9f898a68dca**. Root CI
**52145569977** passed. Its publisher **52145569875** is pending behind
child-scope publisher **52144959138**. Both releases still need downloaded
artifact verification. The delivery checkout was removed.

A further native comparison of **81 external-redirection cases** across monitor,
pipeline and background contexts found no mismatches. Nine prefix-assignment
scope/order comparisons also match Bash; no prefix implementation change is
needed. Evidence from these completed comparisons was temporary.

## Failed external redirection admission — 2026-12-27

A one-command ceiling exposed a second charge when an admitted external command
failed during redirection expansion. The discard continuation called admission
again while the unwind frame obscured the redirect owner. It now consults and
retains the redirect's existing admission before charging. Snapshot shape and
format 296 remain unchanged.

The corrected regression fixtures cover arithmetic errors, required parameters,
and an invalid transform of a populated variable, directly and after every
restore. An initially unset transform operand was corrected after native Bash
confirmed it is empty rather than an error. Checks pass **3,414 focused Node /
250 Bun tests**, build, lint and both typechecks. Three two-process recoveries
retain one earlier effect and two total admissions under a saved ceiling of two;
restoring with a larger requested limit does not raise it.

Child-scope publisher **52144959138** passed and published **0.0.387**. Downloaded
artifact validation is running. The monitored-status publisher remains pending.

The admission fix is local commit **0848c74bede**, verified on remote main as
**cb497e93c10afc33acdf220db76fe567708127a3**. Root CI **52146430228** passed.
Publisher **52146430219** is queued behind monitored-status publisher
**52145569875**. The temporary API rate limit reset at 17:40:22 UTC and monitoring
resumed; authentication remained valid. Its delivery checkout was removed.

Downloaded **0.0.387** verifies SHA-512 and `gitHead` against
**639d402a01d21bd74ff541678495ab6d43ee62e9**. The installed 105-file archive passes
**1,283 Node / 1,283 Bun tests**, including streaming `yes | head`, and two
four-process redirection-scope recoveries. The installed consumer was removed.

## Prompt expansion option isolation — 2026-12-27

Native comparison exposed `promptvars` leaking from synchronous subshells and
command substitutions into their caller. The environment and snapshots already
stored the option, but both scope-exit paths omitted its restoration. Two field
restorations correct that behavior without changing snapshot format 296.

The regression matrix initially had **16 failures in 24 tests**: both initial
settings, ordinary child completion and explicit child exit, direct and restored
execution. Pipeline/background controls already passed. The tests check the
visible `${text@P}` result as well as the option query. **770 focused Node / 518
Bun tests** pass. A source-level audit of the 71 saved environment fields finds
no other field absent from the restoration assignments. Build passes; lint and
fresh-process verification are finishing.

Prompt-option build, lint and both typechecks pass. Four two-process recoveries
pause after the child option change and restore the original setting before the
caller's prompt expansion. Each earlier marker runs once. No runtime capability
or filesystem is carried between processes for these cases.

Prompt-option isolation is local commit **83c22aa4417**, verified on remote main
as **af81b419c84ba384ff99d440718bacfddba3fb27**. Root CI **52147263970** passed.
The latest pending publisher **52147263927** replaced older pending run
**52146430219**, as required by the release queue. It includes both admission
and prompt-option corrections. Monitored-status publisher **52145569875** is
still running. The temporary delivery checkout was removed.

An additional **81-script exact-budget recovery audit** passes across direct,
monitored and pipeline contexts. Restoring every boundary preserves the
uninterrupted command count, command calls, status and output bytes under an
exact command ceiling; requesting a larger ceiling on restore does not raise it.

Downloaded **0.0.388** verifies SHA-512 and `gitHead` against
**ef1a1442050b8d2a9a128350e269a9f898a68dca**. The installed 105-file archive passes
**1,302 Node / 1,302 Bun tests**, streaming pipelines, and four four-process
recoveries covering external redirection scope and monitored command status.
The isolated consumer was removed. Publisher **52147263927** is now running.

A further **384-case native shell-option comparison** matches after restoring
every boundary: all supported `set` and `shopt` options, both initial settings,
subshell/substitution normal and explicit-exit paths, pipeline and background
controls. No additional option isolation change is required.

## External redirection failure status — 2026-12-27

A 150-case trap/command-modifier comparison exposed 18 mismatches: failed
external redirections forced status 1, hiding Bash's status 127 for missing
parameters and invalid transforms in the parent execution context. The earlier
recovery checks mostly asserted subsequent output and therefore missed the
failed command's status. Explicit child shells and errexit retain status 1.

The dedicated recorded matrix reproduced **84 failures in 168 tests**, covering
required values, nounset scalar/length/index expansion, invalid transforms and
arithmetic controls across direct, monitored, modifier, function, subshell,
substitution, pipeline/background simple and compound, negation, ERR and
here-document contexts. The unwind now retains the selected status, and excludes
the external redirection wrapper when identifying a real child shell. Format
**297** accepts that pending status only for the matching redirection discard
continuation. Prior-format snapshots reject.

The full local Node suite passes **29,612 tests**. A subsequent live pause test
also passes (the focused file is **169/169**); it checks status before cleanup,
malformed continuations, old-format rejection, exactly one diagnostic and zero
receiving-command calls. **1,456 Bun tests** pass. Build, lint and both typechecks pass. Three two-process recoveries preserve earlier effects once,
selected statuses 1/127/127, and the original command ceiling. The 150-case native
trap/modifier comparison now has zero mismatches.

Redirection-status correction is local commit **bbc467cf1a0**, verified on remote
main as **76a6e81a3c7b1de6af0de8a4042488188a9a19b6** with identical package and plan
trees. Package CI **52149475445** and publisher **52149475330** are running.
The delivery checkout was removed. Prompt-option publisher **52147263927**
passed and published **0.0.389**; downloaded artifact verification is running.

Downloaded **0.0.389** verifies SHA-512 and `gitHead` against
**af81b419c84ba384ff99d440718bacfddba3fb27**. Its 105-file archive passes
**1,517 Node / 1,517 Bun tests**, four four-process scope/status checks, three
two-process admission checks and four two-process prompt-option checks.
The installed consumer was removed.

## Process substitution error context — 2026-12-27

A follow-up comparison found that process substitution's explicit background
frame must count as a real child shell when selecting expansion-failure status.
All **18 new direct/restore tests** initially failed, covering input/output
process substitutions and function bodies, with nounset, required parameters
and invalid transforms. One condition retains status 1 in these child shells.
The focused Node run passes **583 tests**. Snapshot format remains 297.

Process-substitution checks also pass **244 Bun tests**, build, lint and both
typechecks. Six two-process recoveries resume input/output process substitutions
at failure cleanup, retain one earlier effect, never invoke the failed command,
and report child status 1. The previous exact root run **52149475445** was
cancelled by replacement; the newer descendant root run remains queued.

Process-substitution correction is local commit **b785197bdf0**, verified on
remote main as **cf2f29f6a5a87b178fd7401a36ab160646db7e7e**. Publisher
**52150225214** is queued behind status publisher **52149475330**; root run
**52150225276** is queued. The delivery checkout was removed.

## Foreground coprocess descriptor redirection — 2026-12-27

Native comparison confirms that a foreground external command may duplicate
an original coprocess descriptor for input/output. Pipeline, background and
explicit subshell commands cannot. The new external redirection scope closed
these descriptors before expansion; monitored foreground jobs did likewise.
Eight initial direct/restore read/write tests exposed the bug. Six isolation
controls already behaved correctly after correcting the test's diagnostic case.

Foreground scopes now retain the originals through redirection. Invocation
construction removes the original slots using the saved caller's coprocess
receipts, while keeping explicit duplicates. Tests exercise the command's actual
filesystem view to confirm both original slots are inaccessible. Nested
`builtin command` dispatch is covered too. The focused Node and Bun runs each
pass **320 tests**; four additional failure-cleanup tests and the full Node
suite are running. Snapshot format remains 297.

The full Node suite passes **29,653 tests**. All four failure-cleanup cases
preserve the caller's original descriptor after a later redirect fails; no
receiver is invoked and all pipes are released. Build, lint and both typechecks
pass. Four three-process read/write recoveries cover direct and monitored
commands, pausing before descriptor duplication and again before invocation.
They preserve earlier effects exactly once and reject access to both original
coprocess slots from the external command.

Coprocess redirection is local commit **9e78c651144**, verified on remote main as
**4fa879e880949e10495f248ac9860146b1472b06**. Latest publisher **52151055824**
replaces pending process-status publisher **52150225214** and contains both
follow-ups. Root CI **52151055754** is pending. The delivery checkout was removed.
A repeated **28-case native comparison** now matches across process input/output,
process functions, coprocesses, pipeline functions and background scopes.

The four three-process coprocess exchanges also pass with **one-byte pipes**,
covering blocked producer/consumer progress across restart. Status publisher
**52149475330** passed; exact artifact verification is running. Latest publisher
**52151055824** has started. The exact root run **52151055754** was cancelled by
queue replacement; a newer descendant is pending.

Downloaded **0.0.390** verifies SHA-512 and `gitHead` against
**76a6e81a3c7b1de6af0de8a4042488188a9a19b6**. The archive passes **1,686 Node /
1,686 Bun tests** and the external-scope, monitored-status, admission and
prompt-option process recoveries. The monitored restart fixture was corrected
to expect the deliberately fixed PIPESTATUS 127 instead of the previous 1.
Verification then passed and the isolated consumer was removed.

## Background list error context — 2026-12-27

A native comparison distinguishes an asynchronous `&&`/`||` list from a single
background command or function. The list owns a real child-shell execution
context and reports expansion failures as 1. The recorded matrix reproduced
**12 failures in 64 direct/restore tests**, including two rejected nounset
snapshots; foreground monitored, function, negation, timing and arithmetic
controls were already correct. The existing status selector now recognizes
multi-command asynchronous lists while excluding single foreground jobs.

The nounset recovery failures came from the structural frame ceiling: a simple
source unit with no parameter-operator nodes can hold an additional explicit
external-redirection scope during unwind. The ceiling now counts those scope
frames separately; existing ownership validation still checks each scope against
its command and redirections. The status selector alone fixed 10 of the 12
failures; this frame accounting addresses the remaining two restore failures.

Background status checks pass **890 focused Node tests**, plus the subsequent
scope-forgery test (**65/65** in the new file), and **543 Bun tests**. Six
two-process `&&`/`||` recoveries retain one earlier marker, skip the failed
receiving command and preserve the child status seen by the branch and waiter.
Duplicating the retained external scope before or after its original is rejected.
Build, lint and both typechecks pass. Format remains 297.

Background list status is local commit **aeecfc36c3af**, verified on remote
main as **3d8d02cf166aa891cd17151379380fdf9dbcf3c6**. Publisher
**52152630121** and root CI **52152630159** are pending. The delivery checkout
was removed. Twelve coprocess command-substitution comparisons pass with direct,
function and group bodies, monitored and unmonitored, including restore at each
event. Native monitored job completion notices differ from durable output.

Downloaded **0.0.391** verifies SHA-512 and `gitHead` against
**4fa879e880949e10495f248ac9860146b1472b06**. Its 105-file archive passes
**1,783 Node / 1,783 Bun tests**, including process-substitution failure recovery
and four three-process coprocess exchanges with one-byte pipes. The isolated
consumer was removed. Descendant root CI **52151475650** passed and ancestry
confirms it includes the coprocess change. GitHub API rate limits temporarily
prevent queries for the pending background-status runs.

## Replaced coprocess slots — 2026-12-27

The invocation filter removed an original coprocess slot even when the command
explicitly replaced it with a here-string, file or ordinary duplicate. A recorded
Bash matrix reproduces **48 failures in 72 tests**, covering both original slots,
monitoring and restoration after every event. The filter now compares descriptor
identities against the saved caller's original endpoints. Replacements survive;
self-duplicates, copies of the other original endpoint and a slot overwritten by
an earlier `exec` still close as Bash does.

The focused Node and Bun runs each pass **732 tests**. Build, lint and both
typechecks pass, including the final fixture change.
Four three-process recoveries stop before replacement and before invocation,
retain the earlier effect once, read the replacement once and release all pipes.
Format remains 297. A separate monitored process-substitution redirection failure
was reproduced during the matrix and is the next implementation target.

Replacement handling is local commit **c783bf6dacc5**, verified on remote main as
**c6cbd7a7fceae214c38a320354ff7313d6e79c93**. Exact root CI **52153471669**
passed; publisher **52153471696** is pending. The delivery checkout was removed.
Background-status exact root CI **52152630159** also passed; its publisher
**52152630121** remains in progress. API queries resumed after the rate reset.

## Monitored process-substitution redirection ownership — 2026-12-27

`set -m; cat < <(printf payload)` lacked a process-resource owner after the
foreground job fork. Six input/output/combined direct and restored tests failed
with `Missing process substitution command scope`. The existing foreground
background frame now retains these endpoints when there is no inner list frame.
Normal completion and unwind emit the same release checkpoints as list-owned
substitutions. Descendant tasks clear copied ownership, and shell reopening
recognizes the foreground frame's existing endpoint lease.

Snapshot format **298** validates this ownership only on the active foreground
frame in its body phase. Tests reject duplicate endpoints, moved inherited
ownership and forged frame phase/kind. Nested substitutions, failure cleanup,
STOP/fg, TERM/KILL and reused coprocess slots are covered with one-byte pipes.
The original full run passed 29,811 cases with three new signal-harness failures;
the harness now resumes its gate on fg and waits for admission before cancellation.
The corrected **16 tests pass on Node/Bun**. The prior focused Bun run passed
**810 tests**. The final full run, build and lint/typechecks are running.
Four three-process recoveries preserve input/output/nested/combined streams and
run each receiving command once after restart.

The final full Node run passes **29,814 tests**; build, lint and both typechecks
pass. The 16 final monitored-process tests also pass in Bun. A four-process
recovery additionally pauses at `before-process-release`, then releases the
foreground endpoint without replaying its command. Background-status publisher
**52152630121** succeeded; downloaded artifact verification follows.

A further native comparison identified descriptor close-on-exec state as the
next target: `exec 63<&0; cat /dev/fd/63 63<&0` keeps the explicit replacement,
while self-duplication closes it. A duplicate of an original coprocess endpoint
in fd 3 also closes on external invocation, although it remains usable for shell
redirection to stdin. Descriptor identity alone cannot represent this flag.

Monitored process ownership is local commit **0a1944ac0c83**, verified on remote
main as **208790c0dc6469fac507b645f4df86768af08521**. Exact root CI
**52154617564** passed; publisher **52154617580** is pending behind replacement
publisher **52153471696**. The delivery checkout was removed.

Downloaded **0.0.392** verifies SHA-512 and `gitHead` against
**3d8d02cf166aa891cd17151379380fdf9dbcf3c6**. Its 105-file archive passes
**1,848 Node / 1,848 Bun tests** and all selected fresh-process checks, including
six background-list failure recoveries. The isolated consumer was removed.

## Descriptor close-on-exec flags — in progress 2026-12-27

A new 40-case reference matrix reproduces **20 failures**. Duplicating an
original coprocess endpoint to fd 3 preserves its close-on-exec flag; an ordinary
replacement clears it. Bash's exec cleanup also restores a previously flagged
high descriptor after overwriting it, so `exec 63<<<replacement` retains the
original coprocess reader. Native probes confirm these cases and upstream Bash
5.2 redirection handling explains the flag propagation and exec undo behavior.

The implementation now stores per-environment descriptor flags and saved flags
in redirection/unwind frames, propagates flags on duplication, clears them on
open/close, restores them during undo, and filters external invocation descriptors
by their actual flags. Snapshot format 299 is under validation; no delivery of
this flag change yet. The first direct cases pass; restore validation and the
broader descriptor/exec suites are being checked.

Flag propagation passes the initial 40 cases, then 92 expanded Node/Bun cases
including exec's fd-10 threshold, scope undo and malformed flag receipts. Three
older coprocess tests expected fd 3 to remain visible to external commands;
native Bash confirms it closes, and those expectations were corrected. The full
Node suite passed **29,854 tests** before the later matrix additions; the focused
Bun suite passed **2,088 tests**. Four three-process flag recoveries pass.

A one-byte-pipe audit then reproduced a further deadlock: a whole background
external command retained a flagged writer lease while waiting for EOF on its
input. Both direct and restored tests timed out; native Bash completes with `x`.
Whole external commands now release excluded inherited endpoints at the existing
`before-pipe-close` boundary before invocation. The existing exec close receipt
validation also covers these whole-command boundaries. Both cases pass; final
broader checks follow. Later shell commands must retain their descriptors, so
compound-body controls were added too.

The final 96-case flag/pipe matrix passes, including compound-body controls.
The focused Bun run passes **2,140 tests**. Build passes; final full Node and
lint/typechecks are finishing. Five three-process recoveries preserve flag
aliases, explicit replacement, exec restoration, scope undo and the blocked
writer-close checkpoint. The four monitored process-substitution recoveries
also pass on the new format. Publisher **52153471696** succeeded with **0.0.393**;
downloaded artifact checks are running.

Final validation passes **29,910 Node tests**, **2,140 focused Bun tests**, build,
lint and both typechecks. All five descriptor-flag fresh-process checks and the
four monitored-process checks pass on format 299. The EOF regression completes
in milliseconds after releasing the excluded task endpoint; the test retains a
bounded timeout to catch recurrence of the deadlock.

Descriptor flags are local commit **ea2fbd8ed936**, verified on remote main as
**108b41f36d0256b92d9d21d758f57340541a8dcc**. Publisher **52156538476** is
pending behind monitored-process publisher **52154617580**; root CI
**52156538491** is running. The delivery checkout was removed.

Downloaded **0.0.393** verifies SHA-512 and `gitHead` against
**c6cbd7a7fceae214c38a320354ff7313d6e79c93**. The 105-file archive passes
**1,920 Node / 1,920 Bun tests**, including four three-process replacement checks.
The isolated consumer was removed.

A follow-up native comparison reproduced a fatal-cleanup flag error after two
redirections to the same fd. Descriptor identity was restored from the scope's
original table, but its flag came from the last intermediate undo entry. An EXIT
handler could therefore lose an originally inheritable descriptor. The failing
restored test expects Bash's `original\n`, exit 1. Cleanup now selects the flag
from the same saved scope as the restored descriptor.

The corrected fatal-cleanup matrix reproduces **8 failures** before the fix and
passes all eight afterward, with inheritable/flagged originals, direct/nested
calls and continuous/restored runs. The focused Node and Bun suites each pass
**667 tests**. Build, lint and both typechecks pass, including the final test
file. Four two-process recoveries preserve one earlier marker, one failing
command and one EXIT-handler inspection, with the original visibility and status.
Format remains 299. Flag commit root CI **52156538491** passed.

Fatal cleanup is local commit **e4ca9a0c1124**, verified on remote main as
**25152cd855d53b67f77f803235399aa42b6d2024**. Root CI **52157118902** passed;
publisher **52157118836** is running. It superseded pending flag publisher
**52156538476**. The delivery checkout was removed.

Downloaded **0.0.394**, from successful publisher **52154617580**, verifies
SHA-512 and archive `gitHead` against **208790c0dc6469fac507b645f4df86768af08521**.
The 105-file archive passes **1,944 Node / 1,944 Bun tests** and the selected
fresh-process checks, including four monitored process-substitution recoveries.
The isolated consumer was removed.

A native descriptor audit matches Bash in **300 continuous / 300 restored**
move/duplication/scope cases, followed by **320 restored** named/repeated move
cases. These are ad hoc comparisons, separate from maintained suite counts.

## Sole-subshell and pipeline coordinator endpoints — 2026-12-27

A streaming audit reproduced ten timeouts with one-byte pipes. Bash completes
`(cat <&4)` and `(cat <&4) | cat` in background jobs after the parent closes its
writer; the durable task kept flagged inherited writers alive. Sole commands
inside explicit subshells now release excluded task endpoints before invocation.
The scheduler for a whole background/foreground pipeline also releases its own
extra leases after the stages inherit theirs. Pending coordinator closes are
serialized and validated against the canonical owning job, including jobs saved
while their parent executes another subshell. Snapshot format is **300**.

The initial full Node suite passes **29,931 tests**. The expanded 16-case
regression file covers nested subshells, `command`, outer redirections, pipeline
stages, later-command controls, malformed receipts, TERM/KILL cleanup and a
hidden owning job. Two three-process recoveries pause before endpoint release,
then finish without repeating the earlier marker or the consuming command.
Focused Node checks pass **188 cases** before the final hidden-owner case;
final Bun/build/lint checks are finishing. Fatal-cleanup publisher
**52157118836** succeeded with **0.0.395**; its downloaded verification is running.

The same ad hoc audit identified process-substitution child ownership as the
next follow-up: `cat < <(cat <&4)` can retain a flagged writer in its child scope.
No fix to that separate child-scope path is included yet.

Final focused Bun checks pass **216 tests** across eight files. The 16-case
regression file passes, including the hidden-owner case. Build, lint and source/
test typechecks pass. Both three-process release-boundary checks pass on format
300. Full-suite count above predates the last three focused cases.

Downloaded **0.0.395** verifies SHA-512 and archive `gitHead` against
**25152cd855d53b67f77f803235399aa42b6d2024**. Its 105-file archive passes
**2,055 Node / 2,055 Bun tests**, all selected fresh-process checks, and the four
fatal-cleanup recoveries. The isolated consumer was removed.

The sole-subshell/pipeline lease fix is local commit **7ce7328cc897**, verified
on remote main as **0a5dcca67a6c22a5f3f923acd1c57eee00e783f2**. Root CI
**52159158078** and publisher **52159158011** are running. The delivery checkout
was removed.

## Process-substitution terminal commands — 2026-12-27

Eighteen one-byte-pipe tests reproduced timeouts before the fix. Process
substitutions now release excluded inherited endpoints before their final direct
external command, including semicolon/conditional lists and later source units.
The decision preserves pending shell work, nested scopes, process endpoints,
EXIT/ERR handlers and caught signals; ignored real signals and DEBUG/RETURN
handlers match Bash's distinct handling. Existing invocation close receipts and
format **300** cover the decision. Shared runtime/snapshot checks inspect the
same AST location and selected environment, including external-redirection scope.

All **37 focused cases**, **29,971 full Node tests**, and **222 focused Bun tests**
pass. Build, lint and source/test typechecks pass. Four three-process recoveries
cover direct, conditional, newline-separated and DEBUG-trapped bodies: one
marker and one consuming command each, with output `x` and status zero.
Previous-change root CI **52159158078** passed; publisher **52159158011** remains
running.

Native function-call probes identified the next remaining case: a final function
in a process substitution can also replace the child shell. Bash selects its
final-command optimization when entering the function, before the function can
install an EXIT trap; a successful replacement also skips RETURN handlers.
The direct-command fix above does not yet change that function path.


Downloaded **0.0.396** verifies SHA-512 and archive `gitHead` against
**0a5dcca67a6c22a5f3f923acd1c57eee00e783f2**. Its 105-file package passes
**2,071 Node / 2,071 Bun tests**, including both fresh-process subshell endpoint
recoveries. Root CI **52159158078** and publisher **52159158011** passed.
The isolated consumer was removed.

The direct process-substitution change is local commit **7cd444eaea64**, verified
on remote main as **313f088c64281dbdfbd5259da05ee51129530ce5**. Root CI
**52160109061** and publisher **52160109107** passed. Downloaded **0.0.397**
verifies SHA-512 and archive `gitHead`; its 105-file package passes
**2,108 Node / 2,108 Bun tests** and all selected fresh-process recoveries,
including the four direct process-command cases. The delivery checkout and
isolated consumer were removed.

## Terminal process-substitution functions — 2026-12-27

Recorded Bash behavior and failing streaming tests established that a final
function can replace its process-substitution shell. The AST call frame now
retains that decision from function entry, including nested calls and function
redirections. The final external command releases excluded inherited endpoints
and exits the replaced process without running RETURN/EXIT handlers installed
inside that function. Missing commands and failed external redirections preserve
the same exit path. Snapshot format is **301**; restore validates caller and
function terminal positions, external-redirection provenance and replacement
unwinds. Nonterminal and compound-body controls retain their shell leases.

TERM/KILL tests exposed valid coprocess cleanup scheduled above an interrupted
unwind. Restore now accepts that interleaving while still validating the cleanup
against its completed owning job; forged owners remain rejected. All **31**
function tests pass, including restoration at every event and cancellation before
and after invocation. Final broader checks are running.

A separate native comparison reproduced direct-command selection happening too
late when DEBUG installs EXIT: Bash selects replacement before DEBUG, while the
current direct-command path rechecks traps afterward. This remains the next
validated follow-up, outside the terminal-function fix.

The final full Node suite passes **30,011 tests**. Focused Bun checks pass
**204 tests** across six files. Five fresh-process scenarios (simple, locals,
RETURN, installed EXIT, nested functions) each pass through four separate
launches, pausing at function entry, endpoint release and command completion:
one marker, one consuming command, output `x`, status zero, no remaining pipes.
Build, lint, source typecheck and test typecheck pass.


The terminal-function fix is local commit **f6867b445421**, verified on remote
main as **c74425df1c331915f08809ec7147f55de471b7f7**. Root CI **52162869125**
and publisher **52162869154** are running. The delivery checkout was removed.

## Process-substitution DEBUG selection — 2026-12-27

Four descriptor-lease cases and ten output cases failed before the fix. The
final direct command now records its replacement decision before DEBUG runs,
then preserves it across redirection setup, invocation, missing-command failure
and unwind. A DEBUG handler that installs EXIT/ERR or a signal handler cannot
retroactively retain the shell; removing an existing trap does not retroactively
select replacement. Terminal functions still recheck their own entry-time trap
state, matching recorded Bash behavior. Snapshot format is **302**.

The expanded direct-command and DEBUG matrices pass **72 tests**, including
one-byte streaming deadlock regression, every-event restore, handler controls,
explicit exec, missing commands, failed descriptors and forged selection
locations. Full package, Bun, build and lint/typecheck verification is running.


The final full Node suite passes **30,037 tests**; focused Bun checks pass
**395 tests** across six files. Three four-process recoveries pause before DEBUG,
before endpoint release and after command completion for EXIT, ERR and signal
handler installation. Each finishes with one marker and one consuming command,
output `x`, status zero and no remaining pipes. Build, lint, source and test
typechecks pass after an explicit annotation in the new test. Root CI **52162869125** passed for the terminal-function release.

A separate nested-substitution audit reproduced three further deadlocks:
`cat < <(cat < <(:) <&4)`, its DEBUG variant and its terminal-function variant.
Bash finishes each with `x`; the current durable core retains its inherited
writer while nested process endpoints are present. This is the next validated
endpoint-lifetime follow-up, separate from DEBUG selection timing.


The DEBUG selection fix is local commit **8c17c48131d1**, verified on remote
main as **9bbbce871473e873ed362a0b846a39c7287d1d7c**. Root CI **52163704510**
is running; publisher **52163704573** is queued behind the terminal-function
release. The delivery checkout was removed.

## Nested process-substitution endpoint release — 2026-12-27

Expanded native comparisons found seven terminal nested-substitution variants
that finish in Bash but timed out in the durable core; a definition-redirection
control already passed. The maintained regression matrix reproduced fifteen
timeouts plus one restore rejection before the fix. Direct/function replacement
checks no longer reject a command merely because its list owns nested process
endpoints. The invocation's actual descriptor table still determines which
inherited endpoints can be released. Snapshot format remains **302**.

All **23 focused cases** pass, including multiple nested inputs, an output
consumer, DEBUG-installed EXIT, function body/call/definition redirections,
every-event restore, TERM/KILL before and after invocation, and rejection of a
forged close for a descriptor retained by the invocation. Full package, Bun,
build and lint/typecheck checks are running.


The final full Node suite passes **30,060 tests** and focused Bun checks pass
**190 tests**. Five four-process recoveries cover direct/multiple nested inputs
and function body/call/definition redirections. Each runs its marker and consuming
command once, emits `x`, exits zero and leaves no pipes. Build, lint and source/
test typechecks pass. Root CI **52163704510** passed for DEBUG selection.

A separate audit confirmed that ordinary background/pipeline function calls
retain their shells in both Bash and the durable core, so no change is warranted
there. It also reproduced six mismatches for final commands after explicit
subshell preludes, including `(:; cat) <&4`, conditional lists, pipeline use and
DEBUG-installed EXIT. Bash finishes these with `x`; the current sole-command
subshell check retains an excluded writer. A command with its own redirection
and an existing EXIT handler are negative controls and retain their shells in
both implementations. This is the next validated follow-up.


Downloaded **0.0.398** verifies SHA-512 and archive `gitHead` against
**c74425df1c331915f08809ec7147f55de471b7f7**. Its 105-file package passes
**2,148 Node / 2,148 Bun tests** and all selected fresh-process recoveries,
including the five four-process terminal-function cases. Publisher
**52162869154** passed; the isolated consumer was removed.

The nested endpoint fix is local commit **1ff8abb09770**, verified on remote
main as **ecdd82747af4769fa31ec28c5318556903069140**. Root CI **52164364654**
passed and publisher **52164364672** is running. The queued DEBUG-only publisher
**52163704573** was superseded; the newer revision includes both changes.
The delivery checkout was removed.


## Subshell commands after a prelude — 2026-12-27

The maintained streaming matrix reproduced twelve timeouts before the fix.
Final external commands after subshell preludes now retain the selected real
subshell scope before DEBUG, and use it for endpoint release and exit unwind.
The release check follows sole enclosing subshells and verifies that no caller
work remains. Conditional-list ownership is checked against the containing task,
not the number of commands in the inner list. Own-command redirections, existing
handlers, and additional caller work retain their shell. Snapshot format is
**303**; restore validates the selected AST scope and replacement unwind.

All **32 focused cases** pass: semicolon and conditional lists, persistent stdin,
pipeline and nested subshell scopes, handler controls, parent EXIT restoration,
missing commands, forged scope references and TERM/KILL before/after invocation.
Broader Node/Bun, build/typecheck and fresh-process verification is running.


The final full Node suite passes **30,092 tests**, with **136 focused Bun tests**.
Build, lint and source/test typechecks pass. Five four-process recoveries cover
prelude, conditional list, persistent stdin, nested subshell and DEBUG-installed
EXIT. Each runs the earlier marker and consuming command once, emits `x`, exits
zero and leaves no pipes.

A modifier audit identified the next distinction: `! (:; cat) <&4` and
`! (exec <&4; cat)` finish in Bash but still retain a writer in the durable core.
Negating the inner simple command or timing the subshell retains the shell in
both implementations. The existing traversal rejects an outer negation before
checking its selected subshell; that remains a separate follow-up.


The subshell-prelude fix is local commit **a7fbed779a32**, verified on remote
main as **da66c3a712ab978bd315fcd18d6104f2c7ec7e1a**. Root CI **52165630226**
and publisher **52165630174** are running. The delivery checkout was removed.
Publisher **52164364672** passed with **0.0.399**, containing both DEBUG timing
and nested-substitution fixes; downloaded artifact verification is running.


## Outermost subshell negation — 2026-12-27

Native probes and maintained tests reproduced ten timeouts for outer-negated
standalone background subshells, including sole commands, own redirections and
nested subshells. The traversal now leaves status handling with the outer job
and only treats a nested inversion as requiring a waiting shell. Inner negation
and later caller work remain explicit controls. The initial **117-test** matrix
passes, including recorded background wait status zero. Snapshot format remains
**303**; the same traversal validates pending endpoint closes. Broader targeted
Node/Bun, build, lint/typecheck and fresh-process checks are running.


Downloaded **0.0.399** verifies SHA-512 and archive `gitHead` against
**ecdd82747af4769fa31ec28c5318556903069140**. Its 105-file package passes
**2,197 Node / 2,197 Bun tests** and every selected fresh-process recovery,
including DEBUG selection and nested endpoint ownership. The isolated consumer
was removed. Root CI **52165630226** passed for the subshell-prelude change;
publisher **52165630174** remains running.

The outer-negation check passes **299 Node / 299 Bun tests** across thirteen
relevant suites, covering background status/recovery, pipelines, explicit exec,
subshell scopes, endpoint receipts and unwind. Build and typechecks are finishing.


Build, lint and source/test typechecks pass for outer negation. Five four-process
recoveries cover prelude, sole command, own redirection, nested subshell and
DEBUG-installed EXIT. Each runs its earlier marker and consuming command once,
emits `x:0` (including the recorded background wait status), exits zero and
leaves no pipes. No further source change was required after the targeted matrix.


The outer-negation fix is local commit **5599ad971837**, verified on remote
main as **cc19fbde407305cd1c503d651bed76b917c5a891**. Root CI **52166210528**
passed; publisher **52166210600** is queued behind the subshell-prelude release.
The delivery checkout was removed.


An ad hoc coprocess-completion audit passes **153 restored handler-boundary
scenarios**, with matching uninterrupted runs and **370 cleanup overlaps**.
It covers USR1, ERR, RETURN, DEBUG, CHLD, EXIT and handlers that return, break or
exit. Each host hold command runs once and every final snapshot has no pipes.
No additional runtime change was warranted by this audit.


A 300-case ad hoc Bash comparison passes for replacement/control-flow behavior
across ordinary, pipeline, process-substitution and background contexts, five
trap setups and fifteen command/function/control bodies. Six generated nested
subshell samples were corrected to include separating whitespace and rerun;
arithmetic parsing of adjacent `((` was not counted as subshell coverage.
Uninterrupted and every-event-restored output, status and host invocation counts
match. No runtime change was warranted by this matrix.


## ERR eligibility before execution — 2026-12-27

Recorded Bash probes reproduced newly installed ERR handlers firing retroactively
for function calls and commands whose DEBUG handler installed ERR. Eligibility
now lives in the enclosing and-or AST frame, selected before execution; a
previously eligible command still uses the current handler definition. Ignored
ERR is not eligible. Snapshot format **304** validates that selection and keeps
it through recovery. The regression began with **26 failures / 36 cases**;
all **37 cases**, including malformed snapshot rejection, now pass.

The full Node suite passes **30,146 tests**, with **607 focused Bun tests**,
build, lint and source/test typechecks passing. Five four-process recoveries
retain exact marker/false invocation counts and recorded handler output. The
384-case failure differential now passes **380 cases**, reducing the previous
38 behavioral mismatches to four instances of a separate terminal nested-subshell
ERR duplication. Those four are a validated follow-up; the matrix is not recorded
as wholly passing. Native Bash source confirms ERR eligibility selection before
simple commands, DEBUG, compound redirections and pipelines.

Downloaded **0.0.400** verifies SHA-512 and archive gitHead against
**da66c3a712ab978bd315fcd18d6104f2c7ec7e1a**. Its 105-file payload passes
**2,229 Node / 2,229 Bun tests** and selected fresh-process recoveries.
The isolated consumer was removed. Root CI **52165630226** and publisher
**52165630174** both passed. Outer-negation publisher **52166210600** is running;
its root CI **52166210528** passed.


ERR eligibility is local commit **6c110e90abdf**, verified on remote main as
**5440b3aa99619e35b11dd51b63ae4b5b50ab9cdc**. Root CI **52168202940** passed;
publisher **52168202908** is running. The delivery checkout was removed.
Outer-negation publisher **52166210600** passed with **0.0.401**. Its downloaded
artifact passes **2,246 Node / 2,246 Bun tests**; fresh-process checks are finishing.

## Sole subshell replacement and inherited handlers — 2026-12-27

Recorded Bash cases reproduced **28 failures / 40 cases** where sole external
commands or nested sole subshells incorrectly retained ERR or DEBUG-installed
EXIT handlers. Sole commands now retain their real subshell replacement scope
regardless of inherited handlers. A nested sole subshell transfers its result
through the replacing outer scope without running the removed shell's handlers.
Commands after a prelude retain their existing trap-dependent selection.
Snapshot format **305** validates both forms of replacement unwind.

All **30,190 Node tests** pass, with **392 focused Bun tests**, build, lint and
source/test typechecks passing. Four four-process recoveries preserve the
single marker and failing-command invocations, inherited ERR output, prelude
behavior and DEBUG-installed EXIT behavior. The regression file also checks
forged scope targets and TERM/KILL during nested replacement cleanup. Those
signals terminate the active subshell; its caller observes 143/137 and continues.

The **384-case failure comparison passes** after replacing its unused pipe
writer with an empty producer. Native scheduling allowed that unused writer to
receive SIGPIPE, so its exact producer status was not deterministic; the matrix
continues to compare pipeline status, handler output and invocation counts.
A separate 34-case audit leaves eight validated follow-ups: six involve a
redirection on the sole external command and two involve inner negation.
Those follow-ups are not counted as passing or resolved by this change.


Sole-subshell replacement is local commit **86f7cf82a650**, verified on remote
main as **f3af7a2b9f2012cdf7f35bc280813dd52e08a576**. Root CI **52169175380**
passed; publisher **52169175417** is queued. The delivery checkout was removed.
Downloaded **0.0.401** now also passes every selected fresh-process recovery,
verifies its SHA-512 and archive gitHead against
**cc19fbde407305cd1c503d651bed76b917c5a891**, and contains 105 payload files.
Its isolated consumer was removed after the **2,246 Node / 2,246 Bun tests**.

## Sole redirected command replacement — 2026-12-27

The initial recorded redirection matrix reproduced **12 failures / 20 tests**:
ERR and DEBUG-installed EXIT handlers were retained after a sole redirected
external command had replaced its subshell. The shared AST-scope traversal now
recognizes that external redirection scope, including failed launch, missing
input and expansion errors. Snapshot format **306** validates its replacement
unwind. The change keeps the existing redirection receipts and cleanup paths.

**1,677 Node / 1,677 Bun tests** pass across eight relevant suites, including
**98 new regression cases**, and build, lint and source/test typechecks pass.
Four four-process recoveries cover input duplication, nested scope, DEBUG and
missing parameters. Earlier marker effects occur once; failed expansion never
invokes the command. A wider audit also retained nine native cases exposing
separate descriptor-diagnostic mismatches (bad descriptors and invalid expanded
duplication targets). These are the next validated follow-up, alongside the
previously recorded sole-negation cases, and are not claimed as resolved here.


Sole redirected replacement is local commit **50e2e0e476e4**, verified on remote
main as **d23571281edfac52e79e389c85e1bff3f3279dfb**. Root CI **52169613024**
passed; publisher **52169612791** is running. The delivery checkout was removed.
Publisher **52169175417** was superseded; the current publisher includes both
sole-subshell changes. ERR-selection publisher **52168202908** passed with
**0.0.402**. Its downloaded 105-file artifact verifies SHA-512 and gitHead
against **5440b3aa99619e35b11dd51b63ae4b5b50ab9cdc**, passes
**2,283 Node / 2,283 Bun tests** and every selected fresh-process recovery.
The isolated consumer was removed.

## Descriptor error operands — 2026-12-27

Recorded native probes exposed generic EBADF messages that lost the failed
operand. The initial combined audit reproduced **44 failures / 56 cases**;
ambiguous redirects remain a separate follow-up. Bad-descriptor diagnostics now
retain the original quoting and command-substitution spelling, select the
explicit destination where Bash does, and preserve the extra named-descriptor
failure message. The existing formatter renders one word without evaluating it.
Six earlier signal/control-flow fixtures now assert the freshly recorded Bash
text; an implicit stderr-pipeline failure now asserts its numeric descriptor.

Native Bash sometimes prints an unstable address-derived number for a named
word descriptor. Five repeated probes produced both 99 and unrelated numeric
labels. The durable core deliberately reports the resolved descriptor instead.
Snapshot format remains **306**, with no added persisted state.

All **30,338 Node tests** pass. **497 focused Bun tests**, build, lint and
source/test typechecks pass. Three three-process recoveries cover input, output
and named duplication; the earlier marker and descriptor command each run once.
The regression also restores every boundary while formatting command-substitution
text, with exact invocation counts. Ambiguous-redirect native probes show that
arithmetic and nested parameter expansions repeat, while direct command
substitutions become literal text. That diagnostic expansion is the next AST-state
follow-up, together with the previously recorded sole-negation cases.


Descriptor operands are local commit **a7736a7fcd8f**, verified on remote main as
**4690b7b494040e4be5dca199896530aa787bb0ef**. Root CI **52170641810** passed;
publisher **52170641746** is running. The delivery checkout was removed.
Sole redirected replacement publisher **52169612791** passed with **0.0.403**.
Its downloaded 105-file artifact verifies SHA-512 and gitHead against
**d23571281edfac52e79e389c85e1bff3f3279dfb**, passes
**2,425 Node / 2,425 Bun tests** and all selected fresh-process recoveries.
The isolated consumer was removed.

## Ambiguous-redirection diagnostic expansion — 2026-12-27

The initial recorded Bash matrix reproduced **42 failures / 42 cases**. Bash
expands an ambiguous operand again for its diagnostic: arithmetic and nested
parameter/arithmetic substitutions repeat, while direct command substitutions
remain literal. Named descriptors instead report the variable name without
repeating expansion. Six additional named-descriptor cases initially failed and
now pass. Multiple fields retain the original operand spelling.

Diagnostic expansion now uses retained word AST frames. The new
`before-redirection-error` event follows expansion and precedes diagnostic output.
Backtick nodes retain their original spelling, including raw bytes. Snapshot
format **307** validates the diagnostic frame, owner, mode and completed fields.
Reporting reuses the original command admission. No consumer is connected.

The full **30,395 Node tests** pass, followed by six additional passing tests for
TERM/KILL at the new boundary and raw-byte/backtick operands. The final regression
file has **63 passing Node / 63 passing Bun tests**; distinct focused Bun coverage
is **481 tests**. Build, lint and source/test typechecks pass. Four four-process
recoveries preserve direct, nested, arithmetic and named-operand behavior and
exact command invocation counts. Forged diagnostic frames reject before effects.
The sole-negation ERR-selection mismatch remains the next validated follow-up.


Diagnostic expansion is local commit **3b98a341898e**, verified on remote main as
**ae783f0699d889239f7355d15551a6c6a142d571**. Root CI **52172246006** passed;
publisher **52172245970** is running. Its delivery checkout was removed.
Descriptor publisher **52170641746** passed with **0.0.404**. Downloaded artifact
verification initially hit ENOSPC and is being retried after removing old
consumer artifacts and sparsifying an old disposable checkout while preserving
all three modified source files.

## Pending SIGPIPE coalescing — 2026-12-27

A wider sole-negation audit exposed an independent recovery failure: multiple
writes from a printf ERR handler to a closed pipe inserted duplicate PIPE signals.
The existing snapshot validator correctly rejected that impossible pending-signal
queue. A minimal regression without negation reproduced both failures; writes now
reuse a pending PIPE signal. Snapshot format stays **307**, and signal validation
remains strict.

All **709 focused Node / 709 Bun tests** pass across signal recovery, streaming
pipelines, printf, ERR/EXIT handlers and child-signal errexit. Build, lint and
source/test typechecks pass. A two-process recovery at a pending PIPE write
retains exactly one false/true invocation, completes with `done`, and releases all
pipes. The sole-negation implementation is retained separately for the next
atomic change; its initial 210-case comparison passed, while a 420-case expansion
exposed the 15 PIPE-queue recovery failures fixed here.


Pending SIGPIPE is local commit **93c4a94c670e**, verified on remote main as
**29282a54182baa6dc7677887f9972ff10d86dab9**. Root CI **52173463329** passed;
publisher **52173463393** is running. Its delivery checkout was removed.
Downloaded **0.0.404** verifies SHA-512 and gitHead against
**4690b7b494040e4be5dca199896530aa787bb0ef**, has 105 payload files, and passes
**2,724 Node / 2,724 Bun tests** plus every selected fresh-process recovery.
The isolated consumer was removed. Diagnostic-expansion publisher **52172245970**
passed with **0.0.405**; its downloaded checks are finishing.

## Sole subshell inversion and fatal failures — 2026-12-27

The initial native comparison reproduced **68 failures / 210 tests**. A sole
negated subshell body now executes with its original status and ERR eligibility;
the shell applies inversion after body completion. The explicit AST frames
preserve this ordering through nested groups, functions, pipelines, conditions,
loops, select, DEBUG/ERR/EXIT handlers, return and errexit. Explicit exits and
signal termination retain their selected status. TERM waits for an active ERR
handler, while KILL skips it.

The fatal-error extension initially reproduced **12 behavior failures / 60 tests**
plus two test-fixture ownership omissions. Fatal expansion frames retain their
original status and inversion decision before EXIT. Arithmetic expansion failures
invert even with errexit; integer-value failures do not. Other expansion failures
retain their selected errexit behavior. EXIT handlers can change errexit without
reclassifying the original failure. Snapshot format **308** validates the saved
scope, original failure, mapped status and handler changes.

Further native probes exposed diagnostic paths needed by these cases: conditional
and declaration arithmetic errors now include their builtin prefix, and errexit
stops an invalid parameter subscript after the first warning, before a second
unbound/default-assignment diagnostic. Malformed eval with active errexit follows
syntax termination instead of firing ERR and then inverting a returned status.
Parser diagnostic wording remains the core's existing syntax diagnostic.

The final regression has **555 passing Node / 555 Bun tests**. Eight four-process
recoveries cover external failure, errexit, return, explicit exit, missing
parameters, arithmetic expansion, integer assignment and malformed eval. Earlier
marker and external-command effects each occur once. Forged fatal-decision frames
reject before resumed effects. Focused Bun coverage on the final implementation
passes **1,049 tests** across the new regression, prompt expansion, conditional
commands, source syntax, arrays and integer attributes/recovery. The full **30,958 Node tests** pass. A final forged errexit-suppression flag
regression reproduced acceptance of an impossible sole-body state. The guard now
rejects it, and **935 focused Node / 555 Bun tests** pass after that final check.
Build, lint, source/test typechecks and eight four-process recoveries pass. A
further 48-case recorded audit matches Bash when ERR handlers return, exit,
change errexit or remove themselves.

Downloaded **0.0.405** verifies SHA-512 and gitHead against
**ae783f0699d889239f7355d15551a6c6a142d571**, contains 105 payload files,
and passes **2,912 Node / 2,912 Bun tests** plus all selected fresh-process
recoveries. Its isolated consumer was removed.


### Reference child source ownership — 2026-12-27

The sole-subshell inversion change is local **aceed045e620**, verified on remote
main as **85a6d85beb3c255c64300fbda01bab103594b795**. Root **52175380845** passed;
publisher **52175380818** is still running. Downloaded **0.0.406** verifies
SHA-512 and gitHead against **29282a54182baa6dc7677887f9972ff10d86dab9**,
contains 105 payload files and passes **2,914 Node / 2,914 Bun tests** plus
selected fresh-process recovery checks. Its isolated consumer was removed.

The quoted-process audit exposed a separate recovery failure in an unquoted
expanded array reference. A process-substitution child retains its reference
source in the source inventory, but boundary and queued-write validation accepted
only ordinary and prompt sources. Two new recovery tests failed while their
uninterrupted equivalents passed. Both ownership checks now recognize retained
reference sources. Unknown source text still rejects before resumed effects.

The 12-case regression covers process, command and backtick substitutions, text
and invalid UTF-8 input, every-event restore, exactly-once external markers,
queued output ownership and forged source rejection. **503 Node / 503 Bun tests**
pass across reference, process-substitution, coprocess, snapshot and streaming
pipeline suites. Build, lint and source/test typechecks pass. Text and byte-source
three-process recoveries retain the pending printf write and execute each marker
once. The quoted-process parser work remains separate and uncommitted.


### Quoted process operands — 2026-12-27

Recorded Bash comparisons reproduced literal process-body formatting differences
inside quoted parameter operands: `${missing:-<(printf a >&2)}` remains text,
but its command body is parsed and printed as `printf a 1>&2`. Ordinary quoted
text, escaped process markers and explicitly quoted operands preserve spelling.
Nested command/arithmetic/parameter expansions still execute when selected;
malformed process bodies reject even when the fallback is not selected.

The parser expands the printed body in an isolated word buffer, retaining source
addresses without shifting enclosing array assignments or input-unit boundaries.
Literal braces in process groups and single-quoted fallback text no longer end
the surrounding parameter early. Snapshot format **309** binds the changed
compiled script inventory; older snapshots reject before resumed effects.

The regression passes **102 Node / 102 Bun tests**, covering compound commands,
redirect formatting, nested processes, arrays, multiple operands, selected and
unselected effects, raw source/output bytes, depth and cumulative command quotas,
and cancellation before a nested effect. Two four-process recoveries preserve
invalid bytes and execute before/child/after markers once. The **31,066-test full
Node suite** passed before the final six coverage additions; final focused Node
coverage passes **2,535 tests**. Expanded Bun coverage passes **2,534 tests**, with
the final cancellation case also passing in the 102-case Bun regression. Build,
lint and source/test typechecks pass. A separate 91-case recorded comparison
matches Bash after the reference child source fix.

Reference-source local **7f77f399ba54** is verified on remote main as
**6f3afbce34594836885f95750a157141878a4cdb**. Root **52176952992** passed.
Publisher **52176952850** failed while parsing a truncated registry metadata
response, before package checks/publication; its failed job was restarted.
Sole-negation publisher **52175380818** passed with **0.0.407**. The downloaded
artifact verifies SHA-512 and gitHead against
**85a6d85beb3c255c64300fbda01bab103594b795**, contains 105 payload files,
and passes **3,493 Node / 3,493 Bun tests** and selected fresh-process recoveries.
Its isolated consumer was removed.


### Quoted fallback lexical extents — 2026-12-27

The next recorded audit reproduced **22 failures / 72 tests**. Bash first matches
quoted fallback operands using lexical quote boundaries, then expands their
contents. Quotes inside literal single-quoted text can therefore select a shorter
operand than recursive expansion alone would find. Unselected malformed nested
substitutions must remain inert; selected ones fail at an expansion boundary.

The parser now matches that extent before compiling the quoted operand. It keeps
ANSI-C decoded source positions, original word spelling and the set of lexically
parsed process markers. Literal/escaped/decoded process markers remain text.
Nested command parsing starts with its own lexical context. Selected malformed
parameter/command substitutions retain a deferred diagnostic; genuine source
syntax errors still reject at parsing. Snapshot format **310** binds the changed
compiled source inventory.

The regression passes **284 Node tests** across six default/alternate/assignment
operators, selected/unselected branches, literal quotes/braces, process markers,
malformed nested expansions and multiline input. Signal tests preserve the
already-selected fatal decision despite changing the variable, reject forged
sources and prior-format snapshots, preserve raw diagnostic bytes and never run
commands inside malformed source. **734 focused Bun tests**, **2,888 focused
Node tests**, and the full **31,356 Node tests** pass. Three four-process
recoveries preserve parameter/command failures and invalid bytes through signal
entry and fatal unwind, with each admitted external marker executed once.

Quoted-process local **c0b87cc52f67** is verified on remote main as
**bd6b474607130fc14a1753685edb90638c96f9f7**. Root **52177495113** passed;
publisher **52177495215** is still running. Reference-source publisher
**52176952850** passed on retry with **0.0.408**; downloaded verification is
running against **6f3afbce34594836885f95750a157141878a4cdb**.

A separate ANSI-C audit validated the next follow-up: six cases with an unpaired
decoded double quote currently throw during construction, while Bash runs earlier
commands then raises a bad-substitution error, even for an unselected fallback.
The 16-case evidence is in the temporary audit output. This is not claimed fixed
by the lexical-extent change.


### Decoded double-quote failures — 2026-12-27

The ANSI-C regression reproduced **12 failures / 32 tests**: an unpaired decoded
double quote caused construction to fail, losing earlier observable commands.
Bash instead fails at expansion, including when the fallback is unselected.
Recorded comparisons also established the different operand spelling for prefix
assignments versus declaration arguments, compound-array diagnostics, canonical
nested command spelling and propagation through nested command substitutions.

The parser retains these errors as bad-substitution words after recovering the
original lexical boundary without re-expanding decoded text. Earlier arguments
still expand, while commands inside malformed words do not execute. Nested
substitution failures propagate to the enclosing substitution. Discarded parser
nodes are rendered to text before their script inventory is released. An old
ANSI-C test's construction-time exception expectation was replaced by recorded
runtime behavior; NUL rejection checks remain.

Snapshot format **311** binds the changed AST. The final regression passes
**122 Node tests**, covering scalar/array assignments, declarations, redirects,
functions, conditions, negation, pipelines, selected/unselected fallbacks and
nested substitutions. Signal tests retain fatal selection after changing the
variable, reject forged source and old-format snapshots, and preserve prior
external effects and invalid diagnostic bytes. Four four-process recoveries
cover scalar, substitution, array and raw-byte failures, each marker exactly once.
The full **31,478 Node tests**, **906 focused Bun tests**, build, lint and both
source/test typechecks pass. Earlier focused Node coverage passed **5,381 tests**.

Lexical-extent local **4e7d58d7295e** is verified on remote main as
**4f8305e12fd45f856eaa81fb617e99975d3cd191**. Root **52178884394** passed;
publisher **52178884407** is still running. Quoted-process publisher
**52177495215** passed with **0.0.409**; downloaded verification is running.
Downloaded **0.0.408** verifies SHA-512 and gitHead against
**6f3afbce34594836885f95750a157141878a4cdb**, contains 105 files, and passes
**3,505 Node / 3,505 Bun tests** plus selected fresh-process recovery checks.
Its isolated consumer was removed.

The next 14-case decoded-delimiter audit reproduces 12 failures for single
quotes, backticks, trailing backslashes and incomplete parameter/command
substitutions. These still reject too early and remain the next validated
follow-up, separate from this double-quote change.

### Decoded operand delimiter failures — 2026-12-27

Recorded comparisons reproduced premature construction failures for ANSI-C
single quotes, backticks, trailing backslashes and incomplete parameter/command
substitutions inside quoted fallback operands. Earlier commands must remain
observable, including when the fallback is unselected. Array and nested command
substitution diagnostics retain the delimiter selected by lexical parsing.

The parser now tracks all decoded operands, preserves the actual unmatched
delimiter, and recovers original lexical words without expanding them again.
Initial command-substitution parsing matches lexical boundaries before the body
is compiled for execution; malformed nested bodies cannot execute earlier child
commands. Snapshot format **312** binds the revised AST identities.

The new regression passes **153 Node tests**, including raw-byte diagnostics,
signal delivery after fatal selection, prior-format rejection, and every-event
restore. The full **31,631 Node tests**, **858 focused Bun tests**, build, lint
and source/test typechecks pass. Earlier focused Node coverage passed **6,125
tests**. Twenty four-process recoveries cover five delimiters in scalar, array,
command-substitution and raw-byte contexts, retaining each admitted marker once
through signal entry and fatal unwind.

Double-quote local **cdd04a163f87** is verified on remote main as
**bd31c33f50c5de83c2c472cbcf732808a89e6e0a**. Root **52180454908** passed;
publisher **52180454779** is running. Lexical-extent publisher **52178884407**
passed with **0.0.410**; downloaded Node and Bun checks each pass **4,020 tests**,
with fresh-process verification still running. Downloaded **0.0.409** verifies
SHA-512 and gitHead against **bd6b474607130fc14a1753685edb90638c96f9f7**,
contains 105 files, and passes **3,736 Node / 3,736 Bun tests** plus selected
fresh-process recovery checks. Its isolated consumer was removed.

An adjacent 276-case quoting audit matched 274 reference cases. The two remaining
cases concern ANSI-C control bytes in compound-array fallback operands; they are
recorded for separate investigation and are not claimed fixed here.

### Compound-array control bytes — 2026-12-27

The adjacent quoting audit reproduced incorrect bytes for quoted compound-array
operands containing `0x01` and `0x7f`. Bash's repeated tokenization retains escape
bytes in these operands; nested quoted arrays add another pass. Single quotes,
ordinary ANSI-C literals, backticks and unquoted substitution bodies follow
different lexical boundaries. The initial 280-test regression had 48 failures.

The parser now retains the enclosing quoted array passes in deferred modern
substitution sources. Each compound assignment scopes its own pass, and literal
or escaped control characters preserve the corresponding bytes. Backticks keep
their original source context. Snapshot format **313** binds that retained AST
context; no existing Safe Bash consumer or root workspace is connected.

The final regression passes **648 Node tests**, covering raw/ANSI-C bytes,
indexed and associative values/keys, selected/unselected fallback operators,
nested arrays/substitutions, escaped characters and invalid UTF-8. Signal tests
pause before a selected element write, change the fallback variable, and retain
the chosen bytes and each previous command once. Eight four-process recoveries
pass through assignment selection, signal entry and the following command's
admission. The full **32,279 Node tests**, **1,411 focused Bun tests**, build,
lint and both source/test typechecks pass.

Delimiter local **016bc6db4a01** is verified on remote main as
**5a0c53e2b611c889928e24734b35b2358cd006ad**. Root **52181867441** passed;
publisher **52181867300** is running. Double-quote publisher **52180454779**
passed with **0.0.411**. Its downloaded artifact verifies SHA-512 and gitHead,
contains 105 files and passes **4,142 Node / 4,142 Bun tests** plus selected
fresh-process checks. Downloaded **0.0.410** also completed its fresh-process
verification after **4,020 Node / 4,020 Bun tests**. Both consumers were removed.

Expanded array comparisons also exposed a separate diagnostic mismatch for
empty associative keys: the runtime reports the variable name instead of the
selected quoted entry. Ten original failures and a broader 90-case reference
matrix are retained in temporary audit output for the next atomic fix.

### Empty associative-key rejection — 2026-12-27

Recorded comparisons reproduced **160 failures / 224 tests**. Ordinary
associative assignments expanded values whose keys were already invalid; Bash
rejects those entries before value expansion and reports their source spelling.
Declarations expand the operand first and report the selected quoted key/value.

An explicit `key-warning` frame phase now pauses before the early diagnostic.
A completed rejection records an empty field list so recovery skips the value
and advances exactly once, including incremental appends. Diagnostics retain
canonical nested command spelling without executing it. Snapshot validation
admits skipped fields only for rejected ordinary associative keys and rejects
forged keys, pending values, phases and array kinds. Format **314** binds the
new continuation semantics.

The final regression passes **282 Node tests**, including readonly/nameref and
nounset behavior, local declarations, raw diagnostic bytes, signal interruption,
old-format rejection and bounded pipelines with capacities one and three.
The full **32,559 Node tests** passed before the final two pipeline additions;
those additions pass under Node and Bun. **2,204 surrounding Node tests** and
**1,436 focused Bun tests** pass. Build, lint and source/test typechecks pass
after correcting a TypeScript narrowing error in the snapshot validator.
Eight four-process recoveries preserve exactly-once effects through early
rejection, signal entry and subsequent command admission; skipped value commands
remain unexecuted after recovery.

Control-byte local **397681269f2b** is verified on remote main as
**8f7bc61f4f5d46face286aac7548584266fc3ab0**. Root **52183240369** passed;
publisher **52183240196** is running. Delimiter publisher **52181867300**
passed with **0.0.412**. Its downloaded artifact passes **4,295 Node / 4,295 Bun
tests** plus selected fresh-process recovery checks; its isolated consumer was removed.

A separate 15-case audit now reproduces 13 mismatches for unkeyed entries after
an explicit associative entry, including substitutions that should be skipped.
Those records are retained for the next atomic fix; this change addresses empty
explicit keys.


### Unkeyed associative entries — 2026-12-27

Recorded comparisons reproduced 88 failures among 94 initial tests: invalid
unkeyed entries in explicit associative lists executed substitutions and other
expansion effects. Ordinary assignments now reject these entries before expansion;
declarations retain their literal spelling and defer diagnostics until valid
operands finish expanding. The existing rejection frame preserves both timings.
Snapshot format **315** rejects forged expansion/write phases for skipped entries.

The final regression passes **126 tests**, including recorded Bash behavior,
parameter/arithmetic side effects, declaration aliases, readonly/nameref, raw
bytes, signals and forged snapshots. Full **32,687 Node tests**, **1,368 focused
Bun tests**, lint, both typechecks and build pass. Eight four-process recovery
scenarios retain completed effects once, preserve diagnostic ordering and never
execute the rejected substitution.

Empty-key local **2037a0313c9c** is verified on remote main as
**f7f9ba89576ac0903930773e1a51786f44a5e5f2**; root **52184574855** passed.
Publishers **52183240196** and **52184574908** remain running/pending.
Quoted compound declaration arguments are separately reproduced as literal
scalar assignment rather than runtime compound parsing; they are the next fix.


### Bracket words in compound arrays — 2026-12-27

The initial recorded regression reproduced **40 failures / 48 tests**: bracket
words such as `[missing]` incorrectly required an assignment operator. The parser
now uses the existing subscript parser once and preserves the bracket and suffix
as an ordinary word when no `=` or `+=` follows. This retains quoting, nested
substitutions, spaces, brace expansion and pathname expansion without speculative
parsing or discarded script identities. Snapshot format **316** binds the AST.

Expanded comparisons cover indexed and associative arrays, declaration aliases,
ANSI-C quotes, backticks, nested substitutions/case statements, line continuations,
invalid syntax and raw bytes. **237 regression tests**, full **32,924 Node tests**,
**1,417 focused Bun tests**, lint, source/test typechecks and build pass. Eight
four-process recoveries preserve rejection order and skip invalid associative
substitutions through signals. The full suite caught an escaped-quote regression
in the earlier lookahead approach; the final implementation removes that scan and
passes the existing assignment-transform byte round trip.

Unkeyed local **80bc587757354** is verified on remote main as
**6762a3a40cbb3cfecd17dda25d99637a83b61251**. Publisher **52185762808** passed
with **0.0.414**; its downloaded verification is running. The pending empty-key
publisher **52184574908** was superseded; its fix is included in **0.0.414**.
Root **52185762828** was cancelled by the shared queue, so no success is claimed.
Control-byte publisher **52183240196** passed with **0.0.413**. Its downloaded
artifact verifies SHA-512/gitHead and 105-file payload, passes **4,943 Node /
4,943 Bun tests** and selected fresh-process checks; its consumer was removed.

A separate 52-case audit reproduces **36 indexed-array mismatches** when an
expanded subscript changes the bracket structure or becomes empty. These need
runtime operand reselection after expansion; the lexical bracket fix does not
claim them. Quoted compound declarations also remain queued with recorded grammar,
attribute, binding and expansion-order cases.


### Separate integer append operands — 2026-12-27

The indexed operand audit exposed malformed integer-append diagnostics. A separate
76-case reference matrix reproduced **50 failures / 152 tests** across scalar,
declaration, export, readonly, indexed and associative assignments. Combining the
base and incoming value into synthetic `(base)+(value)` source changed parsing
and exposed invented text in diagnostics.

Integer frames now evaluate the base and incoming operand separately, retain the
completed addend, then sum the two signed 64-bit results. Pausing before the second
operand preserves completed base effects. Export failures retain the builtin's
diagnostic prefix. Snapshot format **317** validates the retained addend, original
operand and completed sum.

The **156-test regression**, **312 focused Node tests**, full **33,080 Node tests**,
**691 focused Bun tests**, lint, source/test typechecks and build pass. Four
four-process recoveries pause after a side-effecting base, deliver a signal that
changes the second operand, and finish without repeating the base or prior host
commands. Forged numeric/addend ownership and inconsistent completed sums reject.

Bracket local **a019b989b7757** is verified on remote main as
**228a46640ed5303259dd1e534fa20048211e8022**. Publisher **52187249698** is running;
root **52187249765** is pending. Downloaded **0.0.414** verifies SHA-512/gitHead,
contains 105 files and passes **5,351 Node / 5,351 Bun tests** plus selected
fresh-process recovery checks. Its consumer was removed.

The indexed-entry implementation and regression are retained temporarily while
this prerequisite is delivered, then will be restored as a separate change.
A bounded parser probe also confirms that 500 bytes of nested quoted-array source
can eagerly produce a 262,144-character control-byte literal. Allocation must be
charged before expansion; this resource-accounting follow-up remains open.
