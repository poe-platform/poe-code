# Config Extends

Stop copying the same settings and prompt fragments into every project. Config Extends lets documents inherit a shared base, apply local overrides, and render partials while retaining the origin of resolved values.

Use it when a team-wide default should change in one place but individual workflows still need exceptions. Provenance makes it possible to explain why a final setting won instead of guessing from several files.

```mermaid
flowchart LR
    Need["Shared base plus local exceptions"] --> Work["Resolve inheritance and merge<br/>with provenance"]
    Work --> Result["Final configuration with an<br/>explainable origin"]
```

## Get started

The first eligible value wins; later layers fill missing fields. Put project overrides before defaults.

```ts
import { mergeLayers } from "@poe-code/config-extends";

const result = mergeLayers([
  { source: "project", data: { retries: 4 } },
  { source: "defaults", data: { retries: 2, model: "fast" } }
]);
console.log(result.data); // { retries: 4, model: "fast" }
console.log(result.sources); // Records which layer supplied each field.
```

## API

- `resolve(chain, options)`: resolves exactly one document layer with surrounding data and base layers.
- `resolveDocuments(chain, { readDocument, ...options })`: composes already supplied or synthesized documents using a content lookup.
- `findBase(name, basePaths, fs)`: discovers a base document by name across configured base paths.
- `parseDocument(content, filePath)`: parses a document and separates inheritance metadata from data.
- `mergeLayers(layers)`: merges data layers and tracks the source of each resolved key.
- `resolvePromptDocument(input)`: resolves a safe Markdown prompt document with inheritance, partials, one-pass rendering, and provenance.

## Resolution behavior

A chain must contain exactly one document layer. Data layers before and after the document are merged around the resolved document, and base layers define directories that can be inherited from.

- Documents that set `extends: true` must resolve a base and still report circular inheritance as an error.
- With `autoExtend: true`, documents that do not set `extends` try to inherit from matching bases automatically.
- Optional auto-extend discovery is ignored when it finds the document itself, so a document can safely live in a configured base directory without creating a circular extends error.
- Prompt values can compose with the `{{yield}}` token across resolved base layers.
- Path-valued `extends` entries are trimmed before lookup.
- Frontmatter-only prompt documents preserve their prompt even when the Markdown body is empty.
- Markdown that starts with a horizontal rule is treated as prompt body unless it is valid frontmatter.
- Blank partial names are rejected before hidden dotfiles are read, and prototype-named partials resolve as own entries.
- Prompt document real paths must stay inside the configured roots; the normal macOS `/var` system alias is allowed.

## Configuration Options

### `ResolveOptions`

- `fs`: a native `FuseFileSystem` from `@poe-code/safe-fs`
- `autoExtend?`: automatically inherit from bases even when a document does not set `extends: true`

### `ResolvePromptDocumentInput`

- `cwd`, `filePath`: root and project-relative Markdown document path
- `optional?`: fall back to a configured base when the project document is missing
- `basePaths?`: absolute directories containing inherited base documents
- `baseDocuments?`: in-memory packaged base documents with absolute virtual paths
- `variables?`, `validate?`: one-pass rendering view and unresolved-variable validation
- `fs?`: a caller-owned native `FuseFileSystem`

## Integration notes

Workers use injected native `FuseFileSystem` cores with UTF-8 byte reads and portable POSIX paths. Prompt documents retain their configured roots while reading. Node callers get an owned host session that closes after resolution; injected cores remain caller-owned.
