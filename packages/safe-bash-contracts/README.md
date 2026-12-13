# Safe Bash contracts

Canonical byte values, commands, streams and plugin contracts shared by Safe Bash and private command workspaces. Consumers use the public Safe Bash contract exports; this private implementation is bundled into that artifact.

`getEnvironmentValue(context.env, name)` reads an exported `ShellValue` without losing raw bytes. Hosts can publish one with `setEnvironmentValue(env, name, value)`. The environment still exposes strings to ordinary readers; assigning a string or spreading the environment creates text bindings without the original bytes.

A command definition may set `fallback: true` to supply a suite default. Dedicated definitions take precedence in either registration order; duplicates of the same kind still require `replace: true`.

`CommandContext.fs` supplies the inode-based `FuseFileSystem`. Command filesystem requirements name its methods in `operations` (and optional `anyOf` groups). `evaluateCommandSupport(command, fs)` reports missing methods as unsupported and present methods as unknown: support and permissions can vary by retained inode, mount, attribute and handle. Modes that need no filesystem operations are supported. Admission rejects missing methods with `ENOTSUP`; actual operations preserve backend errors such as `EROFS` and `ENOTSUP`.

Command handlers can read optional `context.argv0` for the zeroth argument identity. `context.command` still selects the command to execute. Pass `argv0` in `context.invoke` options to override this identity, including an empty string; `env -a` / `--argv0` uses this contract. For `sh -c`, it supplies `$0` unless an explicit command-name operand follows the script.

`createBytePipe({ maxObservationWaiters })` bounds pending endpoint observations across both ends of a pipe. It defaults to `Infinity`; use a non-negative safe integer for a finite ceiling. Zero permits immediate probes but disables pending observation waits. Settled or cancelled observations release capacity.

Shared file-output and descriptor helpers preserve shell output budgets and invocation cleanup when command packages write virtual files. Managed cancellation controls share the same waiter registry with the shell. `subscribeAbort(signal, callback)` shares a listener across pending operations and returns an unsubscribe function; it rejects already-aborted signals and releases the listener after the final unsubscribe or abort.

`InputByteBudget` counts cumulative reads, retains failures caught by file probes, and yields while consuming streams. Its `run` method applies the budget to a command context while preserving host input budgets and cancellation.

`CommandContext.memoryBudget` optionally supplies shared live working-memory
admission. Call `reserve(bytes)` before allocating; it throws when admission
fails and otherwise returns a release callback. Retire reservations on success,
failure and cancellation. Forward the same budget through nested invocations.
This cooperative contract accounts participating allocations, not process RSS.
