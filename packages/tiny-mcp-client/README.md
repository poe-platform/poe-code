# tiny-mcp-client

`tiny-mcp-client` is a lightweight Model Context Protocol client used by tests, fixtures, and package integrations. It supports stdio transports, Streamable HTTP and legacy HTTP/SSE transports, in-memory test pairs, JSON-RPC helpers, and OAuth metadata discovery for OAuth-protected MCP HTTP servers.

## Usage

```ts
import { HttpTransport, McpClient } from "tiny-mcp-client";

const client = new McpClient({
  clientInfo: { name: "demo", version: "0.1.0" }
});

await client.connect(new HttpTransport({ url: "http://127.0.0.1:3000/mcp" }));
const tools = await client.listTools();
console.log(tools);
const result = await client.callTool({
  name: "search",
  arguments: { query: "typed outputs" }
});
console.log(result.structuredContent);
await client.close();
```

Omit `protocolVersion` for automatic modern discovery and legacy negotiation.
Set it to `"2025-03-26"`, `"2025-06-18"`, `"2025-11-25"` or `"2026-07-28"`
to pin a protocol. `McpProtocolVersion` and the immutable
`MCP_PROTOCOL_VERSIONS` list expose these supported revisions. A modern pin
rejects failed or timed-out discovery without sending legacy initialization.
Legacy pins skip modern discovery and require the selected revision to match.
Automatic legacy negotiation still offers `2025-03-26` and accepts any supported
legacy revision selected by the server. Subsequent HTTP POST, GET and DELETE
requests use that selected revision, including endpoints without session IDs.
Unsupported pins fail before connection setup.

`Tool` includes MCP `outputSchema` when a server advertises typed tool output.
`CallToolResult.structuredContent` preserves modern JSON values; legacy servers
require an object. Complete `content[]` blocks remain available in either case.
`callTool` captures its signal and progress token when called. Later edits to
the options object cannot leave a finished call's progress token active; progress
notifications remain available while that call is pending.

`listSkills({ cursor? })` and `getSkill({ uri })` return the Skills extension's
frontmatter and file manifests. `readResourceDirectory({ uri, cursor? })` lists
direct children when the server advertises `directoryRead`. These methods require
the server's `io.modelcontextprotocol/skills` capability and validate manifests,
requested URIs and modern cache metadata. Read file bytes with `readResource`;
the host verifies their digest, size and frontmatter before loading a skill.

Set `requestTimeoutMs` on `McpClient` or `timeoutMs` on individual requests.
Use `Infinity` to disable a deadline while retaining caller cancellation.
`requestTimeoutMs: Infinity` also disables subscription acknowledgement deadlines.
Finite numeric deadlines must be nonnegative and no greater than
2,147,483,647 ms; oversized values fail before a request is sent. Individual
JSON-RPC requests also accept `timeoutMs: null` to disable their timer.
The deadline covers the complete request, including modern input callbacks and
continuation rounds. On expiry, callback signals abort and late input cannot
submit another round. Successful requests, cancellation and disposal clear the
timer; a timeout releases request capacity so later operations can proceed.

## Transports

The `workerd` and `browser` exports provide HTTP transport without Node built-ins or polyfills. Supply authenticated `fetch` or a host-owned OAuth provider. `StdioTransport` can use an explicitly supplied `spawn` adapter on portable hosts; its default process launcher remains Node-only.

| Transport                       | Description                                                                                                 |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `StdioTransport`                | Spawns an MCP server process and communicates over stdio.                                                   |
| `HttpTransport`                 | Connects to Streamable HTTP endpoints, or legacy HTTP/SSE with `mode: "sse"`. |
| `createInMemoryTransportPair()` | Creates paired streams for in-process tests.                                                                |

Legacy SSE mode opens a GET stream and posts messages to the endpoint announced
by the server. Announced endpoints must remain on the original origin without
embedded credentials or fragments; endpoint changes close the connection.
Empty fragment delimiters are rejected too; escaped hashes in an endpoint path
or query remain literal data.
Both transports accept the same headers, OAuth provider and response limits.
The original HTTP transport target must be an absolute HTTP/HTTPS URL without
credentials or a fragment, including an empty trailing `#`. Invalid targets fail
before OAuth provider construction or clock reads. Empty queries and escaped
path/query delimiters remain valid; accepted target strings keep their spelling.

