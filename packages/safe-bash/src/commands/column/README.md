# column

Make a delimited report easy to scan in terminal output. `column` aligns fields so a person or agent can compare rows without manually counting separators or padding each value.

```mermaid
flowchart LR
    Input["Delimited report rows"] --> Work["column"]
    Work --> Output["Aligned fields for quick comparison"]
```

## Use it in Safe Bash

After registering the command plugin, pass ordinary shell syntax to `shell.exec()`:

```sh
column -t -s , /work/report.csv
```

Formatting uses command options and supplied input. It does not discover a host terminal or locale database.

## Setup and supported options

This directory exposes Safe Bash's adapter for the command. The [column guide](../../../../safe-bash-command-column/README.md) contains public imports, plugin registration, examples, and supported flags. Command behavior lives in that package.
