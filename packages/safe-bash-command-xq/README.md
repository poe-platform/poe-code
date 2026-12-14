# xq

Query XML with jq-style filters. Convert elements, attributes, repeated children, and text into JSON so existing data-selection expressions can work with XML files.

```mermaid
flowchart LR
    Input["XML document and jq filter"] --> Command["xq"]
    Command --> Output["Filtered JSON or raw values"]
```

| Task                  | Command                           |
| --------------------- | --------------------------------- |
| Select the root value | `xq '.root' document.xml`         |
| Read raw text         | `xq -r '.root.name' document.xml` |
| Emit compact JSON     | `xq -c '.' document.xml`          |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { xqCommands } from "@poe-platform/safe-bash/commands/xq";

shell.use(xqCommands());
const result = await shell.exec("xq '.root' document.xml");
console.log(result.stdout);
```

## Behavior and limits

Attributes become `@name` and text becomes `#text`. DTDs and XML output are unsupported. Limits are opt-in; large XML uses caller-backed storage, while query values and individual tokens can still occupy memory.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
