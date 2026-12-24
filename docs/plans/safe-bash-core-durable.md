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

Requested independent read-only brainstorms have been started:

- Gemini Neon: task suffix `6a7603ab-003f-408e-935e-de768934bd6c`, provider `pi`,
  model `hey-proxy/poe/Gemini-4-Neon`.
- Fable 5.2: task suffix `2e09799f-103c-48c8-80bf-ac5d7ad216c3`, provider
  `claudeAgent`, model `claude-fable-5-2`.
- Astra 6.3: task suffix `310151e0-f75b-48b5-b289-bd86b98daa92`, provider `codex`,
  model `gpt-6.3-astra`.

All task IDs begin
`node:delegated-task:command%3Amcp%3A3b348d02-c7aa-46aa-9795-6e1c99cfc609%3Adelegate-task%3A`.
Completion wakes the parent thread. Collect findings before implementing.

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
fresh-instance restore, exact effect counts and binary output. Generated evidence
is under `out/durable-package` and must be removed after use.

The package owns a GitHub Packages CI workflow and is absent from root workspaces
and all existing consumers. No CLI visual behavior changes. Runtime is portable
TypeScript using the existing published Contracts registry and filesystem types.

Initial delivery: `44fc2e392e0f36a9ba81745a1e790e4e941ff229` was verified as remote
main. Owning CI and GitHub Packages publication succeeded in run `51514995749`.
Root Package CI run `51514995662` was still building at the last check.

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

The fifth slice adds while/until condition and body frames, dedicated events,
last-body status preservation and shared cumulative iteration limits. The suite
has 42 cases. Finish its validation/delivery and verify its published artifact.
The initial root Package CI has passed all checks and was saving caches at the
last observation; confirm its final conclusion.

Next priorities: core shell control flow
(break/continue/return/exit), functions, command substitutions, filesystem
checkpoint/redirection ownership, traps, and explicit pipeline semantics.
Keep tests destroying and restoring the execution after every boundary. Root CI
for the initial commit remains subject to monitoring even after owning CI passes.

Keep the 96-hour goal active. Current implementation is an initial slice, not a
complete alternative shell. Do not treat the initial passing suite as completion.
