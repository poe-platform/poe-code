# tiny-mcp-client-rust

An independent Rust MCP client with native Node bindings. Its embedded credential
runtime shares the application's public `@poe-platform/safe-fs` peer (`^1.0.43`),
so OAuth persistence uses the same filesystem types and errors as the caller.
`tiny-stdio-mcp-server-rust` supplies its public wire types. Dependencies and the
SafeFS peer are installed automatically. This private additive package is under development.

The first checkpoint implements client JSON-RPC envelope parsing: requests,
notifications, successful/error responses and malformed-message diagnostics.
Rust preserves UTF-16 values and legacy numeric IDs, including fractional IDs.
The client parser accepts arbitrary JSON params; server admission has separate
rules. Native diagnostics use the public `McpError` class and error constants.

`JsonRpcMessageLayer` supports asynchronous legacy requests over caller-owned
streams, out-of-order responses, notifications and server callbacks. Rust owns
request IDs, exchange limits, response matching, incoming capacity and cancellation
state; Node owns timers, stream decoding and callback signals. Canceled incoming
callbacks retain their IDs and capacity until their work settles. Disposal rejects
pending requests and aborts callback signals. Modern calls validate result envelopes,
cache metadata and normative protocol fields in Rust. `input_required` results invoke
registered roots, sampling or elicitation callbacks, validate their responses, then
retry with fresh IDs and snapshotted arguments. Retry rounds and per-round inputs
are bounded, and missing capabilities or handlers reject before callbacks run.
One deadline covers wire requests, input callbacks and continuation rounds. Finite
timers above 2147483647 milliseconds are rejected. `requestTimeoutMs: Infinity`
disables the default request deadline; per-request `timeoutMs: null` or `Infinity`
is also unlimited. Explicit cancellation remains available. Unlimited defaults also disable subscription acknowledgement timers.

```ts
import { parseJsonRpcMessage } from "tiny-mcp-client-rust";
const reply = parseJsonRpcMessage('{"jsonrpc":"2.0","id":1,"result":{"ok":true}}');
if (reply.type === "response") console.log(reply.message);
```

`McpClient` discovers modern servers or initializes legacy servers, with automatic
fallback, callback-derived client capabilities, owned connection snapshots and
reconnection. It exposes tool, resource, prompt and completion calls over a
caller-provided transport. Progress callbacks follow active tool calls, and aborts
or timeouts send cancellation notifications. TypeScript contracts cover these APIs.
`listSkills`, `getSkill` and `readResourceDirectory` support the negotiated Skills
extension with the same signatures and manifest validation as the TypeScript
client. Directory reads require `directoryRead: true`. File contents still use
`readResource`; the host verifies their size, digest and frontmatter before use.
An explicit protocol version must be `2025-03-26`, `2025-06-18`, `2025-11-25`
or `2026-07-28`; a modern pin
propagates discovery failures instead of falling back to legacy initialization.
Legacy pins skip discovery and reject a different server-selected revision. HTTP
POST, GET and DELETE retain the negotiated revision, including legacy SSE endpoints.

Modern notification streams validate acknowledgement filters, correlate tagged
notifications and expose cancellation and completion. Configured list-change
callbacks automatically open a stream. Resource subscriptions use legacy requests
or modern streams; concurrent callers share setup, and subscriptions can reopen
after completion. Filters and stream counts have explicit bounds.

`createInMemoryTransportPair` connects local stream-based peers without a process.
`StdioTransport` starts an MCP process with configurable arguments, directory and
environment, tracks exit/error metadata, and terminates it on disposal. Stderr
diagnostics retain at most 65,536 UTF-16 units in the Rust core.
`defaultStdioSpawn` exposes the default Node process capability for injected spawn
hooks. `snapshotHttpTransportHeaders` creates an independent normalized header
snapshot and rejects malformed headers without exposing their contents.

`createTestPair` connects a local stream server, while `createSdkTestPair` connects
an SDK-compatible server over own message transports. Official SDK imports are
needed only by applications/tests that choose an official SDK server; this package
does not import it at runtime. Both helpers provide asynchronous cleanup.

`parseBearerWwwAuthenticateHeader` reads OAuth challenges across mixed authentication
schemes, quoted parameters and duplicate names. It preserves Unicode strings and
returns parameters without an object prototype.

`OAuthMetadataDiscovery` validates protected-resource and authorization-server
metadata, preserves exact issuer identifiers and tries the standard OAuth/OIDC
metadata fallbacks. Inject a fetch function or shared cache when needed. Its memory
cache returns independent snapshots; explicit metadata URLs bypass cached results.
`discoverOAuthMetadata` performs a one-off lookup. `fetchMcpResponse` rejects redirects.
The native artifact embeds the own OAuth and credential support without external npm runtime
dependencies. Metadata bodies have a 1 MiB limit and a 10-second candidate deadline.

`HttpTransport` connects to HTTP MCP servers with JSON or SSE responses, legacy
sessions and modern request headers. It mirrors schema-annotated tool arguments,
supports OAuth providers and isolates cancellation to each modern request. Closing
the transport aborts active fetches, cancels readers and bounds legacy session
termination to one second. Response and SSE event limits default to 16 MiB;
`maxResponseBytes: Infinity` disables those byte ceilings.
Before parsing, HTTP JSON is limited to 64 nesting levels, 100,000 tokens,
4 MiB of decoded UTF-16 strings and an 8 MiB allocation estimate, including
duplicate object keys.
Set `mode: "sse"` for legacy servers that announce a same-origin POST endpoint
on their initial GET stream. HTTP failures expose `status` and `method` through
`HttpTransportError`. OAuth retries retain the headers and token snapshot used by
each request, and cancellation aborts its authorization and metadata work.

```ts
import { HttpTransport, McpClient } from "tiny-mcp-client-rust";
const client = new McpClient({ clientInfo: { name: "my-app", version: "1" } });
await client.connect(new HttpTransport({ url: "https://example.com/mcp" }));
try {
  console.log(await client.callTool({ name: "echo", arguments: { text: "hello" } }));
} finally {
  await client.close();
}
```

Additional SDK edge checks, platform validation and performance audits are still in progress.
Keep applications on their current MCP client until conformance and
integration are complete. Existing consumers and release wiring remain unchanged.
