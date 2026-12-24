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
| Validate against its DTD | `xmllint --valid --noout document.xml`            |
| Format a document       | `xmllint --format document.xml`                    |
| Expand internal entities | `xmllint --noent document.xml`                     |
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

The XML engine provides a bounded XPath profile and configured parser limits. Empty XPath node sets return status 11; XPath errors return 10, and malformed or unreadable XML returns 4. Missing input files return status 1 and `warning: failed to load external entity "<file>"`. Other diagnostics are bounded, command-prefixed messages from the sandbox XML parser; they do not reproduce libxml2’s source excerpts and caret formatting. External-resource and DTD behavior follows the documented supported profile; input is not delegated to a host xmllint process.

DTD validation (`--valid`), schema validation and XInclude use libxml2 2.13.8 compiled to WebAssembly. External DTDs, includes and schema imports resolve through the shell's filesystem, relative to the referring document; network and host filesystem access are unavailable. XInclude supports XML, text encodings, XPointer and fallback, and runs before schema validation and XPath. Valid documents return status 0, DTD or schema violations return 3, and schema compilation failures return 5. The runtime reserves a maximum 32 MiB WASM heap, admits its input/output buffers through the caller's memory budget, and yields during validation to honor cancellation and work limits.

`--noent` expands internal general entities before validation, XPath, or serialization and preserves the DOCTYPE in ordinary document output. Nested references, attributes, and replacement markup are supported; comments, CDATA, and processing instructions remain literal. Without `--valid`, this profile accepts internal entity declarations only: external subsets, external entities, parameter entities, and other DTD declarations are rejected without consulting files, catalogs, or the network. Expansion is capped at 20 levels, 10,000 references, 1,024 entity names, and 8 MiB of source/expanded text (decoded code units in TypeScript, UTF-8 bytes natively). Caller work, memory, parser, and output budgets still apply. `--noout` validates the expanded document; canonicalization omits its DOCTYPE. Combining `--valid` and `--noent` uses the DTD validator and its virtual-file resolver described above.

Options can appear before, between, or after file operands and apply to every document. Use `--` to end option parsing when a filename starts with `-`; `-` reads stdin. For example, `xmllint first.xml --xpath 'string(/root)' second.xml` queries both files in operand order.

The supported XML profile covers well-formedness checks, formatting, XPath, canonicalization, and the validation/include operations above. HTML parsing/conversion (`--html`, `--xmlout`), the interactive editor (`--shell`), libxml2 version/build reporting (`--version`), reader/SAX interfaces (`--stream`, `--sax`, `--walker`), and native debugging (`--debug`, `--debugent`, `--debugeval`, `--chkregister`) are intentional non-goals. They depend on HTML recovery, interactive editing, or libxml2-specific events and internals that this XML command does not expose. Use `--noout` for bounded validation without serialized output; it does not claim libxml2 reader/SAX behavior. Unknown or unsupported options return status 2 with a diagnostic before reading inputs or writing output files. The package does not invoke host tools or relax resource limits to emulate these modes.

Formatting accepts `--format` or `--pretty 1`, with `XMLLINT_INDENT` controlling indentation (two spaces by default). `--pretty 0` disables formatting; `--pretty 2` adds whitespace inside markup without changing text content. `--nsclean` removes redundant namespace declarations. Use `--compress --output result.xml.gz` for gzip file output; destination files are replaced only after successful serialization and quota checks.

`--encode` supports UTF-8, UTF-16 and UTF-32 (including explicit LE/BE variants), ASCII, ISO-8859-1/2/15, Windows-1252, Shift_JIS and EUC-JP, plus their iconv aliases. Characters unavailable in an output encoding use numeric XML references. Other encodings are rejected; host libxml2/iconv encoding availability is not assumed. Canonicalization and XPath output remain UTF-8. XPath includes comparisons, predicates, common scalar functions and explicit axes. Small XPath inputs use a bounded, memory-admitted tree. Larger inputs, namespace declarations, and recovery or whitespace transformations use caller-backed storage; individual values and query results can still require memory. Parser and query quotas are opt-in.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
