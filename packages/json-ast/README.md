# Backed JSON

Parse and replay large JSON documents without building a complete JavaScript object tree. Store strings, containers, and indexes in caller-provided storage and read results in bounded chunks.

```mermaid
flowchart LR
    Input["JSON chunks"] --> Work["Backed tree and key index"]
    Work --> Output["Scalar reads or serialized chunks"]
```

## Get started

```ts
import { BackedJson, parseBackedJson } from "@poe-code/json-ast";
import { PagedStorage } from "@poe-platform/safe-fs/storage";

const treeStorage = new PagedStorage(context, 4);
const keyStorage = new PagedStorage(context, 4);
const cooperate = async () => {
  context.signal.throwIfAborted();
};
const tree = new BackedJson(treeStorage, cooperate);
try {
  await parseBackedJson(textChunks, tree, keyStorage, cooperate, (offset, message) => {
    throw new SyntaxError(`${offset}: ${message}`);
  });
  for await (const bytes of tree.chunks()) await sink.write(bytes);
} finally {
  await treeStorage.close();
  await keyStorage.close();
}
```

## Usage notes

Input fragments contain decoded UTF-16 text. Surrogate pairs may cross fragment boundaries, and lone surrogates are preserved. `property`, `children`, `describe`, and `scalarChunks` inspect stored values; `smallText` admits only a caller-selected number of code units. `value` is a convenience for already-resident JavaScript values.

Install `@poe-platform/safe-fs` alongside this package. Its public `PagedStorage` type and runtime are shared with the caller through a peer dependency.

The caller owns storage, cancellation, cooperative scheduling, limits, and error formatting. The error callback receives the UTF-16 offset, message, optional token start and optional `JsonSyntaxContext` with token/container state for precise diagnostics. Use an external safe-fs backend for large documents: memory-backed files still occupy memory. The parser rejects duplicate keys by default; its optional permissive mode preserves their occurrences on tape. `property` returns the first occurrence. Number tokens keep their original spelling; optional validation and serialization callbacks define numeric policy and object ordering. Close backing only after all readers finish.

`indexJsonObjects` uses two retained integer-table caches and two temporary
indexing tables. Their entry budgets are separate from page-cache budgets; omitted
page capacities inherit SafeFS’s `defaultStorageCacheBytes`.
