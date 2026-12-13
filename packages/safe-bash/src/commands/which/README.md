# which

Import `createWhichCommand`, `createWhichCommands` or `whichCommands` from
`@poe-platform/safe-bash/commands/which`. The implementation lives in the
`safe-bash-command-which` package. The `which-commands` plugin rejects an existing
`which` command unless constructed with `replace: true`.

Lookup uses invocation PATH/cwd and literal virtual paths. Shell-hosted invocations
also discover registered executables under `/bin` and `/usr/bin`, using the shell's
default search path when PATH was never set. Filesystem candidates must pass
followed `stat` as a regular file, then the same VFS's `access(X_OK)`.
Readonly wrappers are not excluded; mode bits are not an alternative authority.
Without PATH or a shell-provided default, even slash operands silently miss. Leading bundled/repeated `-a`
and `-s`, `--`, and stop-at-first-operand parsing are supported.

Each invocation applies the configured logical admission limits. Argument count,
argument bytes, PATH bytes/components, path bytes, logical probes, and stdout bytes
are unlimited by default (`Infinity`). Set individual positive safe integer limits
to opt in, or explicit `Infinity` to disable them. Terminal stderr has a separate allowance
of `maxPathBytes + 256`. Unknown limit keys and invalid values throw RangeError
at factory construction. Limits do not bound RSS or backend-internal RPCs.

The command never consumes stdin, invokes another command, reads file contents,
creates output ownership scopes, closes borrowed sinks or accesses host files,
processes or environment. Provider calls and byte writes are awaited with the
invocation signal. Cancellation retains direct-handler reason identity but cannot
preempt opaque provider work. A successful lookup does not guarantee that a later
command execution will succeed.
