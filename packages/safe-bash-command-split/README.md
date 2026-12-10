# split

Split virtual files or streamed input into smaller files with Safe Bash. Choose
line counts (`-l`), byte counts (`-b`), bounded line windows (`-C`), or chunk
selection/distribution (`-n`). Alphabetic, decimal and hexadecimal suffixes,
explicit suffix widths, custom record separators and empty-file elision (`-e`)
are supported. Use `--filter=COMMAND` to send each piece to a virtual shell
command instead of creating a file; `$FILE` contains its generated name, for
example `split -l 5 --filter='gzip > "$FILE.gz"'`. A failed filter stops splitting.
Byte and line counts may exceed JavaScript’s safe-integer range;
large counts do not allocate buffers beyond the input actually read. Long options accept unique GNU-style abbreviations, such as
`--by=2` and `--verb`; ambiguous prefixes such as `--ver` are rejected.
Separators must be one byte (or `\0` for NUL). As in GNU split on signed-char
targets, bytes `0x80`–`0xff` are accepted and use newline boundaries.
If an output names the input or aliases an earlier piece, `split` stops before overwriting it. Completed pieces stay in place.

```ts
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-platform/safe-fs/core";
import { Shell } from "@poe-platform/safe-bash";
import { splitCommands } from "@poe-platform/safe-bash/commands/split";

const fs = createMemoryFuseFileSystem();
const shell = new Shell({ fs }).use(splitCommands({
  limits: { maxFiles: 10, maxInputBytes: 65536, maxOutputBytes: 65536 },
}));
try {
  await shell.exec("split -l 1 - /part", { stdin: "one\ntwo\n" });
  console.log(new TextDecoder().decode(await readFuseFile(fs, "/partaa"))); // "one\n"
} finally {
  await shell.dispose();
}
```

Limits default to `Infinity`; filesystem streams use 64 KiB reads unless you
configure a finite `maxChunkBytes`. Additional limits bound buffering, argument
bytes, suffix length and processing steps. Invocation limits can tighten the
registered limits. Use `split --help` for options.

The public module exports `createSplitCommand`, `createSplitCommands`,
`splitCommands`, `SplitCommandsOptions` and `SplitLimits`. Registration rejects
collisions unless you pass `replace: true`. This internal workspace is bundled
into Safe Bash; consumers use the public imports above.
