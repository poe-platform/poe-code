# pr

Arrange a long text listing into pages or columns that are easier to review and share. `pr` adds text pagination and optional headers directly in the shell, without needing a document editor for a plain-text report.

```mermaid
flowchart LR
    Input["A long text listing"] --> Work["pr"]
    Work --> Output["Paginated text with columns or headers"]
```

## Use it in Safe Bash

After registering the command plugin, pass ordinary shell syntax to `shell.exec()`:

```sh
pr -t /work/notes.txt
```

Pagination is text formatting; it does not create a PDF or send output to a printer.

## Setup and supported options

This directory exposes Safe Bash's adapter for the command. The [pr guide](../../../../safe-bash-command-pr/README.md) contains public imports, plugin registration, examples, and supported flags. Command behavior lives in that package.
