# dd

Extract the part of a binary file you need to inspect, or place bytes at a known offset when constructing an artifact. `dd` gives scripts explicit block sizes and ranges, avoiding a bespoke program for routine header removal, payload slicing, or padded output.

Inputs and outputs can be virtual files or pipeline streams.

```mermaid
flowchart LR
    Input["A binary file with a known byte layout"] --> Action["Choose blocks, offsets, and conversions"]
    Action --> Result["A selected payload or constructed artifact"]
```

| Task                      | Use                                            |
| ------------------------- | ---------------------------------------------- |
| Extract five bytes        | `dd if=/input bs=1 skip=6 count=5 status=none` |
| Copy a file               | `dd if=/input of=/output status=none`          |
| Keep the destination tail | `dd if=/input of=/output conv=notrunc`         |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { ddCommands } from "@poe-platform/safe-bash/commands/dd";

shell.use(ddCommands());
const result = await shell.exec("dd bs=1 skip=6 count=5 status=none", {
  stdin: "hello world"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

`if=` and `of=` select virtual files; otherwise data uses stdin/stdout. `bs`, `ibs`, `obs`, `count`, `skip`, and `seek` control block operations. Conversion flags include case conversion, byte swapping, padding, and truncation policy.

Limits cover block and buffer sizes, transferred bytes, reads, and arguments. They default to `Infinity`; `maxTransferBytes` also accepts zero. `status=none` suppresses transfer diagnostics. Named-file I/O flags include `directory`, `nolinks`, `noatime`, `direct`, `cio`, `nocache`, and `nonblock` when the selected filesystem supports them. Guards run before truncation. Native direct I/O requires aligned offsets and sizes; cache eviction is advisory. Unsupported provider or operating-system guarantees fail explicitly. Input `dsync` and `sync` are accepted without synchronizing reads.

When the caller supplies Safe Bash's `processSignals` channel, `SIGINFO` and `SIGUSR1` print current statistics and copying continues. `SIGINT` stops copying, closes the command's handles, prints final statistics, and returns status 130. These reports respect `status=none` and `status=noxfer`; invocation cancellation remains separate and preserves its original reason. No host signal handlers are installed.

Interrupted descriptor reads, writes, and synchronization retry on `EINTR`, checking cancellation and execution budgets between attempts. Read retries count toward `maxReadOperations`. `conv=noerror` recovery requires a seekable input or a resumable FIFO; a failed opaque generator cannot resume.

File operands preserve arbitrary non-NUL filename bytes on byte-capable filesystem providers. Providers that only support UTF-8 can reject other names; `dd` never substitutes replacement-character filenames. File contents remain arbitrary bytes. Case conversion and diagnostics use the fixed C locale; locale environment variables do not change that profile. Transfer sizes and rates use integer ratios with nearest-even rounding.

The exported `evalSyncDd` fast path returns `undefined` for operations that require the full command, including nonzero stdout seeking and `conv=fsync` or `conv=fdatasync`. It declines these operations before reading or writing files.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
