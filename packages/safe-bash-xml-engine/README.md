# Query and transform XML

Extract the fields you need from an XML document, reformat it for inspection, or convert it for a JSON-based pipeline. This engine performs those operations over the caller's filesystem through parsing, XPath, and conversion support.

Safe Bash's XML commands share decoding, stored document indexes, and resource accounting, so each command can use document structure without implementing a separate XML processing layer.

```mermaid
flowchart LR
    A["UTF-8 or BOM-marked UTF-16 XML"]
    B["Parse and query stored nodes"]
    C["Formatted XML, values, or JSON"]
    A --> B --> C
```

- XPath selection, predicates, arithmetic, explicit axes, comments, and processing instructions.
- Namespace-aware matching and the built-in `xml:` prefix.
- Formatting and canonicalization through streamed serialization.
- Caller-backed node indexes and large text values.
- XML-to-JSON conversion through stored or materialized APIs, with forced lists and incremental items at a selected XML depth.

## Use it

Register `xmlCommands` from `@poe-platform/safe-bash/commands/xml`, then query a virtual file:

```sh
xmllint --xpath "//item/@id" catalog.xml
```

`(//item)[1]` selects the first item in document order; `//item[1]` selects the first item beneath each parent. Continue grouped selections with paths such as `(//item | //entry)[1]/title`. Element and attribute name tests accept XML Unicode names. Query prefixes resolve through document-root namespace declarations. Use `//*[local-name()="item"]` to ignore namespaces.

## Behavior and limits

Input uses the XML 1.0 parser profile; XML 1.1 declarations are unsupported. The `c14n11` mode selects [Canonical XML 1.1](https://www.w3.org/TR/xml-c14n11/), which is defined for XML 1.0 documents, not XML 1.1. Canonicalization covers whole documents; it does not select document subsets.

Quotas default to `Infinity`; configure byte, depth, node, attribute, namespace, work, and result limits as needed. Document and parser caches inherit SafeFS’s `defaultStorageCacheBytes`; parsing can retain both caches at once. Index tables have separate entry-count limits. Individual tokens and namespace scopes still have memory costs. A memory filesystem keeps its backing bytes in RAM. `StoredXmlDocument.parseItems` yields completed subtrees at a positive XML depth before reading the document tail. Pass their references and optional forced-list names to `storedXmlToJson`; iteration owns and closes the stored document. The convenience `xmlToJson` API returns a complete value.

See [xmllint](../safe-bash-command-xmllint/README.md) and [xq](../safe-bash-command-xq/README.md) for command profiles.
