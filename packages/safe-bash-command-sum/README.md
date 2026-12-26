# sum

Print legacy checksums and block counts for standard input or virtual files.
The default BSD checksum uses 1024-byte blocks; `-s` / `--sysv` selects the
System V checksum and 512-byte blocks. `-r` selects BSD explicitly.

```sh
printf abc | sum       # 16556     1
sum archive.bin        # checksum, block count, filename
sum -s archive.bin     # System V checksum
```

```ts
import { sumCommands } from "@poe-platform/safe-bash/commands/sum";

shell.use(sumCommands({ limits: { maxInputBytes: 1024 * 1024 } }));
const result = await shell.exec("sum archive.bin");
```

```mermaid
flowchart LR
    Input["stdin or virtual files"] --> Budget["Shared input byte allowance"]
    Budget --> Checksum["Streaming BSD or System V checksum"]
    Checksum --> Output["Checksum and rounded-up block count"]
```

Omitting files reads stdin. A `-` operand reads stdin once; later `-` operands
checksum the exhausted stream. Unreadable files produce status 1 and processing
continues with later operands. Input-limit failures stop the invocation.

`maxInputBytes` bounds cumulative input across all operands and defaults to
`Infinity`; zero permits only empty input. The command also reports cumulative
bytes to the host input budget, yields during processing, and honors cancellation.
It uses the shared checksum engine and never buffers entire inputs.

The standalone package exports `createSumCommand`, `createSumCommands`,
`sumCommands`, `SumCommandsOptions`, and `SumLimits`.
