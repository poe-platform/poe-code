# htmlq

Pull the part of a saved HTML page your workflow actually needs. `htmlq` uses CSS selectors to extract article text, link destinations, or selected markup, avoiding manual traversal of the entire document in application code.

It works on the provided HTML without opening a browser, making it useful for processing fetched pages and static exports.

```mermaid
flowchart LR
    Input["A saved HTML page with relevant elements"] --> Action["Select elements and extract text or attributes"]
    Action --> Result["Focused content or links for the next step"]
```

| Task                   | Use                              |
| ---------------------- | -------------------------------- |
| Extract text           | `htmlq p -t -f /input.html`      |
| Extract links          | `htmlq a -a href -f /input.html` |
| Return selected markup | `htmlq article -f /input.html`   |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { htmlqCommands } from "@poe-platform/safe-bash/commands/htmlq";

shell.use(htmlqCommands());
const result = await shell.exec("htmlq p -t", {
  stdin: "<p>Hello <b>world</b></p>"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

`-r SELECTOR` removes only the first matching node within each selected element, matching htmlq 0.5.0. For example, `htmlq div -r span` turns `<div><span>1</span><span>2</span></div>` into `<div><span>2</span></div>`. Repeated `-r` options form one selector union; removal still stops at its first match.

`-t` extracts descendant text and `-a NAME` extracts an attribute. CSS comments are accepted between selector tokens, including `p/**/.x` and `p:nth-child(n/**/+1)`. Default output is selected HTML. SVG/MathML namespaces and attribute order are preserved. `[*|href]` matches `href` in any attribute namespace, including SVG `xlink:href`; `[|href]` and `[href]` match only attributes without a namespace. HTML-defined attribute values ignore ASCII case by default: `[type=text]` matches `<input type="TEXT">`, as do selectors for `lang`, `dir`, `rel`, and the other HTML-defined names. SVG, MathML, arbitrary attributes such as `data-*`, and wildcard attribute namespaces keep case-sensitive defaults. Use `[lang=en i]` or `[lang=en s]` to set case matching explicitly. A table stays inside an open paragraph in quirks mode (including a missing doctype); standards and limited-quirks doctypes close the paragraph before the table. Doctype mode does not change CSS selector case matching. Frameset documents retain their frames without an invented body. HTML `<image>` tags are queried as `img`; SVG `image` elements retain their name. HTML is inert: the command does not execute scripts or load remote resources.

The SDK exposes `htmlq`, `htmlqBytes`, and engine operations with `signal` and optional `limits`. Limits default to `Infinity`. Retained-byte admission reserves SafeFS `defaultStorageCacheBytes` before parsing, then adds logical allocation charges; smaller explicit quotas fail with `E_LIMIT`. This admission is not a measurement of JavaScript heap usage. File output publishes only after successful projection; streamed stdout can expose a prefix before failure. Exit codes are 0 for success, 2 for argument errors, and 1 for engine/filesystem errors. Diagnostics include the error cause and offending option, selector (with its offset), or filesystem path. They fit within the remaining output budget; the SDK retains the original error even when no diagnostic fits.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
