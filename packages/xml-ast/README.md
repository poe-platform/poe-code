# XML AST

Read the meaning of XML names and values without coupling your parser to a filesystem or network service. XML AST provides namespace-aware nodes, attributes, text, and source spans across Node, browsers, and Workers.

Use it in an Office reader, markup inspector, or another format adapter that receives text or chunks from its host. Shared parsing and explicit limits let that adapter focus on its document rules instead of reimplementing XML token and namespace handling.

```mermaid
flowchart LR
    Need["XML supplied by a document or<br/>service adapter"] --> Work["Parse namespaces, values, and source spans"]
    Work --> Result["Inspect meaningful nodes in your application"]
```

## What you can do

| API                                                                                   | Use                                                                                     |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `parseXml(source, limits?)`                                                           | Parse a string into an `XmlElement`.                                                    |
| `parseXmlStream(chunks, limits?, checkpoint?)`                                        | Consume synchronous or asynchronous string chunks into an `XmlElement`.                 |
| `parseXmlSteps(source, limits?)`                                                      | Advance a parser through work checkpoints; the generator returns the completed element. |
| `XmlLimitError`                                                                       | Inspect which configured resource limit was exceeded through its `limit` property.      |
| `XmlElement`, `XmlContent`, `XmlAttribute`, `XmlName`, `XmlLimits`, `XmlStreamLimits` | Describe and consume the XML tree without Node.js types.                                |

## Get started

```ts
import { parseXml, XmlLimitError } from "@poe-code/xml-ast";

const document = parseXml('<doc xmlns="urn:example"><name>A &amp; B</name></doc>', {
  maxDepth: 16,
  maxNodes: 1000,
  maxTextLength: 100_000
});
console.log(document.namespace); // urn:example
console.log(document.children[0].text); // A & B
```

## Usage notes

The parser accepts XML 1.0 documents, with or without an XML declaration. XML 1.1 declarations are unsupported and rejected by both string and streaming APIs. DTDs and custom entity declarations are forbidden.

Pass positive integer limits for depth, element and content counts, attributes, namespaces, and text. Omitted limits are unlimited. `retainContent` preserves ordered mixed content; `onElement` observes element names, parents, and depths during parsing. `expectedEncoding` checks an XML declaration against the caller's decoded input, comparing encoding labels case-insensitively. A generic `UTF-16` declaration accepts either `UTF-16LE` or `UTF-16BE`; the caller remains responsible for decoding the bytes.

For validation or root-name detection, pass `retainTree: false` to `parseXmlStream`. It validates the complete document and enforces the same limits, but returns a root element with empty data fields. Only open element frames, namespace scopes and current parser tokens remain resident; completed descendants, text, attributes and document content are not retained. `onElement` still observes each element.

Use `streamElements: { matches, consume }` to process selected complete subtrees asynchronously. Matching non-root elements are detached from their parent; nested matches remain inside the selected ancestor. `consume(element, parent, before?)` runs in source order and is awaited before the next 512-unit parse window. The producer closes on consumer failure. This mode requires normal tree/content retention and retains each selected subtree until consumption; individual large subtrees and XML tokens still need their own storage strategy.

`normalizeXmlChunks(chunks)` validates XML characters and normalizes BOM/line endings
in windows of at most 513 UTF-16 units, preserving surrogate pairs across chunks.
Store those windows in caller-owned backing and drive `parseXmlSourceSteps(length,
limits)`: numbers are work checkpoints; read requests specify UTF-16 `offset` and
`length` (at most 4096 units). Fill each request's `value` before advancing the
iterator. The source must already be validated and normalized. This supports the
same repairs and events without a complete source string; tokens and open ancestry
still remain resident. Close the iterator and backing on errors or cancellation.

Set `storeAttributes: true` to move current-tag attribute values, source order,
and duplicate-name state behind `attributeOperation` requests (`has`, `append`,
`read`, and `expanded`). Service the request's `found` or `result` field as described
by `XmlAttributeRequest`, keeping records in caller-owned backing. When namespace
storage is also enabled, `expanded` supplies the local name and a `namespace` scope
and prefix. Check the pair of resolved URI and local name without joining them in
memory; an empty prefix means no attribute namespace, regardless of the default
element namespace. With this flag,
element `attributes` arrays are empty. Supply `onAttribute(attribute, element)` to
receive resolved attributes in source order, after the open event and before any
content or close event. The parser yields between attributes so a host can await
storage or a consumer. Namespace declarations may follow prefixed attributes;
resolution and duplicate-expanded-name validation still happen after the complete
start tag. With `fragmentAttributes: true`, ordinary values are validated through source spans; all attribute
values are stored as spans on attribute records and replayed in at most 512 UTF-16
units. Hosts must preserve the optional `source` field in append/read requests.
The third `onAttribute` argument is `true` for continuations of the same logical
attribute; await each fragment before requesting the next step. Empty attributes
still emit once. Entity diagnostics are emitted during validation, not replay.
This mode requires `storeAttributes: true`. Combining it with `storeNamespaces`
also validates namespace declarations in bounded fragments. A namespace `set`
request's `value` may then be a generator: strings are decoded value fragments,
numbers are work checkpoints, and objects are source-read requests. Service each
step before advancing, consume the complete value before filling `result`, and
close the producer if storage fails. Reserved URI checks preserve their diagnostic
order without joining fragments. Expanded-name events return complete URI strings
unless deferred namespace metadata is enabled; individual names still retain
their token cost.

Pass `undefined` as the source length to parse incrementally. Such read requests
have `streaming: true` and request at most 512 UTF-16 units. Return any nonempty
prefix available without pulling more input; set `complete: true` only when that
read reaches EOF (an empty EOF read is valid). Earlier offsets may be requested
again, so retain source spans in caller-backed storage. With `normalizeXmlChunks`,
pass `true` as the second argument to flush at input-chunk boundaries and preserve
early parser failures. The string parser and known-length protocol are unchanged.
