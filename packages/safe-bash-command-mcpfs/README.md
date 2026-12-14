# MCP files

Browse remote MCP resources as files and invoke tools by their mounted paths. Give an agent one filesystem view for local content, remote resources, and tool descriptions.

```mermaid
flowchart LR
    Input["Remote MCP server"] --> Command["MCP files"]
    Command --> Output["Mounted resources and executable tool paths"]
```

| Task             | Use                                            |
| ---------------- | ---------------------------------------------- |
| List tools       | `ls /mcp/docs/tools`                           |
| Inspect metadata | `mcpfs inspect /mcp/docs/tools/search`         |
| Invoke a tool    | `mcpfs /mcp/docs/tools/search --query example` |

## Mount a server

Use your own server URL and host authentication policy. The example lists tools without invoking one.

```ts
import { Shell, agentCommands } from "@poe-platform/safe-bash";
import { createMemoryFuseFileSystem, createMountFuseFileSystem } from "@poe-platform/safe-fs/core";
import { createMcpFileSystem, mcpfsCommands } from "@poe-platform/safe-bash/mcpfs";

const memory = createMemoryFuseFileSystem();
const mcp = createMcpFileSystem({
  servers: [{ name: "docs", url: "https://docs.example/mcp" }]
});
const fs = createMountFuseFileSystem([
  { path: "/", core: memory, readOnly: false },
  { path: "/mcp", core: mcp, readOnly: true }
]);
const shell = new Shell({ fs }).use(agentCommands()).use(mcpfsCommands());
try {
  const result = await shell.exec("ls /mcp/docs/tools");
  console.log(result.stdout);
} finally {
  await shell.dispose();
  await fs.destroy();
  await mcp.destroy();
  await memory.destroy();
}
```

## Behavior and limits

Mount construction is offline. Tools and file catalogs are discovered on demand; each operation closes its connection. Tools validate named or JSON arguments against their schemas. Resources are read-only files, and skill instructions remain data. Prompt/task/sampling APIs are not projected as files.

A read-only mount blocks file writes but does not prevent remote side effects from an authorized tool call. Catalogs live until filesystem destruction; recreate the filesystem to refresh schemas. Resource content caching honors server TTLs up to 30 seconds and is invalidated by tool calls. Default limits bound catalogs, nodes, concurrent operations, handles, bytes, and five-second operations. Host credentials and fetch/elicitation policy remain explicit.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
