# Tiny Stdio MCP Server Rust

Turn existing JavaScript handlers into MCP tools through a native protocol engine. This private Rust package supplies message sessions, schema admission, tool discovery, and structured results while the application keeps its handler callbacks.

Use it when opting into the native server for a local tool process or a host-owned transport. Inputs are checked before supported handlers run, and isolated session lifetimes keep connection cleanup explicit.

```mermaid
flowchart LR
    Need["JavaScript operation to expose to an agent"] --> Work["Register its schema and<br/>handler with the native server"]
    Work --> Result["Client discovers and calls it through MCP"]
```

## Get started

```ts
import { createServer } from "tiny-stdio-mcp-server-rust";

const server = createServer({ name: "echo", version: "1.0" });
server.tool("echo", "Echo a message", { type: "object" }, async (args) => args.message);

const session = server.createMessageSession();
await session.handleMessage("initialize", { protocolVersion: "2025-11-25" });
const response = await session.handleMessage("tools/call", {
  name: "echo",
  arguments: { message: "Hello" }
});
session.close();
```

## Usage notes

An independent Rust MCP engine with native Node bindings and JavaScript tool
callbacks. The package includes its native addon and has no third-party npm runtime
dependencies. It is private and under development.

Values cross the native boundary directly. Conversion preserves UTF-16 strings
and own property names, accepts shared references, and rejects cycles, accessors,
and serialization hooks. Tool result arrays omit explicit `undefined` entries;
sparse arrays are rejected. Native copying has depth, node, and string-byte
budgets, and metadata and tool arguments retain the repository's JSON limits.

The current API supports isolated message sessions, legacy initialization,
modern discovery, tool registration and listing, asynchronous tool calls, text,
image, audio, resource-link and embedded-resource results, cancellation, and
stdio connections. It also registers/lists/gets prompts, reads exact and templated
resources, and invokes custom methods. The reusable Rust core uses the standard library and
the sibling `mcp-protocol-rust` and `toolcraft-schema-rust` cores.

Tool input schemas compile at registration and are snapshotted. Calls validate
arguments in Rust before invoking the handler, with structured JSON-RPC schema
issues for invalid input. Set `validateToolArguments: false` to skip rejecting
schema mismatches. Arguments must still be JSON objects. Failed schema compilation
leaves an existing registration intact.

Direct and SDK custom-method calls preserve the original parameter object,
including undefined object properties. Unvalidated tool handlers likewise receive
the original argument object. Missing arguments default to `{}`; `null` is rejected.
Protocol admission omits undefined object properties from its internal snapshot;
other non-JSON values, accessors and custom prototypes remain unsupported there.

Registration normalizes legacy `nullable: true` properties into null alternatives,
including input and output contracts. Resource identities stay intact and moved
pointer targets are remapped. Nullable root inputs remain invalid because MCP
requires an object root; nullable header properties cannot define static mirrors.

Prompt arguments must be strings and include every required argument. Prompt
resource-link content follows each session's negotiated protocol version. Exact
resources take precedence over templates; otherwise the first matching template
handles a URI. Invalid prompt/resource results return JSON-RPC errors. Modern
resource reads preserve and validate cache metadata, with private zero-TTL defaults.

Register `.skills({ list, get, readDirectory? })` to serve the Skills extension.
Handlers receive request parameters and a cancellation-aware context. Lists and
single entries preserve frontmatter and complete file manifests; invalid entries
return protocol errors. The optional directory handler returns direct children.
Register file bytes with `.resource()` or `.resourceTemplate()`. Modern Skills
results accept cache metadata with private zero-TTL defaults.

Create a session with `server.createMessageSession(listener)` to receive its
notifications. Call `notifyToolsChanged()`, `notifyPromptsChanged()` or
`notifyResourcesChanged()` after changing a registry. Legacy sessions receive
notifications after `notifications/initialized`; reinitialization pauses delivery
until that handshake completes again. Subscribe to readable resources with
`resources/subscribe`, then send updates through `notifyResourceUpdated(uri)`.
Subscriptions are isolated per session and cleared on close. Global observers use
`onNotification(listener)`, which returns an unsubscribe function. Custom methods
can send request-scoped notifications with `context.notify(method, params)`.
Cancellation and closed sessions suppress new delivery; started delivery retains
its failure. Stdio notifications share the bounded output queue with responses.

Modern `subscriptions/listen` requests require a request ID and a `notifications`
filter. The server acknowledges the supported subset before delivering events,
tags them with `io.modelcontextprotocol/subscriptionId`, and holds the request open
until cancellation or close. Filters select tool/prompt/resource list changes and
specific resource URIs. URI filters are snapshotted, deduplicated, and limited to
1024 absolute URIs of at most 8192 UTF-16 units each. Failed acknowledgments remove
the subscription; canceled pending acknowledgments retain request capacity until
delivery settles. Stdin EOF ends long-lived subscription requests and drains output.

Set `maxActiveRequests` to bound running requests across sessions; it is unbounded when omitted.
Concurrent requests with the same ID in one session are rejected. A
`notifications/cancelled` message aborts that request; callbacks that continue
running retain capacity until they settle.
