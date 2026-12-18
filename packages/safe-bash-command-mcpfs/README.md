# MCP files

Give an agent one place to browse its workspace files and the resources available from remote tools. MCP files mounts resource content, tool descriptions, and invocable tool paths into the virtual filesystem, so discovery can start with familiar directory navigation.

The agent can inspect a tool before invoking it and pass resource contents to the same shell commands it uses for local documents.

```mermaid
flowchart LR
    Input["Remote resources and tool descriptions"] --> Action["Mount a browsable virtual filesystem view"]
    Action --> Result["Read resources or discover and invoke tools"]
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

Mount construction is offline. Tools and file catalogs are discovered on demand; each operation closes its connection. Supplied and remote server instructions share the catalog byte limit and appear in discovery metadata only after successful catalog admission. Tools validate named or JSON arguments against their schemas. Resources are read-only files, and skill instructions remain data. Prompt/task/sampling APIs are not projected as files.

A read-only mount blocks file writes but does not prevent remote side effects from an authorized tool call. Catalogs live until filesystem destruction; recreate the filesystem to refresh schemas. Resource content caching honors server TTLs up to 30 seconds and is invalidated by tool calls.

Advertised templates with scalar variables occupying complete URI segments, such as `memo://{id}` or `memo://{id}/body/{part}`, support lookup without listing each resource: `cat /mcp/docs/resources/memo/two` reads `memo://two`. Variables use letters, digits, and underscores. URI percent escapes are escaped again in filenames (`a%2Fb` becomes `a%252Fb`). The global alias is `/mcp/resources/docs/memo/two`. Directory listings and search include resources after lookup; they do not enumerate possible variable values. A resource that also has children is available as `~value`. Other template forms remain visible in discovery metadata; their concrete URIs can be supplied in `server.resources`. Templates never extend the verified skills namespace. Open resource handles retain their bytes, size, and modification time until closed; path metadata reflects the latest fetched content. Resource snapshots are admitted against resource and aggregate open-byte limits before decoding or serialization, including pending opens and retained handles. Digest-backed skill sizes are checked before retrieval. Default limits bound catalogs, nodes, concurrent operations, handles, bytes, and five-second operations. Host credentials and fetch/elicitation policy remain explicit.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
