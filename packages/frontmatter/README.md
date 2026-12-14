# Frontmatter

Read and update YAML metadata at the start of a Markdown document while preserving its body. Use structured diagnostics when an editor or workflow needs precise error locations.

```mermaid
flowchart LR
    Input["Markdown with YAML header"] --> Work["Parse or update frontmatter"]
    Work --> Output["Metadata and original body"]
```

## Get started

```ts
import { parseFrontmatter, stringifyFrontmatter } from "@poe-code/frontmatter";

const source = "---\ntitle: Welcome\n---\n# Start here\n";
const { frontmatter, body } = parseFrontmatter(source);
const updated = stringifyFrontmatter({ ...frontmatter, published: true }, body);
console.log(updated);
```

## API

```ts
import {
  FrontmatterKindError,
  FrontmatterParseError,
  isFrontmatterKindError,
  parseFrontmatter,
  parseFrontmatterDocument,
  stringifyFrontmatter
} from "@poe-code/frontmatter";
```

- `parseFrontmatter(source)` returns `{ frontmatter, body }`.
- `parseFrontmatterDocument(source)` returns `{ frontmatter, body, errors, lineCounter }` for callers that need YAML diagnostics.
- `stringifyFrontmatter(frontmatter, body)` writes `---` fences, YAML, and the body.
- `FrontmatterParseError` is thrown for malformed frontmatter, invalid YAML, non-object frontmatter, and stringify failures.
- `FrontmatterKindError` extends `FrontmatterParseError` and carries `expectedKind` / `foundKind` so callers can report a document kind mismatch instead of a missing file. `isFrontmatterKindError(error)` narrows to it.

When no leading frontmatter block exists, parsing returns `{ frontmatter: {}, body: source }`.
The returned `body` is sliced from the original input and is otherwise byte-for-byte unchanged.
YAML mappings that contain `__proto__` keep it as an own property without changing the object's prototype.

Duplicate mapping keys use YAML's last-wins behavior by default, matching the
legacy frontmatter readers. Callers that need strict YAML mappings can pass
`{ uniqueKeys: true }` to `parseFrontmatter` or `parseFrontmatterDocument`.
