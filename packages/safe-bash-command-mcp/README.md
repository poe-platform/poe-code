# MCP commands

Turn remote MCP tools into shell commands with arguments derived from their schemas. Discover a server once, inspect tool help, then call tools through the host's HTTP and authentication policy.

```mermaid
flowchart LR
    Input["Remote MCP schemas and arguments"] --> Command["MCP commands"]
    Command --> Output["Validated tool calls and results"]
```

| Task                  | Use                                    |
| --------------------- | -------------------------------------- |
| Inspect server tools  | `catalog --help`                       |
| Inspect a tool schema | `catalog search_items --schema`        |
| Call a tool           | `catalog search_items --query example` |

## Use it in Safe Bash

In an internal workspace host with an existing `Shell`, register a remote server:

```ts
import { remoteMcpCommands } from "safe-bash-command-mcp";

// Discovery contacts the configured server; use your host's authenticated fetch.
shell.use(await remoteMcpCommands([{ name: "catalog", url: "https://catalog.example/mcp" }]));
// The server in this example exposes search_items with a string query field.
const result = await shell.exec("catalog search_items --query example");
console.log(result.stdout);
```

## Behavior and limits

Servers use remote HTTP or legacy HTTP/SSE; local process transports are not supported. Static schemas avoid discovery, and an explicitly empty tools list performs no discovery. Generated arguments are checked against JSON Schema before calls; defaults apply only with `--yes` or the corresponding SDK option.

Credentials, fetch policy, OAuth storage, and elicitation UI are explicit host dependencies. Each operation owns and closes its connection. Finite page, tool, byte, and request-time limits are opt-in; cancellation does not undo remote side effects. Progress observers and result transforms are supported without automatic retries.

This is the internal `safe-bash-command-mcp` workspace API. The current Safe Bash manifest does not export a `/mcp` subpath, so the example applies to a host that already resolves this workspace package.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
