# Frontmatter Rust

Treat Markdown documents as editable workflow records without touching their prose when metadata changes. This private Rust parser separates YAML frontmatter from the body and reports structured diagnostics with source locations.

Use it to update a task's state or validate document settings in a native host. Consumers get parsed metadata and precise errors instead of having to reconstruct header boundaries and line positions themselves.

```mermaid
flowchart LR
    Need["Markdown task with YAML settings"] --> Work["Read or update the header in Rust"]
    Work --> Result["Use validated metadata while<br/>retaining the body"]
```

## What you can do

| API                        | Use                                                   |
| -------------------------- | ----------------------------------------------------- |
| `splitFrontmatterBlock`    | Extract raw frontmatter and its UTF-16 source offsets |
| `parseFrontmatter`         | Read mappings, arrays, scalars and block strings      |
| `parseFrontmatterDocument` | Return diagnostics and source line positions          |
| `stringifyFrontmatter`     | Write frontmatter with typed root/cycle errors        |

## Get started

```ts
import { parseFrontmatter, stringifyFrontmatter } from "@poe-code/frontmatter-rust";

const { frontmatter, body } = parseFrontmatter("---\ntitle: Hello\n---\n# Body");
const updated = stringifyFrontmatter({ ...frontmatter, published: true }, body);
```

## Usage notes

Read and write YAML frontmatter while preserving the Markdown body and original
source positions. This private, additive package provides a compatible
TypeScript API backed by the own Rust YAML parser.

One native addon includes parsing, fence policy and YAML serialization, with
zero npm runtime dependencies. The Rust core uses the standard library and own
path crates. Host adapters handle JavaScript dates, getters, toJSON hooks and
iterators. Existing packages and production integrations remain unchanged.
