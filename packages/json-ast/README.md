# @poe-code/json-ast

Parse and replay large JSON documents using your filesystem for strings, containers, nesting state, and key indexes. Consume scalar text and serialized output in bounded chunks without building a JavaScript object tree.

```ts
import { BackedJson, parseBackedJson } from "@poe-code/json-ast";
import { PagedStorage } from "@poe-platform/safe-fs/storage";

const treeStorage = new PagedStorage(context, 4);
const keyStorage = new PagedStorage(context, 4);
const cooperate = async () => { context.signal.throwIfAborted(); };
const tree = new BackedJson(treeStorage, cooperate);
try {
  await parseBackedJson(textChunks, tree, keyStorage, cooperate,
    (offset, message) => { throw new SyntaxError(`${offset}: ${message}`); });
  for await (const bytes of tree.chunks()) await sink.write(bytes);
} finally {
  await treeStorage.close();
  await keyStorage.close();
}
```

Input fragments contain decoded UTF-16 text. Surrogate pairs may cross fragment boundaries, and lone surrogates are preserved. `property`, `children`, `describe`, and `scalarChunks` inspect stored values; `smallText` admits only a caller-selected number of code units. `value` is a convenience for already-resident JavaScript values.

Install `@poe-platform/safe-fs` alongside this package. Its public `PagedStorage` type and runtime are shared with the caller through a peer dependency.

The caller owns storage, cancellation, cooperative scheduling, limits, and error formatting. The error callback receives the UTF-16 offset, message, optional token start and optional `JsonSyntaxContext` with token/container state for precise diagnostics. Use an external safe-fs backend for large documents: memory-backed files still occupy memory. The parser rejects duplicate keys by default; its optional permissive mode preserves their occurrences on tape. `property` returns the first occurrence. Number tokens keep their original spelling; optional validation and serialization callbacks define numeric policy and object ordering. Close backing only after all readers finish.

`readJsonNumber(fragments, cooperate, exactInteger)` converts syntax-validated numeric tokens with bounded decimal state. It rejects rounded integers and nonfinite results by default. Pass `false` to use native binary64 rounding, including infinity, without collecting the token.

`indexJsonObjects(tree, scratch, cooperate)` builds a caller-backed view with `JSON.parse` object semantics: duplicate names keep the last value and first insertion position, and array-index names sort numerically. Its `entries` and `property` methods read that view without changing the source tape. Pass the view as the second argument to `tree.chunks` to replay native object ordering and number rounding. Keep its scratch storage open until iteration finishes. The view retains two `IntegerTable` caches and uses two additional tables while indexing each object. Each table inherits the shared SafeFS entry capacity; these entry caches are separate from the caller's page-byte budget. Backing pages use the supplied storage capacities, or SafeFS's `defaultStorageCacheBytes` when omitted. Explicit page limits remain unchanged, and all tables spill into the supplied scratch storage.
