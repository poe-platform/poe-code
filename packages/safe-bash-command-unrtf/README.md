# unrtf

Make the text in an RTF document available to a search or reporting pipeline. `unrtf` extracts plain text or HTML, letting an agent work with the wording without first opening the file in a document editor.

Links, field instructions, and embedded objects stay inactive during extraction. Embedded pictures export into the shell’s virtual filesystem; document metadata remains available alongside the text.

```mermaid
flowchart LR
    Need["RTF document needing text review"] --> Action["unrtf: extract supported text or HTML"]
    Action --> Result["Content ready for search or a report"]
```

| Task               | Command                     |
| ------------------ | --------------------------- |
| Extract plain text | `unrtf --text document.rtf` |
| Produce HTML       | `unrtf --html document.rtf` |
| Produce RTF or VT | `unrtf --rtf document.rtf`, `unrtf --vt document.rtf` |
| Emit an HTML fragment | `unrtf --html --inline --quiet document.rtf` |
| Load VFS templates | `unrtf -P /styles -t custom document.rtf` |
| Convert stdin      | `unrtf -t text -`           |
| Skip picture files | `unrtf --nopict document.rtf` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { unrtfCommands } from "@poe-platform/safe-bash/commands/unrtf";

shell.use(unrtfCommands());
const result = await shell.exec("unrtf --text document.rtf");
console.log(result.stdout);
```

## Behavior and limits

Strict extraction is the default. HTML preserves paragraph alignment, superscript/subscript, bold, italic, underline and strike-through text. Group boundaries restore formatting; `\plain` resets character formatting and `\pard` resets paragraph alignment. GNU output personality support is scoped and does not promise full parser parity. Quotas are unlimited unless set. Both `renderRtf` and `renderRtfSync` enforce UTF-8 output byte limits; synchronous rendering also bounds its accumulated result with `retainedBytes` and releases its reservations on return or failure. Pictures use generated names such as `pict001.png` in the shell’s current directory; existing files are never overwritten. PNG, JPEG, EMF, WMF, DIB, bitmap and Macintosh/OS2 picture payloads are copied without executing or decoding them. `--nopict` (or `-n`, SDK `nopict: true`) disables export. Picture count, decoded image bytes, retained memory and total output bytes obey the configured quotas. Low-level renderers export only through an explicit `writePicture(name, data)` callback; synchronous rendering requires a synchronous callback. Strict output labels document metadata; GNU personalities use their title and author templates and preserve other metadata fields. Header/footer destinations, including first/left/right variants, are omitted as in GNU UnRTF 0.21.10. Conversion can emit a prefix and completed picture files before failure; redirection is not atomic and must not target the input file.

An explicit `gnu-0.21.10` profile provides scoped GNU text, HTML, LaTeX, RTF and VT personality templates and character aliases under GPL-3.0-or-later; see the package [NOTICE](NOTICE). Flat tables retain row and cell boundaries in these personalities. HTML also preserves scoped font names, sizes and colors, and expands tabs to eight-column stops using the selected forced-space template; LaTeX uses its standard size templates. Alignment and superscript/subscript use the selected personality templates. Strict extraction still applies. Symbol, DOS CP437/850, Macintosh font charsets, and Johab text decode with bundled tables, including fragmented multibyte input. Unknown codecs, malformed byte sequences, and nested or merged tables fail explicitly; untyped picture destinations are not exported.

`--rtf`, `--vt`, `--latex`, `--inline`, `--simple`, `--noremap` and custom personalities select the GNU profile automatically unless a profile is explicitly supplied. `--inline` omits document wrappers; `--simple` suppresses background-color templates while keeping emphasis. `-P` searches colon-separated directories in the shell filesystem for the `.conf` name selected by `-t` or `--name`. Files contain GNU tab-indented template definitions, numeric/Unicode character aliases, `\n`, escaped backslashes and `<U...>` escapes. Custom definitions overlay previously selected templates; built-in format switches replace the selected format. Without `-P`, only bundled personalities are available. Configuration reads share input, memory and work quotas with conversion, and never access host paths or run code.

The `unrtf(context, options)` SDK accepts the same `nopict`, `format`, `searchPath`, `inline`, `simple`, `quiet`, `help` and `version` controls. `--help` writes GNU usage to stderr and returns 253; `--version` writes version and search-path information to stderr and returns 0. Missing input returns 10 with GNU wording; missing personalities return 1. Strict parsing, encoding and quota failures retain structured diagnostics.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
