# Backed Office XML

Edit a large Office XML part without first building its complete tree in JavaScript memory. Backed Office XML indexes caller-owned storage, exposes node and markup reads, and stages ordered edits while preserving encoding and the byte-order mark.

Use it when a document conversion needs to inspect selected structures or change a few spans while retaining the rest. The host chooses storage and budgets; individual values and backend storage retain the limits described below.

```mermaid
flowchart LR
    Need["Large Office XML part with targeted changes"] --> Work["Traverse a retained index and<br/>stage selected edits"]
    Work --> Result["Updated markup with untouched<br/>spans preserved"]
```

## What you can do

| API                       | Use                                                                                             |
| ------------------------- | ----------------------------------------------------------------------------------------------- |
| `openRetainedXmlDocument` | Traverse all document nodes with depths, attributes, namespaces, text and exact markup streams. |
| `openRetainedXml`         | Read bounded lexical ranges for a format-specific parser.                                       |
| `stageRetainedXmlEdits`   | Validate and stage ordered XML edits while preserving encoding and BOM.                         |

## Get started

```ts
const document = await openRetainedXmlDocument(source, {
  workingStorage: { fs: filesystem, directory: "/scratch", cacheBytes: 65536 },
  signal
});
try {
  for await (const bytes of document.text(document.root)) await sink.write(bytes);
} finally {
  await document.close();
}
```

## Usage notes

Index XML documents without retaining their payloads, names, or tree in the JavaScript heap. The private workspace is bundled through supported public consumers.

Working storage always belongs to the caller. Use an external backend when large files must spill outside Worker memory. Limits remain unlimited unless explicitly supplied; cancellation, malformed XML, namespace validation, owned output chunks, and cleanup retain the Office diagnostic contract. The lexical API requires its consumer to validate document semantics.

Omit `workingStorage.cacheBytes` to inherit `defaultStorageCacheBytes` from
`@poe-code/safe-fs/storage`. An explicit budget must be a positive multiple of
16 KiB and applies to each store. With effective budget `B`, a lexical view
retains at most `B` in page payloads; a document retains at most `2B` across its
lexical and semantic stores. Each active standalone markup stream adds up to
`B` of scratch pages. Edit staging can retain up to `4B` during validation and
up to `B` after it returns. Pages allocate lazily. These bounds exclude fixed
stream buffers, index/object overhead, and any spilled bytes kept in memory by
the caller’s filesystem. Close documents, staged results, and markup iterators
to release their storage.

`stageRetainedXmlEdits(source, edits, context)` admits the original XML, passes a
borrowed lexical view to an async edit factory, and validates the edited document
before returning any output. Each edit supplies an original UTF-8 `range` and a
UTF-8 replacement stream. Ranges must be ordered, disjoint, and aligned to complete
characters; edits can insert, delete, or replace markup and text. The lexical view
expires when staging finishes. The returned result exposes `byteLength`, replayable
`bytes()`, `write(sink)`, and `close()`; close it after publication. Source and sink
ownership remain with the caller. Format-specific consumers must still enforce
presentation/workbook semantics and protected-source publication policies.

For format-specific mutation guards, `elements(root)` walks elements in document
order (including `root`) using stored links rather than an additional traversal
stack. `markup(element)` streams the original decoded UTF-8 element, preserving
quotes, entities and line endings. `shell(element)` removes only its direct
element children while retaining text, comments, CDATA and instructions. These
streams preserve their source declarations. Use `markup(element, true)` for a
standalone fragment with inherited namespaces in original declaration order;
namespace scope and deduplication use caller storage. `declarations(element)`
exposes local `xmlns` attributes in source order, and `resolveNamespace` resolves
inherited bindings. All node handles and streams expire when the document closes.
