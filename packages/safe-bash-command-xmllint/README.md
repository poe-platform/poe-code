# xmllint

Catch malformed XML before another step tries to consume it. `xmllint` validates document structure and can format or query the content, giving a workflow a way to diagnose a failed import or extract the value it needs.

Use XPath for targeted questions and canonicalization when you need a consistent XML representation for comparison.

```mermaid
flowchart LR
    Need["XML awaiting import or inspection"] --> Action["xmllint: validate, format, or query"]
    Action --> Result["Diagnostics or selected content to use"]
```

| Task                    | Command                                            |
| ----------------------- | -------------------------------------------------- |
| Validate XML            | `xmllint --noout document.xml`                     |
| Validate against XSD    | `xmllint --noout --schema rules.xsd document.xml` |
| Validate against Relax NG | `xmllint --noout --relaxng rules.rng document.xml` |
| Check Schematron assertions | `xmllint --noout --schematron rules.sch document.xml` |
| Expand included files   | `xmllint --xinclude document.xml`                  |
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

The XML engine provides a bounded XPath profile and configured parser limits. Empty XPath node sets return status 11; XPath errors return 10, and malformed or unreadable XML returns 4. Diagnostics are bounded, command-prefixed messages from the sandbox XML parser; they do not reproduce libxml2’s source excerpts and caret formatting. External-resource and DTD behavior follows the documented supported profile; input is not delegated to a host xmllint process.

Schema validation and XInclude use libxml2 2.13.8 compiled to WebAssembly. Includes and schema imports resolve through the shell's filesystem, relative to the referring document; network and host filesystem access are unavailable. XInclude supports XML, text encodings, XPointer and fallback, and runs before schema validation and XPath. Valid documents return status 0, schema violations return 3, and schema compilation failures return 5. The runtime reserves a maximum 32 MiB WASM heap, admits its input/output buffers through the caller's memory budget, and yields during validation to honor cancellation and work limits.

Formatting and canonicalization support the documented encoding and whitespace options. XPath includes comparisons, predicates, common scalar functions and explicit axes. Small XPath inputs use a bounded, memory-admitted tree. Larger inputs, namespace declarations, and recovery or whitespace transformations use caller-backed storage; individual values and query results can still require memory. Parser and query quotas are opt-in.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
