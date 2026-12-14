# Config Extends Rust

Share configuration defaults across native tools while keeping local exceptions understandable. This private Rust resolver follows inherited documents, applies overrides, and retains where resolved values came from.

Use it for a project settings file or prompt that should reuse a base document. Configured roots and partial resolution replace ad hoc file loading, while provenance helps explain which layer supplied a setting.

```mermaid
flowchart LR
    Need["Shared defaults and project overrides"] --> Work["Resolve inherited files with provenance"]
    Work --> Result["Use settings and explain their source"]
```

## Get started

```typescript
import { parseDocument, mergeLayers, resolvePromptDocument } from "@poe-code/config-extends-rust";

const document = parseDocument("---\ntitle: Demo\n---\nWrite a review", "review.md");
const resolved = mergeLayers([
  { source: "document", data: document.data },
  { source: "defaults", data: { model: "default" } }
]);
const prompt = await resolvePromptDocument({
  cwd: process.cwd(),
  filePath: "review.md",
  content: "Review {{topic}}",
  variables: { topic: "the change" }
});
console.log(prompt.prompt);
```

```rust
use config_extends_rust::{Layer, merge_layers};
use config_mutations_rust::value::Value;

let layer = Layer {
    source: "local".encode_utf16().collect(),
    data: Value::Object(vec![
        ("count".encode_utf16().collect(), Value::Number(2.0))
    ]),
};
let resolved = merge_layers(&[layer]).expect("valid layers");
assert_eq!(resolved.sources.len(), 1);
```

## Usage notes

The Node adapter exposes `parseDocument`, `mergeLayers`, `findBase`, `resolve`, `resolveDocuments`
and `resolvePromptDocument` with
TypeScript declarations and a napi-rs addon. Native filesystem reads use the shared
`@poe-platform/safe-fs` peer, sharing its runtime and types with callers.
Existing package tests check these functions against the
current TypeScript SDK, including observable getter ordering, sparse/custom
array maps, opaque value identity and safe prototype-named keys.
Discovery and resolution accept native `FuseFileSystem` cores. Documents are
decoded as UTF-8, and prompt resolution retains its configured roots while reading.
Injected cores remain caller-owned; default host sessions close after resolution.
`resolveDocuments` composes synthesized content through a `readDocument` callback.
Ordinary records and dense arrays use one binary snapshot/native call. Getters,
proxies and custom array behavior use foreign handles so observable operations
stay in JavaScript. Recursive foreign array mapping is capped at 32; ordinary
snapshots support depth 256 and deeper object merges use the iterative handle path.

`document::parse_document` admits Markdown, YAML and JSON, strips a leading BOM,
extracts and validates `extends`, and retains Date/Symbol alias metadata when
Markdown body text replaces a metadata prompt. Supply the platform's absolute
path predicate; document parsing does not read files. The extension argument is
the already normalized lowercase extension. YAML diagnostics use the own parser;
JSON diagnostics and bounded parsing differ from Node's engine-specific messages.

`discover::find_base` searches each configured directory in `.md`, `.yaml`,
`.yml`, `.json` order. Its host validates containment before reading and reports
missing reads separately from errors. `resolve::resolve` combines one document
with overrides, fallback data and inherited bases, loads Markdown partials,
composes prompts and renders an optional owned template graph. It records every
document and partial in the returned chain and limits extends depth to five.
Supply a `resolve::Host` for platform paths and in-memory or real filesystem I/O.
Host errors are returned intact through `discover::Error::Host`.
`resolve::prepare` returns the ordered document/base layers before data merging.
Foreign adapters can inspect their original data layers at the final merge stage
without discarding lower object candidates. Hosts can admit runtime values and
render runtime views; the default capabilities use the own parser and template engine.
Discovery and resolution return standard Rust futures. Host reads and canonical
path lookups may suspend; use your runtime to await them. The core adds no async
runtime dependency and does not replay earlier work when a read resumes.

The core uses the standard library and own path crates. Merging and cloning use
explicit work stacks with a depth bound of 1,000. This additive package currently
provides owned merging, async rooted document resolution, templates and portable
foreign-handle merge decisions. The Node async bridge manually drives standard
Rust futures on their originating thread and awaits host filesystem calls without
replaying reads. Admitted document trees stay native; only temporal allocation
metadata crosses to Node to retain Date/Symbol identities. Original data layers
remain foreign until final merging; views
can contain getters and template lambdas. Missing filesystem errors retain their
original exception identity. The bridge bounds transfer snapshots at depth 512
and 100,000 nodes. Document/base metadata is captured before native preparation;
accessor side effects on these layer fields are not fully SDK-compatible yet.
Full YAML diagnostics/recovery/cyclic-alias conformance and Python adapters remain
in progress; existing TypeScript packages and production imports are unchanged.
