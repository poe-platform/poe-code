# pr

Format text into paginated columns with optional headers for printable reports.

```mermaid
flowchart LR
    Input["Virtual input"] --> Work["pr"]
    Work --> Output["Output or virtual-file changes"]
```

## Use it in Safe Bash

After registering the command plugin, pass ordinary shell syntax to `shell.exec()`:

```sh
pr -t /work/notes.txt
```

Pagination is text formatting; it does not create a PDF or send output to a printer.

## Setup and supported options

This directory exposes Safe Bash's adapter for the command. The [pr guide](../../../../safe-bash-command-pr/README.md) contains public imports, plugin registration, examples, and supported flags. Command behavior lives in that package.
