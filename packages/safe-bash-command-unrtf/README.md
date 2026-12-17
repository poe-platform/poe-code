# unrtf

Make the text in an RTF document available to a search or reporting pipeline. `unrtf` extracts plain text or HTML, letting an agent work with the wording without first opening the file in a document editor.

Links, field instructions, pictures, and embedded objects stay inactive during extraction; the supported text becomes input for the next step.

```mermaid
flowchart LR
    Need["RTF document needing text review"] --> Action["unrtf: extract supported text or HTML"]
    Action --> Result["Content ready for search or a report"]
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

Strict extraction is the default. HTML preserves paragraph alignment, superscript/subscript, bold, italic, underline and strike-through text. Group boundaries restore formatting; `\plain` resets character formatting and `\pard` resets paragraph alignment. GNU output personality support is scoped and does not promise full parser parity. Quotas are unlimited unless set. Conversion can emit a prefix before failure; redirection is not atomic and must not target the input file.

An explicit `gnu-0.21.10` profile provides scoped GNU text, HTML and LaTeX personality templates and character aliases under GPL-3.0-or-later; see the package [NOTICE](NOTICE). Flat tables retain row and cell boundaries in all three personalities. HTML also preserves scoped font names, sizes and colors; LaTeX uses its standard size templates. Alignment and superscript/subscript use the selected personality templates. Strict extraction still applies. Symbol, DOS CP437/850, Macintosh font charsets, and Johab text decode with bundled tables, including fragmented multibyte input. Unknown codecs, malformed byte sequences, and nested or merged tables fail explicitly; picture export and arbitrary GNU configuration are not implemented.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
