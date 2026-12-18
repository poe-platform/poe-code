# Format and inspect text streams

Build a line-processing command without rewriting the handling of stdin, file operands, or a line split across chunks. This engine supplies incremental stream sessions for Safe Bash's text formatting and inspection tools.

Buffered output, cancellation, and byte budgets are part of the same lifecycle. Use it when the command's real job is transforming or inspecting text and the surrounding stream mechanics should be shared.

```mermaid
flowchart LR
    A["stdin or virtual files"]
    B["Record processing and budget checks"]
    C["Formatted or inspected text"]
    A --> B --> C
```

- Reads files through the injected filesystem.
- Tracks input, output, record, chunk, and work limits.
- Preserves whether the last record ended with a newline.
- Shares numeric-option parsing and binary-string inspection helpers.

## Use it

Register the desired command and use ordinary shell syntax:

```sh
nl report.txt
fold -w 80 report.txt
strings program.bin
```

## Behavior and limits

Internal consumers use the `stream-format/shared` and `stream-inspection` subpaths; the engine root has no direct application API. Limits are set by each command. Byte streaming does not remove the need to bound individual records and retained working data.

Help and version output obey the same argument and output byte limits without reading stdin or files. Limits default to `Infinity`.

See [nl](../safe-bash-command-nl/README.md), [fold](../safe-bash-command-fold/README.md), and [strings](../safe-bash-command-strings/README.md).
