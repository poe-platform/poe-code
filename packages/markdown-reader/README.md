# Markdown Reader

Let an agent find the relevant part of a long document before spending context on its contents. Markdown Reader returns a heading index, then retrieves a chosen section with its original Markdown intact.

Use it for a plan with many stages, a large reference document, or MCP-based documentation browsing. A caller can inspect the structure, choose a section, and omit nested sections when it only needs the immediate instructions.

```mermaid
flowchart LR
    Need["Long plan or reference document"] --> Work["Browse headings and choose a section"]
    Work --> Result["Read the relevant Markdown in<br/>the next prompt"]
```

| You need to…                      | Use                                         |
| --------------------------------- | ------------------------------------------- |
| See what a document contains      | `readMarkdown({ file })`                    |
| Read one section                  | `readSection({ file, section })`            |
| Omit nested sections              | `includeChildren: false`                    |
| Read from a virtual filesystem    | `createReadMarkdown` or `createReadSection` |
| Give an agent document navigation | The `read` and `read_section` MCP tools     |

## Read a document

The SDK is an internal Poe Code workspace package. In a Node application with `@poe-code/markdown-reader` available:

```ts
import { readMarkdown, readSection } from "@poe-code/markdown-reader";

const file = "guide.md";
const { frontmatter, sections } = await readMarkdown({ file });
console.log(frontmatter, sections);

// Choose a heading title or a numbered section such as "2.1".
const { markdown } = await readSection({ file, section: "Getting started" });
console.log(markdown);
```

The file must contain the requested heading. A section includes its heading and children by default. Numbered section identifiers take precedence over literal numeric titles; ambiguous numbered-heading titles require a numeric path. Empty paths and missing sections produce explicit errors.

For numbered documents, `depth` limits the table of contents by section numbering: `depth: 1` returns top-level numbered sections, even when those headings use `##` beneath a document title. Headings inside HTML comments are ignored.

## Connect an MCP client

With `poe-code` installed, add this server to your client's MCP configuration:

```json
{
  "mcpServers": {
    "markdown-reader": {
      "command": "poe-code",
      "args": ["plan", "markdown-reader-mcp"]
    }
  }
}
```

The stdio server exposes `read` for the table of contents and `read_section` for the selected Markdown.

## Use a virtual filesystem

Browsers and Workers use the portable SDK. Supply a filesystem and an absolute working directory:

```ts
import { createReadSection } from "@poe-code/markdown-reader";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";

const fs = createMemoryFuseFileSystem();
try {
  await writeFuseFile(fs, "/guide.md", new TextEncoder().encode("# Welcome\nHello!"));
  const read = createReadSection({ fs, cwd: "/" });
  console.log((await read({ file: "guide.md", section: "Welcome" })).markdown);
} finally {
  await fs.destroy();
}
```

Node supplies a host filesystem by default and closes each native read session. Injected filesystems remain owned by the caller.
