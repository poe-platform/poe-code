# Tiny HTTP MCP Server

Make application functions available to MCP clients over HTTP without building the protocol server around them. Register tools, resources, and prompts, then choose a standalone listener, Express middleware, or a supported Fetch host.

Use it when an integration must be reachable as a service instead of a subprocess attached to one client. The same registrations can serve the selected HTTP host, with explicit authentication and session configuration.

```mermaid
flowchart LR
    Need["MCP client connects to your service"] --> Work["Discover and invoke registered<br/>application tools"]
    Work --> Result["Receive structured results or<br/>streamed updates"]
```

## Install

Node.js 20+ is required.

```sh
npm install tiny-http-mcp-server
```

If you want to mount it in Express:

```sh
npm install tiny-http-mcp-server express
```

If you want to use the testing helpers with the official MCP SDK:

```sh
npm install -D @modelcontextprotocol/sdk
```

## Quick Start: Standalone Server

### Programmatic

```ts
import { createHttpServer, defineSchema } from "tiny-http-mcp-server";

const schema = defineSchema({
  text: { type: "string", description: "Text to reverse" }
});

const server = createHttpServer({
  name: "my-http-server",
  version: "1.0.0"
}).tool("reverse", "Reverse a string", schema, ({ text }) => {
  return text.split("").reverse().join("");
});

const handle = await server.listenHttp({
  port: 3000,
  hostname: "127.0.0.1",
  path: "/mcp"
});

console.log(handle.url);

process.on("SIGINT", () => {
  void handle.close();
});
```

`listenHttp()` starts a Node HTTP server and returns a handle with:

- `url`: full MCP endpoint URL
- `port`: resolved TCP port
- `close()`: graceful shutdown for the HTTP listener and transport
- `closeAllConnections()`: force-close remaining HTTP connections after a shutdown grace period

By default, programmatic `listenHttp()` uses:

- `port: 0`
- `hostname: "127.0.0.1"`
- `path: "/mcp"`

`path` is normalized, so `"mcp"` and `"/mcp"` serve the same endpoint.

The same `.tool()` and `.registerTool()` APIs accept Toolcraft schemas and
Zod 4.5.4 schemas directly through Standard Schema and Standard JSON Schema.
No adapter or Zod dependency is added by this package. Handlers receive inferred,
parsed arguments with defaults and transforms applied; asynchronous refinements
are awaited. This also works with `createFetchServer` from
`tiny-http-mcp-server/fetch`.

### CLI

The package ships a `tiny-http-mcp-server` binary:

```sh
npx tiny-http-mcp-server --port 3000
```

It prints the listening URL to stdout and stays alive until it receives `SIGINT` or `SIGTERM`.

The CLI starts a minimal HTTP MCP server with the package name/version and no custom tools. It is useful for smoke tests, transport debugging, and verifying client behavior.

## Quick Start: Express Middleware Mount

```ts
import express from "express";
import { createExpressMiddleware, createHttpServer, defineSchema } from "tiny-http-mcp-server";

const app = express();

const server = createHttpServer({
  name: "express-mcp-server",
  version: "1.0.0"
}).tool("echo", "Echo text", defineSchema({ text: { type: "string" } }), ({ text }) => text);

app.use("/mcp", createExpressMiddleware(server));

app.listen(3000, "127.0.0.1");
```

`createExpressMiddleware(server)` returns an Express `RequestHandler` that forwards MCP HTTP traffic to `server.handleRequest(req, res)`.

Do not mount `express.json()` or another body parser before the MCP middleware. The transport reads the raw request stream so it can enforce `maxRequestBytes` and return JSON-RPC parse error `-32700`. Any body parser mounted first takes over request-size limits and parse-error semantics; for example, Express defaults to a 100 KB JSON limit and returns its own HTML errors.

Use this when you want to:

- Reuse an existing Express app
- Put auth middleware in front of the MCP endpoint
- Mount MCP on a custom subpath like `/api/v1/mcp`

## OAuth Protected Resource

To publish RFC 9728 protected-resource metadata and require a Bearer header on MCP requests, pass `oauth` to `createHttpServer()`:

```ts
import express from "express";
import {
  createHttpServer,
  createExpressOAuthHandlers,
  createJwksTokenVerifier
} from "tiny-http-mcp-server";

const app = express();

const oauth = {
  resource: "https://example.com/mcp",
  authorizationServers: ["https://auth.example.com"],
  bearerMethodsSupported: ["header"],
  scopesSupported: ["mcp.read", "mcp.write"],
  requiredScopes: ["mcp.read"],
  verifier: createJwksTokenVerifier({
    jwksUrl: "https://auth.example.com/.well-known/jwks.json",
    requireAccessTokenType: true
  })
};

const server = createHttpServer({
  name: "oauth-server",
  version: "1.0.0",
  oauth
});

const { metadataMiddleware, mcpMiddleware } = createExpressOAuthHandlers({
  path: "/mcp",
  server,
  oauth
});

app.use(metadataMiddleware);
app.use("/mcp", mcpMiddleware);

app.listen(3000, "127.0.0.1");
```

