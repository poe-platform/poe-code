# html-to-markdown

Convert HTML into Markdown for readable documents and agent context.

```mermaid
flowchart LR
    Input["Virtual input"] --> Work["html-to-markdown"]
    Work --> Output["Output or virtual-file changes"]
```

## Use it in Safe Bash

After registering the command plugin, pass ordinary shell syntax to `shell.exec()`:

```sh
html-to-markdown /work/page.html
```

Input comes from the command streams or virtual filesystem. Conversion does not grant network or browser access.

## Setup and supported options

This directory exposes Safe Bash's adapter for the command. The [html-to-markdown guide](../../../../safe-bash-command-html-to-markdown/README.md) contains public imports, plugin registration, examples, and supported flags. Command behavior lives in that package.
