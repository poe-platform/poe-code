# Fold byte streams in your virtual shell

Wrap text without host programs or losing original bytes. Register `fold` explicitly
from `@poe-platform/safe-bash/commands/fold`. `safe-bash-command-fold` is a private
implementation bundled, with declarations and license notices, into safe-bash;
consumers never install or publish it separately.

```ts
import { Shell, createMemoryFuseFileSystem, writeFuseFile } from '@poe-platform/safe-bash';
import { foldCommands } from '@poe-platform/safe-bash/commands/fold';

const fs = createMemoryFuseFileSystem();
await writeFuseFile(fs, '/input', new TextEncoder().encode('\u754c\u754c\u754c\n'));
const shell = new Shell({ fs: fs }).use(foldCommands());
try {
  console.log((await shell.exec('fold -b -w5 /input')).stdout); // \u754c\n\u754c\n\u754c\n
} finally {
  await shell.dispose();
}
```

Use `foldCommands({ locale?, limits?, replace? })` for registration or
`createFoldCommand({ locale?, limits? })` for a command definition. With
`agentCommands()`, use `replace: true` to replace its existing fold command.
The default aggregate fold accepts unique long option abbreviations such as
`--byt`, `--char`, `--space`, `--wi=2`, and `--wi 2`, plus grouped flags such as
`-sc`. It counts decoded scalars in
UTF-8 locales and bytes in C, retaining TAB/CR/BS controls; the last `-b` or `-c`
wins. UTF-8 locale column wrapping uses the same pinned Unicode width table.
Register this plugin for an explicit locale profile and additional controls below.

| Command flag | Behavior |
| --- | --- |
| `-b`, `--bytes` | Count encoded bytes; UTF-8 scalars remain indivisible. |
| `-c`, `--characters` | Count decoded characters, without grapheme grouping. Last `-b`/`-c` wins. |
| `-s`, `--spaces` | Break after the last eligible blank, retaining that separator. NBSP U+00A0 and U+2007 are excluded. |
| `-w N`, `--width=N` | Positive decimal width; default 80 columns. Attached `-w5` and legacy `-12` work. |
| `--` | End options; remaining operands are literal VFS paths. |

When `POSIXLY_CORRECT` is set (including an empty value), both the aggregate
and plugin stop parsing options at the first file or `-`; later arguments are
literal filenames. Otherwise, options may follow filenames.

Grouped flags (`-bc`), unique long abbreviations (`--wid=5`), leading whitespace,
`+5` and `05` widths are accepted. Zero, negative, fractional, suffixed and
out-of-range widths are rejected. CLI widths accept the released 64-bit range
through `18446744073709551606`, including values above JavaScript’s safe-integer
limit. Larger widths use the checked arithmetic ceiling internally; buffers and
quotas depend on actual input, not the requested width. SDK widths remain positive
safe-integer numbers. `--help` and `--version`, including unique abbreviations such as `--hel` and
`--ver`, display information without reading input. They accept preceding valid
options and other operands; an earlier invalid option still fails. `--` ends
option parsing. When `POSIXLY_CORRECT` is set, the first operand also ends option
parsing, so subsequent names such as `--help` are literal files.

Examples: `fold -w40 /notes`, `fold -s -w20 /notes`,
`printf abcdef | fold -c -w3` (outputs `abc\ndef`). No operands or `-` reads stdin.
LF and absent final LF are preserved; 256 KiB buffer flushes add no line breaks
and discard earlier word-break candidates.
In column/character modes, TAB advances to the next 8-column stop, CR resets the
column and BS subtracts the previous counted glyph width. Byte mode counts their
encoded lengths. Previous glyph width survives LF/file boundaries; checked
arithmetic rejects underflow. Too-wide scalars are consumed without looping.

The equivalent SDK is `await fold(context, { width?, mode?, spaces?, files?,
locale?, limits? })`, where mode is `'columns' | 'characters' | 'bytes'`.
It returns `{ exitCode, filesRead, filesFailed, accounting }`. Stdout is bytes;
file errors emit deterministic stderr, continue with later files and return status 1.
Lossy UTF-8 argv and NUL paths are refused. Option, profile and initial admission
errors emit diagnostics with status 1; streaming resource/arithmetic failures reject
with `FoldError`. Cancellation preserves the caller's reason.
Partial output is possible. Redirecting onto an input, including a symlink alias,
truncates it before reading; streaming output is not an atomic replacement.

All quotas are unlimited by default. Override independent input, decoded-byte,
output, retained-storage, work, argument-byte and `chunkBytes` quotas via `limits`; explicit
values must be nonnegative safe integers or `Infinity`. Limits accumulate across files;
argument admission also consumes work. Retention accounts encoded storage, owned fallback
file input and output reservations, not total JS heap. At least 262148 bytes are
required for the 262144-byte line buffer and decoder; operands/output need additional
headroom. File inputs use bounded reads through retained FUSE handles.

Runtime: TypeScript ESM, byte streams, VFS-only I/O, explicit AbortSignal,
awaited writes and idempotent invocation cleanup. No external runtime dependencies,
host executables, ambient files/locale, implicit network, native/WASM fallback or
dynamic downloads. Explicit profiles are `C` (each byte decoded independently)
and default `UTF-8/Unicode-17.0.0` (pinned gnulib width/blank tables). Unknown profiles
are rejected. Malformed UTF-8 is retained byte-for-byte and initially counts one;
blank remainder rescans use the release's zero-character error mapping. No
normalization, BOM removal or grapheme segmentation occurs. Invalid `FF` bytes
and their suffix are preserved; native signed-char EOF collisions are not
reproduced. This table profile
does not qualify arbitrary libc locales or actual browser/workerd engines.

For lower-level streaming use `parseFoldArguments(args, limits, posixlyCorrect?)` and
`createFoldEngine(options, locale, limits, signal?)`. Feed at most 4096 bytes per
`push`, await writes of its owned output chunks, then write `endFile()` chunks and
call `dispose()` in `finally`. `accounting()` returns immutable budget snapshots.
The parser returns an `information` string for help/version requests; print it
and exit before creating an engine. Direct engine callers own source/sink cleanup
and returned-output budgets.

Compatibility target: released GNU coreutils 9.10 (2026-02-04), archive SHA256
`16535a9adf0b10037364e2d612aad3d9f4eca3a344949ced74d12faf4bd51d25`.
Release `-s` excludes nonbreaking blanks; development snapshot
`b25722854370b8206d7f53f8934c36710cdd9974` uses a different separator predicate.
Source-derived semantics are distinct from native observations; see the
[acceptance plan](../../docs/plans/safe-bash-fold-acceptance.md).
Original implementation: MIT. Unicode 17 tables: LGPL-2.1-or-later,
Copyright 2000–2025 Free Software Foundation, Inc.; see LICENSE, COPYING.LESSER,
COPYING and bundled modified table source.

The workspace entrypoint exports `foldCommands()` for plugin registration,
`createFoldCommands()` for the command collection, and
`createFoldCommand()` for a single command. Each accepts an optional
`FoldCommandsOptions` object; existing factory names remain available.