`oauth` currently supports:

- `resource`: canonical protected resource URI published in the metadata document
- `authorizationServers`: authorization server issuer URLs published as `authorization_servers`
- `requiredScopes`: optional scopes enforced on MCP requests
- `bearerMethodsSupported`: optional values published as `bearer_methods_supported`
- `scopesSupported`: optional values published as `scopes_supported`
- `verifier`: `TokenVerifier` implementation used to validate bearer tokens

For JWT bearer tokens signed by an authorization server JWKS endpoint, use the exported `createJwksTokenVerifier()` helper:

```ts
const verifier = createJwksTokenVerifier({
  jwksUrl: "https://auth.example.com/.well-known/jwks.json",
  jwksFetchTimeoutMs: 5000,
  jwksRefreshCooldownMs: 30000,
  requireAccessTokenType: true
});
```

| Option                   | Type                | Default        | Description                                                                              |
| ------------------------ | ------------------- | -------------- | ---------------------------------------------------------------------------------------- |
| `jwksUrl`                | `string \| URL`     | none           | Authorization server JWKS endpoint.                                                      |
| `clockSkewSeconds`       | `number`            | `30`           | Allowed JWT time-claim clock skew.                                                       |
| `allowedAlgorithms`      | `readonly string[]` | asymmetric set | Allowed JWT signature algorithms.                                                        |
| `jwksCacheTtlMs`         | `number`            | `300000`       | Successful JWKS cache lifetime.                                                          |
| `jwksFetchTimeoutMs`     | `number`            | `5000`         | Timeout for each JWKS HTTP fetch.                                                        |
| `jwksRefreshCooldownMs`  | `number`            | `30000`        | Minimum interval between forced refreshes after an unknown key id.                       |
| `allowInsecureJwks`      | `boolean`           | `false`        | Permit non-HTTPS JWKS URLs. Loopback HTTP URLs are allowed without enabling this option. |
| `requireAccessTokenType` | `boolean`           | `false`        | Require the JWT `typ` protected header to be `at+jwt`.                                   |
| `fetch`                  | `typeof fetch`      | global `fetch` | Custom fetch implementation.                                                             |

```json
{
  "resource": "https://example.com/mcp",
  "authorization_servers": ["https://auth.example.com"],
  "bearer_methods_supported": ["header"],
  "scopes_supported": ["mcp.read", "mcp.write"]
}
```

## Stateless Mode

By default, the transport creates MCP sessions and uses the `Mcp-Session-Id` header for follow-up `POST`, `GET`, and `DELETE` requests.

To disable sessions entirely, set `sessionIdGenerator` to `undefined`:

```ts
const server = createHttpServer({
  name: "stateless-server",
  version: "1.0.0",
  sessionIdGenerator: undefined
});
```

In stateless mode:

- `POST` requests work without `Mcp-Session-Id`
- Responses do not include `Mcp-Session-Id`
- `GET` returns `405`
- `DELETE` returns `405`

CLI equivalent:

```sh
npx tiny-http-mcp-server --stateless
```

## Cloudflare Workers and Fetch hosts

Use the additive `tiny-http-mcp-server/fetch` entry point for a stateless
`Request` → `Response` handler. It shares the typed tool registry and protocol
engine with the Node server, without importing Node HTTP, stdio, or OAuth
modules. Existing `createHttpServer` integrations are unchanged.

```ts
import { createFetchServer, defineSchema } from "tiny-http-mcp-server/fetch";

const mcp = createFetchServer<{ userId: string }>({
  name: "images",
  version: "1.0.0",
  maxRequestBytes: 128 * 1024,
  maxResponseBytes: 512 * 1024,
  maxConcurrentToolCalls: 4,
  maxQueuedToolCalls: 0
}).tool("whoami", "Identify the caller", defineSchema({}), (_, { context }) => context.userId);

export default {
  async fetch(request: Request, env: Env) {
    // Verify the key with your existing authentication system on EVERY request.
    const user = await authenticateApiKey(request, env);
    if (!user) return new Response("Unauthorized", { status: 401 });
    return mcp.fetch(request, { userId: user.id });
  }
};
```

Authentication and URL routing belong to your host. The second `fetch` argument
is trusted local state; JSON-RPC parameters and `_meta` cannot override it.
Tool handlers also receive `request` and a cancellation `signal`. Use that signal
for downstream work; aborted requests must not keep consuming resources.