Static HTTP headers are copied and validated when the transport is constructed,
before OAuth callbacks run. Invalid headers fail without reflecting their values.
Use `snapshotHttpTransportHeaders(headers)` to apply the same ownership and safe
validation when preparing a registry before constructing transports.
`maxResponseBytes` bounds a complete JSON body or each SSE event (default 16 MiB);
explicit `Infinity` removes the byte budget.
Before deserialization, HTTP JSON-RPC messages also have fixed per-message limits:
100,000 nodes (including keys), 64 container levels, 4 MiB of decoded UTF-16
strings, and an 8 MiB allocation estimate (128 bytes per node plus string storage).
The first limit reached rejects the reply. These conservative admission limits
protect Worker hosts from compact object amplification; they are not exact heap
measurements. Increasing the byte limit does not increase the structural limits.
Receive streams may carry many bounded events and keepalive comments; the limit
does not cap their lifetime bytes. Use request deadlines and cancellation to
bound pending operations.
Receive reconnections retain the last completed event ID through events and
keepalives without IDs. An explicit empty `id:` clears the resume header,
including any initially configured value.
Unicode event IDs use UTF-8 bytes in `Last-Event-ID` headers.
HTTP failures expose `HttpTransportError.status` and `.method`, so callers can
make transport decisions without parsing error messages. Legacy HTTP/SSE
`connect()` also waits for the initialized notification POST to complete before
reporting ready. Completion failures reject the connection and expose
`rpcMethod: "notifications/initialized"`; they are not setup transport mismatches.

When automatic protocol discovery falls back to legacy initialization, the transport
aborts superseded discovery requests. Late probe responses or failures cannot
terminate the active legacy request, even when a custom fetch ignores abort.

`HttpTransport.closeReason` resolves with the original failure as disposal begins.
Client requests retain that reason even if session deletion is slow or fails.
Await `transport.closed` to finish cleanup; its reason reports a deletion failure
when cleanup fails, otherwise the original reason. Custom transports can expose
the same optional `closeReason` promise when closing requires asynchronous work.

## OAuth HTTP support

`HttpTransport` accepts `oauth` options from `mcp-oauth`. On HTTP 401, the transport calls the OAuth provider before fetching metadata. Custom providers can reject the presented token and return `{ action: "fail" }` without discovery or request replay. The handler receives a memoized `discover()` callback for validated protected-resource and authorization-server metadata when recovery needs it. The built-in provider invokes this callback and requests a retry when credentials are available.

```ts
import { HttpTransport } from "tiny-mcp-client";

const transport = new HttpTransport({
  url: "https://mcp.example.com/mcp",
  oauth: {
    client: {
      mode: "dynamic",
      metadata: {
        clientName: "tiny-client"
      }
    },
    browser: {
      openBrowser: async (url) => {
        console.log(`Open ${url}`);
      }
    }
  }
});
```

