# Byte encoding and inspection

Carry binary bytes through a text-only field, recover encoded content, or inspect bytes that do not display as text. These commands make encoding and byte inspection available directly in a shell pipeline.

```mermaid
flowchart LR
    Input["Binary or encoded content"] --> Work["Encode, decode, or inspect bytes"]
    Work --> Output["Text-safe content or recovered binary bytes"]
```

## Use the commands

Register `byteCommands()` from `@poe-platform/safe-bash`, or select individual command plugins using their guides below. Then pass this syntax to `shell.exec()`:

```sh
printf hello | base64
```

The shared input budget counts consumed input, including skipped or ignored bytes. Byte inspection and encoding do not imply text decoding.

This directory composes command definitions for the byte family. The owning packages document public imports and command options:

- [base64](../../../../../safe-bash-command-base64/README.md)
- [base32](../../../../../safe-bash-command-base32/README.md)
- [basenc](../../../../../safe-bash-command-basenc/README.md)
- [xxd](../../../../../safe-bash-command-xxd/README.md)
- [od](../../../../../safe-bash-command-od/README.md)