The Fetch transport returns JSON for POST, acknowledges notifications with 202,
and returns 405 with `Allow: POST` for GET/DELETE and other methods. It creates no
sessions and rejects batch requests before executing any member. Clients must
send `Content-Type: application/json` and accept both `application/json` and
`text/event-stream`. Origins are rejected unless explicitly listed in
`allowedOrigins`; the host owns CORS preflight/response headers. Thrown handler
exceptions are sanitized; return an explicit MCP `isError` result for an error
message intended for callers.

`.tool(...)` and `.registerTool(...)` support the same typed schemas, structured
outputs, and content results as the Node API. Request and response bytes are
unlimited unless `maxRequestBytes` or `maxResponseBytes` is supplied. Tool
concurrency, queue bounds, active request limits, and tool timeouts use the shared
server options. Stateless Fetch does not support
subscriptions or server-initiated notification streams.

## Production Deployment

The Node HTTP API has no request/response byte, SSE buffer byte, tool concurrency,
tool queue, active-request, batch-size, or tool execution time limit unless the
caller supplies the corresponding option: `maxRequestBytes`, `maxResponseBytes`,
`maxStreamBufferBytes`, `maxConcurrentToolCalls`, `maxQueuedToolCalls`,
`maxActiveRequests`, `maxBatchSize`, or `toolCallTimeoutMs`. Numeric limits remain
opt-in; `maxQueuedToolCalls: 0` disables waiting for tool capacity. Session limits
and Node HTTP connection timers have separate defaults.

Prefer the standalone `listenHttp()` server behind a TLS-terminating reverse proxy such as nginx or an AWS Application Load Balancer. Reserve the Express adapter for embedding MCP into an existing Express application; it adds middleware-ordering concerns without replacing the transport's production controls.

Production checklist:

- Set `allowedHosts` to the public MCP hostname, such as `mcp.example.com`. The loopback-only default intentionally returns `403` for public hostnames.
- When TLS terminates at the proxy, set `trustedProxy: true` and have the proxy replace `X-Forwarded-Proto` and `X-Forwarded-Host`. Only trust these headers when requests can reach the server exclusively through that proxy.
- Set `allowedOrigins` only when browser-based clients need CORS. Non-browser MCP clients do not require it.
- Apply explicit limits for the workload: `maxRequestBytes` around 1-4 MiB, `maxBatchSize` around `16`, plus bounded `maxSessions`, `sessionTtlMs` around 15 minutes, `maxConcurrentToolCalls`, and `toolCallTimeoutMs`.
- Configure `requestTimeoutMs`, `headersTimeoutMs`, and `keepAliveTimeoutMs` deliberately. Keep Node timeouts that can end proxied work above the proxy idle timeout so the proxy owns idle connection cleanup.
- Keep `maxStreamsPerSession` at its default of `1` unless clients genuinely need parallel GET SSE streams. Bound slow consumers with `maxStreamBufferBytes` and the replay window with `maxSseEventHistory`.
- Configure graceful shutdown. The CLI defaults `--shutdown-grace-ms` to 10 seconds. Programmatic deployments should start `handle.close()`, then call `handle.closeAllConnections()` only if their own grace deadline expires first.
- Use OAuth with `createJwksTokenVerifier()` for JWT access tokens, or a custom `TokenVerifier` for opaque tokens. Leave `allowInsecureJwks` disabled outside local development and consider `requireAccessTokenType: true` when the issuer emits RFC 9068 access-token JWTs.
- Put request-rate and connection-rate limits at the reverse proxy, before requests consume Node streams, sessions, or tool-call capacity.

For nginx, disable response buffering for SSE, use HTTP/1.1 to the upstream, and keep `proxy_read_timeout` greater than `sseKeepAliveMs`:

```nginx
location /mcp {
  proxy_pass http://127.0.0.1:3000;
  proxy_http_version 1.1;
  proxy_buffering off;
  proxy_read_timeout 75s; # greater than the default 30s sseKeepAliveMs
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-Host $host;
  proxy_set_header X-Forwarded-Proto $scheme;
}
```

Wire `observability.onEvent` to structured logs or metrics. This console recipe can be replaced directly with `logger.info(event, "mcp.http")` for pino:

```ts
const server = createHttpServer({
  name: "production-server",
  version: "1.0.0",
  observability: {
    onEvent(event) {
      console.info(JSON.stringify({ component: "mcp.http", ...event }));
    }
  }
});
```

### Multiple Instances and Sticky Routing

A custom `sessionStore` can preserve the session record so an instance can reconstruct session lifecycle state, including the `authSubject` used to bind an OAuth session to its verified identity. It does not make the HTTP transport distributed: active SSE streams and `Last-Event-ID` replay history remain in memory on the instance that created them.

Horizontal scaling therefore requires sticky routing by `Mcp-Session-Id` so every request for a session reaches the same instance. Restarting or rerouting an instance loses its live streams and replay history even when the session record survives. `maxSseEventHistory` bounds how many instance-local events can be replayed; it is not a shared event log.

## License

MIT
