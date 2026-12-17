# xq

Reuse jq-style data selection when an input arrives as XML. `xq` maps elements, attributes, and text into JSON-shaped values, so a pipeline can pick out the fields it needs without a separate XML-processing script.

Use raw output for a single text value, JSON for a structured handoff, or XML to save filtered documents. `xq --help` describes XML input and filters; `xq --version` reports the xq 3.4.3 frontend compatibility version. XML parse errors are reported by xq, while filter errors come from jq.

```mermaid
flowchart LR
    Need["XML input to a JSON-oriented workflow"] --> Action["xq: map XML and apply a filter"]
    Action --> Result["Selected values for existing data tools"]
```

| Task                  | Command                           |
| --------------------- | --------------------------------- |
| Select the root value | `xq '.root' document.xml`         |
| Read raw text         | `xq -r '.root.name' document.xml` |
| Emit compact JSON     | `xq -c '.' document.xml`          |
| Write XML             | `xq -x '.' document.xml`          |
| Wrap a selected value | `xq -x --xml-root=result '.root.name' document.xml` |
| Update a file         | `xq -xi '.root.name = "new"' document.xml` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { xqCommands } from "@poe-platform/safe-bash/commands/xq";

shell.use(xqCommands());
const result = await shell.exec("xq '.root' document.xml");
console.log(result.stdout);
```

## Behavior and limits

Attributes become `@name` and text becomes `#text`. Repeat `--xml-force-list NAME` to keep selected elements as arrays even when only one occurs. `--xml-item-depth N` sends each completed item at XML depth N to jq without its element-name wrapper; depth 1 selects the root value, and 0 keeps the full document. Each item is available before the remaining XML is read. Use `-s` to collect items into an array. XML output preserves this mapping and repeats elements for arrays; comments and original formatting are not retained. `--xml-root` wraps the result, and `-i` requires XML output and filename arguments. File replacement is atomic: query, conversion, cancellation, and output-limit failures preserve the original file. Concurrent edits are preserved too. DTDs remain unsupported. Limits are opt-in; large XML uses caller-backed storage, while query values and individual tokens can still occupy memory.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
