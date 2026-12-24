# Durable Safe Bash core

Pause a shell script before a command, save its progress, and continue in a fresh
interpreter without repeating commands completed in that checkpoint.

This experimental package uses explicit AST frames. It is independent of the
existing Safe Bash interpreter and is not selected by existing Safe Bash users.

| Available now | Behavior |
| --- | --- |
| `step()` | Stop before a command, before dispatch, after completion, or at the end |
| `run()`, `pause()`, `resume()` | Run continuously and acknowledge pauses at safe boundaries |
| `snapshot()`, `DurableExecution.restore()` | Save JSON and restore with the same source and new host capabilities |
| Shell syntax | Simple commands, nested groups, `for`/`while`/`until` loops, `if`/`elif`/`else`, scalar assignments, quotes, escapes, variables, `$?`, `;`, `&&`, `\|\|`, `!` |
| Control transfers | `break [n]`, `continue [n]`, and `exit [status]`, with saved unwind progress |
| Functions | Brace-body definitions, recursive calls, `local`, `return`, `shift`, `$1`…`${10}`, `$#`, `$@`, and `$*` |
| Limits | Cumulative command/iteration counts, captured output bytes, syntax depth, and active call depth survive restoration |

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
await execution.step(); // after-command: first has completed
const checkpoint = execution.snapshot();

// Persist checkpoint using your storage. Restore with the same filesystem state.
const restored = DurableExecution.restore(source, checkpoint, { commands, fs });
const result = await restored.run(); // Only second runs.
console.log(result.exitCode, result.stdout, result.stderr);
```

For live control, retain the promise returned by `run()`:

```ts
const completed = execution.run();
await execution.pause();
const checkpoint = execution.snapshot();
execution.resume();
await completed;
```

`run({ onBoundary })` accepts a synchronous callback. Return `"pause"` to stop
at that boundary. Events carry a monotonically increasing `sequence`; command
events also carry their source `offset`. `before-dispatch` includes expanded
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

`break`, `continue`, and `exit` run inside the interpreter and cannot be replaced
by registry commands. They emit the ordinary command boundaries, followed by
`before-unwind` before removing or resetting each enclosing frame. This event
includes the transfer's `action`, originating command `offset`, and affected
`frame` kind. A checkpoint retains both the destination and pending unwind phase.
Nested loop levels, completed effects, and exit status survive restoration.
`exit` without an argument uses the preceding status; signed decimal statuses
wrap modulo 256. Numeric arguments must fit a signed 64-bit integer.

Define functions with `name() { …; }` or `function name { …; }`. Calls emit
`function-enter` before installing arguments or prefix assignments, and
`function-leave` before restoring the caller's variables and arguments. Both
events include the function `name` and call-site `offset`. Saved calls retain
their selected body even when a later definition replaces the function.

`local name` and `local name=value` create dynamically scoped variables that
called functions can read and change. Returning restores the caller's values
and export flags. `return [status]` unwinds to the nearest function; `break` and
`continue` stay within the current function's loops. Quoted `"$@"` preserves each
argument, including empty strings; it expands to no arguments for an empty call.
`maxCallDepth` bounds active calls, including recursion. The initial script has
no positional arguments. Local-variable attributes and listing are unsupported.
`shift [n]` removes arguments from the current call (one by default); returning
restores the caller's argument vector. A count outside the available range fails
without changing arguments. Completed shifts remain completed after restoration.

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
a host shell. Captured stdout/stderr remain bytes; command input is currently
empty. The filesystem and registry are borrowed and are never serialized or
destroyed. Published Contracts 0.0.32 uses SafeFS 1.0.148; use that matching
filesystem runtime when composing this initial package.

A pause requested during a command waits for that command to settle. Snapshotting
while a command runs is rejected. Command handlers must finish their asynchronous
work before returning and must not await their own execution's `pause()` request.
After a command settles, its captured output sinks close. Exceptions fail the
execution and prevent implicit retries. A normal nonzero exit status remains shell
control flow and participates in `&&` and `||`.

Save the filesystem state consistently with the interpreter checkpoint. Restoring
an old checkpoint after an unrecorded external effect can repeat that effect;
deduplication or reconciliation belongs to the host. Restoring the same checkpoint
twice creates two independent branches. Exact source matching and format validation
detect incompatible data, but do not authenticate storage or authorize commands.

This experimental core rejects substitutions, redirections, pipelines,
background jobs, arrays, arithmetic, pathname expansion, custom IFS splitting,
and extended parameter expansions. Syntax known to be unsupported is rejected
before execution; unsupported expansion values reject when encountered. Commands
resolve to shell functions, the control transfers, `local`, `shift`, or registry commands.
Other shell builtins are not included yet. There is no
claim of full Bash compatibility. Limits are optional; supply them for bounded
command count and output capture. Restoring preserves previous ceilings and can
only tighten them.

The current checkpoint format is version 5. It records script identifiers,
loop progress, function definitions/call scopes, and control transfers, and rejects earlier
experimental checkpoint versions.
