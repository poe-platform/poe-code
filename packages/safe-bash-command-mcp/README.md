# MCP commands

Make a remote tool service usable from shell workflows without hand-writing a command adapter for each tool. The MCP command package discovers tool schemas, turns them into arguments and help, and validates calls before sending them to the server.

This lets an agent inspect a tool, invoke it, and process its result through the shell while the host owns authentication and HTTP policy.

```mermaid
flowchart LR
    Input["A remote service exposing MCP tool schemas"] --> Action["Generate command help and validate arguments"]
    Action --> Result["Tool calls that fit into shell workflows"]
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

Servers use remote HTTP or legacy HTTP/SSE; local process transports are not supported. Static schemas avoid discovery, and an explicitly empty tools list performs no discovery. Generated arguments are checked against JSON Schema before calls; defaults apply only with `--yes` or the corresponding SDK option. Nested required defaults are filled before validation. Defaults from inactive alternatives are excluded, and ambiguous alternatives do not select defaults. JSON numbers reject overflow, underflow to zero, rounded integers in any notation, and fractions whose decimal value changes when serialized. Use a schema-declared string for exact IDs or higher precision decimals.

Credentials, fetch policy, OAuth storage, and elicitation UI are explicit host dependencies. Each operation owns and closes its connection. JSON supplied through `--raw -` or `--raw=-` charges collected bytes, decoded text and parsed arguments to the invocation memory budget, releasing them after use. Finite page, tool, byte, and request-time limits are opt-in; cancellation does not undo remote side effects. Progress observers and result transforms are supported without automatic retries. Output serialization reserves the owning command’s live memory before allocating JSON fragments or UTF-8 buffers, and releases it after awaited writes. Output that exceeds the command byte ceiling returns exit code 1, with a JSON error on stderr only when the complete diagnostic fits within that ceiling.

This is the internal `safe-bash-command-mcp` workspace API. The current Safe Bash manifest does not export a `/mcp` subpath, so the example applies to a host that already resolves this workspace package.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
