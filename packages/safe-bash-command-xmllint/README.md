# xmllint

Validate, format, and query XML documents inside a virtual shell. Use XPath to extract nodes or scalar values, or canonicalize XML for consistent output.

```mermaid
flowchart LR
    Input["XML document"] --> Command["xmllint"]
    Command --> Output["Validation, formatted XML or XPath result"]
```

| Task                    | Command                                            |
| ----------------------- | -------------------------------------------------- |
| Validate XML            | `xmllint --noout document.xml`                     |
| Format a document       | `xmllint --format document.xml`                    |
| Count matching elements | `xmllint --xpath 'count(/root/item)' document.xml` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { xmllintCommands } from "@poe-platform/safe-bash/commands/xmllint";

shell.use(xmllintCommands());
const result = await shell.exec("xmllint --noout document.xml");
console.log(result.stdout);
```

## Behavior and limits

The XML engine provides a bounded XPath profile and configured parser limits. Empty XPath node sets return status 10. External-resource and DTD behavior follows the documented supported profile; input is not delegated to a host xmllint process.

Formatting and canonicalization support the documented encoding and whitespace options. XPath includes comparisons, predicates, common scalar functions and explicit axes. Large XML uses caller-backed storage, but individual values and query results can still require memory. Parser and query quotas are opt-in.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
