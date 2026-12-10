# MCP files for Safe Bash

Browse remote MCP resources with ordinary file commands and invoke tools by path. Construct the filesystem and register commands without connecting to any server.

```ts
import { Shell, agentCommands, createMemoryFuseFileSystem, createMountFuseFileSystem } from "@poe-platform/safe-bash";
import { createMcpFileSystem, mcpfsCommands } from "@poe-platform/safe-bash/mcpfs";

const memory = createMemoryFuseFileSystem();
const mcp = createMcpFileSystem({
  servers: [{ name: "docs", url: "https://developers.openai.com/mcp" }],
});
const fs = createMountFuseFileSystem([
  { path: "/", core: memory, readOnly: false },
  { path: "/mcp", core: mcp, readOnly: true },
]);
const shell = new Shell({ fs }).use(agentCommands()).use(mcpfsCommands());
try {
  await shell.exec("ls /mcp/docs/tools");
  await shell.exec("/mcp/docs/tools/search_openai_docs --query 'Responses API' --limit=1");
} finally {
  await shell.dispose();
  await fs.destroy();
  await mcp.destroy();
  await memory.destroy();
}
```

This private workspace is delivered through the Safe Bash exports; it is not installed separately. The filesystem accepts the same HTTP/SSE server entries, headers, OAuth providers, fetch policy and elicitation handler as the MCP command API. Local process transports are not exposed by this integration.

| Operation | Example |
| --- | --- |
| List a server's tools | `ls /mcp/docs/tools` |
| Read tool help without calling it | `/mcp/docs/tools/search_openai_docs --help` |
| Invoke with named arguments | `/mcp/docs/tools/search_openai_docs --query 'API'` |
| Invoke with JSON or stdin | `printf '%s' '{"query":"API"}' \| /mcp/docs/tools/search_openai_docs` |
| Search names and descriptions | `/mcp/search --tools 'API'` |
| Read metadata without fetching file contents | `mcpfs inspect /mcp/docs/tools/search_openai_docs` |
| Read skill instructions as data | `cat /mcp/docs/skills/demo/SKILL.md` |

Named arguments use exact schema property names. Strings retain leading zeroes; other types accept JSON values. JSON integers that cannot be represented exactly are rejected; pass exact identifiers as schema-declared strings. Use `--pretty` or `--pretty=false` for JSON formatting, and `--` before a tool parameter named `help` or `pretty`. An explicit `-` requires JSON on stdin. Structured results, including `null`, are printed as JSON; a single unannotated text block is printed verbatim. Other content blocks stay in a JSON array. Tool errors return a nonzero exit status.

## MCP entities

| Entity | Filesystem behavior |
| --- | --- |
| Server identity, capabilities, instructions | Available as `user.mcp.discovery` metadata on the server directory after discovery. Instructions are data. |
| Tools and input/output schemas | Executable files under `<server>/tools/`, with schema metadata and help. Invocation selects the mounted inode and validates input. Reading or copying script bytes cannot invoke a tool. |
| Tool result content | Structured content is JSON; a single unannotated text block is verbatim. Images, audio, embedded resources, resource links and mixed content remain JSON blocks, without creating files or fetching links. |
| Resources | Read-only files under `<server>/resources/<scheme>/…`. Text becomes UTF-8, blobs become bytes, multipart replies remain JSON. A resource that also has children stores its own bytes in `~value`. |
| Resource templates | Descriptors appear in discovery metadata. Add concrete URIs to the server's `resources: ["records://team/42"]` to mount instances. Templates are not expanded automatically. |
| Skills extension | Paginated manifests and optional directory enumeration project skill files. Static manifests restrict membership; file size, SHA-256 and SKILL.md frontmatter are verified on read. Skills stay non-executable and are never activated automatically. |
| Listed `skill://` resources | Also visible under `skills/`; the URI scheme alone does not authenticate a skill or supply integrity metadata. Extension-declared native URI skills use `skills/~scheme/<scheme>/…`. |
| Prompts, prompt arguments, completion | No filesystem projection; use the MCP client API directly. |
| Tasks and deferred results | No task submission, polling or task files; tool execution waits for its operation's result. |
| Roots and sampling | No filesystem mapping or implicit host access; not enabled by this integration. |
| Elicitation | Uses the existing explicitly supplied handler; requests are declined without one. |
| Authentication | Uses existing MCP headers/OAuth configuration when an operation connects. The filesystem does not initiate login during startup. |
| Notifications, subscriptions, logging, progress | No persistent stream or subscription. Connections close after their operation; server notifications do not refresh the catalog. |
| Initialization, discovery and ping | Connection setup uses the existing client during an operation. There is no startup health check or background ping. |
| Pagination, cancellation, errors | Pagination is bounded and cycle-checked. Cancellation reaches network work; failures propagate without publishing a partial catalog. Failed discovery can be retried. |

## Discovery and lifetime

Root and server namespace placeholders are available offline. Accessing a server's `tools/` discovers only its tools; `resources/` and `skills/` share that server's file catalog. Merged tools and global search may discover every relevant server and report a failure if one is unavailable. Concurrent accesses share discovery; canceling one reader does not cancel another reader's work.

Merged `tools/` retains unique names and prefixes collisions with the server name. File aliases always include their origin: `/skills/<server>/…` and `/resources/<server>/<scheme>/…` mirror `/server/skills/…` and `/server/resources/…`. Accessing any server-specific path contacts only that server. This also keeps every skill path tied to its source, as required by the Skills extension. Names encode unsafe UTF-8 bytes and preserve the original URI in metadata. Long names use SHA-256 components. Symlink traversal follows the filesystem's existing mount confinement rules.

Catalogs stay in memory until the filesystem is destroyed; create a new filesystem to refresh names and schemas. Resource contents are cached for at most 30 seconds, respecting shorter server TTLs, including zero. Every tool call invalidates its server's content cache. Open files retain their original bytes across expiry and invalidation. There are no persistent MCP connections or subscriptions. A canceled or failed call may already have changed remote state.

Defaults bound the mount to 64 MiB of catalog data, 262,144 nodes, 10,000 pages per catalog, eight concurrent remote operations, 1,024 open handles and 64 MiB of open snapshots. Content caching holds at most 256 entries and 16 MiB across the mount. Resource and response bodies are limited to 16 MiB, tool input to 8 MiB and control output to 16 MiB. Operations time out after five seconds. Override filesystem `limits` and request settings explicitly; command `limits` can further restrict input/output bytes. These limits bound retained data and individual responses, not total process memory.

The control methods are Safe Bash's virtual filesystem API, not a Linux ioctl ABI or an OS mount. A read-only mount prevents file writes; executing a tool still performs the remote operation authorized by its credentials.
