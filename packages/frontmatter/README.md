# Frontmatter

Keep task settings alongside the instructions people read. Frontmatter reads and writes the YAML header of a Markdown document while preserving the body, so a workflow can update state without rewriting the task itself.

Use it in document-driven tools, editors, or plan validation. Source-aware diagnostics let the interface point to the problematic setting instead of reporting only that the document failed to parse.

```mermaid
flowchart LR
    Need["Human-readable task with structured settings"] --> Work["Parse or update the YAML header"]
    Work --> Result["Workflow metadata and<br/>unchanged document body"]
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
Cyclic YAML aliases are rejected: `parseFrontmatter` throws `FrontmatterParseError`,
and `parseFrontmatterDocument` returns an error diagnostic with empty frontmatter.
Shared aliases without cycles are supported.
Undefined and forward aliases return diagnostics pointing to the alias in the original source.
Alias expansion limit failures also return diagnostics, preserving the body in each case.

Duplicate mapping keys use YAML's last-wins behavior by default, matching the
legacy frontmatter readers. Callers that need strict YAML mappings can pass
`{ uniqueKeys: true }` to `parseFrontmatter` or `parseFrontmatterDocument`.
