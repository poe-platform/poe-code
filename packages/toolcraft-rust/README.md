# Toolcraft Rust

Share one tool definition across terminal users, MCP agents, and in-process callers while opting into Toolcraft's native implementation. Schemas, validation, help, and execution stay attached to the command instead of being recreated for each interface.

Use this private package when evaluating or adopting the Rust runtime deliberately. The shared definition saves adapter work, but native compatibility is still incomplete and the measured native routes are not a performance upgrade; existing applications should follow the availability guidance below.

```mermaid
flowchart LR
    Need["One command handler and input schema"] --> Work["Native-backed CLI, MCP, and SDK runtimes"]
    Work --> Result["Call the same operation from<br/>the interface each user needs"]
```

## What you can do

| Surface                  | Entry point                         |
| ------------------------ | ----------------------------------- |
| Define typed commands    | `defineCommand`, `defineGroup`, `S` |
| Run a command line       | `toolcraft-rust/cli`                |
| Call commands in process | `toolcraft-rust/sdk`                |
| Serve tools over stdio   | `toolcraft-rust/mcp`                |
| Serve tools over HTTP    | `toolcraft-rust/http`               |

## Get started

```ts
import { suggest, createRuntimeLogger, createHttpError } from "toolcraft-rust";

suggest("widgts", ["widgets", "deploy"]); // ["widgets"]
const diagnostics = createRuntimeLogger({ level: "warn", logger: console.log });
diagnostics.emit({ level: "warn", message: "Retrying request" });
```

```ts
import { S, defineCommand, defineGroup } from "toolcraft-rust";

const greet = defineCommand({
  name: "greet",
  scope: ["cli", "sdk", "mcp"],
  params: S.Object({ name: S.String() }),
  handler: ({ params }) => `Hello, ${params.name}`
});
const app = defineGroup({ name: "app", children: [greet], default: greet });

// Create a typed SDK with the same command and parameter inference.
const { createSDK } = await import("toolcraft-rust/sdk");
await createSDK(app).greet({ name: "World" });

// Run the same command tree from a terminal.
const { runCLI } = await import("toolcraft-rust/cli");
await runCLI(app, { argv: ["node", "app", "greet", "--name", "World"] });

// Expose the same command tree over MCP stdin/stdout.
const { runMCP } = await import("toolcraft-rust/mcp");
await runMCP(app, { name: "app", version: "1.0.0" });

// Or expose the command tree over HTTP.
const { runHTTPMCP } = await import("toolcraft-rust/http");
const handle = await runHTTPMCP(app, { name: "app", version: "1.0.0", port: 3000 });
// Call await handle.close() when shutting down.
```

## Availability and compatibility

This private Rust implementation is a work in progress. Keep existing applications
on [Toolcraft](../toolcraft/README.md) unless they deliberately opt into this
package. The native addon is included; JavaScript remains the default for
existing consumers.

CLI, SDK, stdio MCP, and HTTP surfaces share command definitions. HTTP supports
stateful and stateless requests, bearer verification, and hosted OAuth. Other
subpaths remain incomplete. Native CLI, MCP, HTTP, and Safe Bash paths currently
run slower than their JavaScript counterparts.

Host callbacks, error causes, locale behavior, and object identity stay under
Node's control. Declaration files for some subpaths still refer to existing
schema, design, configuration, and protocol contracts; this is not a promise of
complete drop-in compatibility.
