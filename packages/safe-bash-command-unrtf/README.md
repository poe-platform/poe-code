# unrtf

Extract readable text or HTML from RTF documents. Process byte streams while leaving links, field instructions, pictures, and embedded objects inactive.

```mermaid
flowchart LR
    Input["RTF document"] --> Command["unrtf"]
    Command --> Output["Text or HTML"]
```

| Task               | Command                     |
| ------------------ | --------------------------- |
| Extract plain text | `unrtf --text document.rtf` |
| Produce HTML       | `unrtf --html document.rtf` |
| Convert stdin      | `unrtf -t text -`           |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { unrtfCommands } from "@poe-platform/safe-bash/commands/unrtf";

shell.use(unrtfCommands());
const result = await shell.exec("unrtf --text document.rtf");
console.log(result.stdout);
```

## Behavior and limits

Strict extraction is the default. GNU output personality support is scoped and does not promise full parser parity. Quotas are unlimited unless set. Conversion can emit a prefix before failure; redirection is not atomic and must not target the input file.

An explicit `gnu-0.21.10` profile provides scoped GNU text, HTML and LaTeX personality templates and character aliases under GPL-3.0-or-later; see the package [NOTICE](NOTICE). Strict extraction still applies. Unsupported codecs fail explicitly; nested or merged tables, picture export and arbitrary GNU configuration are not implemented.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
