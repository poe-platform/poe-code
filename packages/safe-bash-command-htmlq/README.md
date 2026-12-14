# htmlq

Select elements from HTML using CSS selectors. Extract their markup, descendant text, or attributes without running scripts or opening a browser.

```mermaid
flowchart LR
    Input["HTML and CSS selector"] --> Command["htmlq"]
    Command --> Output["Selected markup, text or attributes"]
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

`-t` extracts descendant text and `-a NAME` extracts an attribute. Default output is selected HTML. SVG/MathML namespaces and attribute order are preserved. HTML is inert: the command does not execute scripts or load remote resources.

The SDK exposes `htmlq`, `htmlqBytes`, and engine operations with `signal` and optional `limits`. Limits default to `Infinity`. Retained-byte admission reserves SafeFS `defaultStorageCacheBytes` before parsing, then adds logical allocation charges; smaller explicit quotas fail with `E_LIMIT`. This admission is not a measurement of JavaScript heap usage. File output publishes only after successful projection; streamed stdout can expose a prefix before failure. Exit codes are 0 for success, 2 for argument errors, and 1 for engine/filesystem errors.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
