# Frontmatter Rust

Read and update YAML metadata at the start of a Markdown document while preserving its body. Use structured diagnostics when an editor or workflow needs precise error locations. This private Rust implementation exposes native bindings; its supported surface and host requirements are described below.

```mermaid
flowchart LR
    Input["Markdown with YAML header"] --> Work["Parse or update frontmatter in Rust"]
    Work --> Output["Metadata and original body"]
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