You can also call `discoverOAuthMetadata(resourceUrl, options)` directly, or instantiate `OAuthMetadataDiscovery` with a custom `fetch` implementation and shared cache. An explicit `resourceMetadataUrl` requires fresh network discovery without reading either cache; validated results still populate both caches. Lookup options accept `expectedIssuer` to select only that exact advertised issuer before any authorization-server probes (duplicates are probed once; an absent issuer fails). Cached results must match the pin. Omit it to retain multi-server discovery. Lookup options accept `signal`; cancellation stops metadata fetches and body reads without trying another discovery candidate. It also settles while shared-cache reads, writes or eviction wait. Host cache work may finish afterward; its late rejection remains observed, and canceled discovery does not start another candidate.
Resource/issuer binding mismatches and exhausted authorization-server discovery
expose `OAuthMetadataError.phase` while retaining complete SDK messages.
Metadata HTTP failures also expose their numeric `status`. `category` distinguishes
`validation`, `json`, `http` and `network`; `reason` provides stable codes:
`issuer-mismatch`, `pkce-unsupported`, `response-type-unsupported`,
`invalid-endpoint`, `invalid-metadata`, `invalid-json`, `http-error`, `network-error`.
Exhausted fallback exposes ordered `failures` containing only phase, category,
reason and optional status. The first validation defect takes precedence over
transport failures; otherwise the first failure supplies the top-level fields.
Successful fallback still wins. Caller cancellation throws the original signal
reason; discovery deadlines are network failures. These fields contain no provider
response contents or URLs; SDK error messages remain private diagnostics.
Advertised resource identities reject named and empty fragments before issuer
discovery; malformed shared-cache identities are evicted. Resource queries and
percent-escaped hash data remain part of the exact resource identity.
Discovery lookup, metadata and endpoint URLs reject empty fragments too.
Issuer identifiers reject named or empty query/fragment components; escaped
delimiters in their paths remain valid. Original lookup fragments fail before
cache access, and cached metadata locations with empty fragments are evicted.
Rejected metadata bodies start cleanup without delaying failure or caller
cancellation. Host cleanup may finish later; its rejection remains observed.
`OAuthMetadataError.is(value)` recognizes separately bundled native copies.
Bearer challenges with repeated case-insensitive parameters fail before OAuth
recovery, including identical repeats. Their rejected response bodies are released
without reflecting parameter values in the diagnostic.

OAuth provider inputs receive the originating request's `signal`, covering header authorization and unauthorized handling. Modern request cancellation stops its OAuth work while leaving other requests usable; transport disposal cancels all pending OAuth operations. The default provider propagates this signal to callback, registration and token work. Custom providers must observe it for their own operations.

## Testing helpers

- `createTestPair()` and `createSdkTestPair()` create paired client/server fixtures.
- `createInMemoryTransportPair()` is useful for fast unit tests without opening sockets or spawning processes.
- JSON-RPC error constants are exported for assertions: `ERROR_PARSE`, `ERROR_INVALID_REQUEST`, `ERROR_METHOD_NOT_FOUND`, `ERROR_INVALID_PARAMS`, and `ERROR_INTERNAL`.

## Configuration Options

### `McpClientOptions`

| Option                                                     | Type                                | Description                                      |
| ---------------------------------------------------------- | ----------------------------------- | ------------------------------------------------ |
| `clientInfo`                                               | `{ name: string; version: string }` | Required client identity sent during initialize. |
| `capabilities`                                             | `ClientCapabilities`                | Optional MCP client capabilities.                |
| `onToolsChanged`, `onResourcesChanged`, `onPromptsChanged` | callbacks                           | Optional notification handlers.                  |
| `onResourceUpdated`, `onLog`, `onProgress`                 | callbacks                           | Optional resource/log/progress handlers.         |
| `onSamplingRequest`, `onRootsList`                         | callbacks                           | Optional server-to-client request handlers.      |

### `HttpTransportOptions`

| Option                | Type                                  | Description                           |
| --------------------- | ------------------------------------- | ------------------------------------- |
| `url`                 | `string`                              | MCP HTTP endpoint URL.                |
| `headers`             | `HeadersInit`                         | Static headers added to requests.     |
| `fetch`               | `(input, init?) => Promise<Response>` | Custom fetch implementation.          |
| `oauth`               | `OAuthClientProviderOptions`          | Enables OAuth authorization handling. |
| `oauthDiscoveryCache` | `OAuthDiscoveryCache`                 | Optional shared metadata cache.       |
| `maxResponseBytes`     | `number`                              | Maximum JSON/error body or retained SSE event bytes; defaults to 16 MiB and accepts a positive safe integer or `Infinity`. |

### `StdioTransportOptions`

| Option    | Type                | Description                      |
| --------- | ------------------- | -------------------------------- |
| `command` | `string`            | Server executable.               |
| `args`    | `string[]`          | Server args.                     |
| `cwd`     | `string`            | Server working directory.        |
| `env`     | `NodeJS.ProcessEnv` | Server environment.              |
| `spawn`   | `StdioSpawn`        | Custom spawn function for tests. |

## Environment Variables

This package does not expose public environment variables. Pass process environment explicitly through `StdioTransportOptions.env` when a spawned MCP server needs it.
