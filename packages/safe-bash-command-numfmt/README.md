# safe-bash-command-numfmt

Convert numbers between raw integers and human-readable IEC/SI scales.
Resource limits are disabled by default; configure explicit limits for bounded inputs.

Reformat numbers from arguments or tabular streams using `--from`, `--to`, `--padding`, `--format`, `--round`, `--field`, and `--header`.
Scale by exact 64-bit unit sizes with `--from-unit` and `--to-unit`, including SI and IEC suffixes such as `2K` and `2Ki`.

## Features

- `--from=UNIT` / `--to=UNIT` — Convert between `none`, `auto`, `si`, `iec`, and `iec-i` (`KiB`, `MiB`, `GiB`)
- `--field=FIELDS` & `--delimiter=CHAR` — Transform selected columns and open-ended ranges, with exact 64-bit field numbers
- `--round=up|down|from-zero|towards-zero|nearest` — Extended-precision rounding, including integers beyond JavaScript's safe integer range

## Quick Start

```ts
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";
import { Shell, agentCommands } from "@poe-platform/safe-bash";

const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
const res = await shell.exec("numfmt --to=iec-i 1048576"); // "1.0Mi\n"
```

Resource limits are disabled by default (`Infinity`). Set `limits` on `createNumfmtCommand`, `createNumfmtCommands`, or `numfmtCommands` to bound `maxRecordBytes`, `maxWork`, `maxArguments`, `maxArgumentBytes` (total argument bytes), `maxFieldRanges`, `maxEmptyChunks` (total empty input chunks), `maxSingleChunkBytes`, `maxInputBytes`, or `maxOutputBytes` (each output stream). Finite limits must be positive safe integers. The legacy top-level `maxRecordBytes` option is also supported; `limits.maxRecordBytes` takes precedence.

```ts
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";
import { numfmtCommands } from "@poe-platform/safe-bash/commands/numfmt";

const boundedShell = new Shell({ fs: createMemoryFuseFileSystem() }).use(numfmtCommands({ limits: { maxRecordBytes: 1024 * 1024, maxWork: 16 * 1024 * 1024 } }));
```
