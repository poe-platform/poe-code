# @poe-code/markdown-reader

## Overview

`@poe-code/markdown-reader` reads markdown files into a compact table of contents and can return one resolved section at a time from either the SDK or a standalone stdio MCP server, so agents and CLI flows can pull the needed section without loading an entire document into context.

## SDK usage

```ts
import { readMarkdown, readSection } from "@poe-code/markdown-reader";

const file = "docs/plans/markdown-reader.md";

const { frontmatter, sections } = await readMarkdown({ file });
const { markdown, section } = await readSection({ file, section: "2.1" });
```

Workers and browsers use the portable SDK entrypoint without Node compatibility. Inject a `@poe-code/safe-fs` filesystem and an absolute working directory:

```ts
import { createReadSection } from "@poe-code/markdown-reader";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";

const fs = createMemoryFuseFileSystem();
await writeFuseFile(fs, "/guide.md", new TextEncoder().encode("# Welcome\nHello!"));
const read = createReadSection({ fs, cwd: "/" });
const result = await read({ file: "guide.md", section: "Welcome" });
await fs.destroy();
```

The Node entrypoint also supplies the host filesystem and stdio MCP server. Each host read closes its native filesystem session; injected FUSE cores remain owned by the caller.

## Resolution rules

- Empty file paths and empty section ids are rejected before reading from disk.
- Numbered section paths are preferred over unnumbered headings whose literal title is numeric.
- Lines inside HTML comments are ignored while scanning headings.
- A leading thematic break is treated as Markdown body text unless it is valid YAML frontmatter.

## MCP tool names

- `read`
- `read_section`

## Standalone server invocation

```sh
poe-code plan markdown-reader-mcp
```

## Configuration Options

- `file`: markdown file path to read.
- `depth`: optional limit for `readMarkdown`, counted in levels of numbered sections rather than raw heading levels. Numbering starts at the shallowest numbered heading, so `depth: 1` lists the top-level sections of a document whose body starts at `##` beneath a single `#` title.
- `section`: section id or heading path for `readSection`.
- `fs`: optional filesystem dependency for tests and embedded hosts.

## Environment Variables

This package does not read public environment variables.

## Example agent configuration

Claude Code (`~/.claude.json` or `.mcp.json`):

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
