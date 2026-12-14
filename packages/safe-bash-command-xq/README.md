# xq

Reuse jq-style data selection when an input arrives as XML. `xq` maps elements, attributes, and text into JSON-shaped values, so a pipeline can pick out the fields it needs without a separate XML-processing script.

Use raw output for a single text value or JSON for a structured handoff to another command.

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
