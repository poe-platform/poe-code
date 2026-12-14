# html-to-markdown

Give an agent readable page content instead of raw HTML markup. `html-to-markdown` turns supported HTML into Markdown that can be inspected, saved as a document, or passed to the next text-processing step.

```mermaid
flowchart LR
    Input["HTML page content"] --> Work["html-to-markdown"]
    Work --> Output["Readable Markdown for a document or prompt"]
```

## Use it in Safe Bash

After registering the command plugin, pass ordinary shell syntax to `shell.exec()`:

```sh
html-to-markdown /work/page.html
```

Input comes from the command streams or virtual filesystem. Conversion does not grant network or browser access.

## Setup and supported options

This directory exposes Safe Bash's adapter for the command. The [html-to-markdown guide](../../../../safe-bash-command-html-to-markdown/README.md) contains public imports, plugin registration, examples, and supported flags. Command behavior lives in that package.
