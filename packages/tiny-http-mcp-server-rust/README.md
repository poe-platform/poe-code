# Tiny HTTP MCP Server Rust

Expose tools, prompts, and resources over Streamable HTTP. Run a standalone server, mount Express middleware, or handle requests in a Fetch host with the same MCP surface. This private Rust implementation exposes native bindings; its supported surface and host requirements are described below.

```mermaid
flowchart LR
    Input["HTTP MCP request"] --> Work["Tools, prompts, and resources in Rust"]
    Work --> Output["JSON or streamed response"]
```

## What you can do

| Capability                                             | API                                                                                |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| Node HTTP listener or existing request handler         | `listenHttp`, `handleRequest`                                                      |
| Standalone HTTP service                                | `tiny-http-mcp-server-rust`, `./cli`: `runCli`                                     |
| Tools, resources, prompts and subscriptions            | `createHttpServer` registration methods                                            |
| Shared protocol errors                                 | `ToolError` preserves codes and data when thrown by native stdio consumers         |
| JSON or SSE responses and bounded replay               | `enableJsonResponse`, stream/history limits                                        |
| OAuth bearer admission                                 | `oauth.verifier`, `requiredScopes`                                                 |
| Public JWT verification keys                           | `createJwksTokenVerifier`                                                          |
| Express adapters without an Express runtime dependency | `createExpressMiddleware`, `createExpressOAuthHandlers`                            |
| Protected-resource metadata                            | `createProtectedResourceMetadataDocument`, `createProtectedResourceMetadataRouter` |
| HTTP admission, observability and storage              | `allowedHosts`, `allowedOrigins`, `observability`, `sessionStore`                  |
| Isolated test bearer tokens                            | `./testing`: `createInMemoryTokenVerifier`                                         |
| HTTP fixtures and in-memory listeners                  | `./test-support`: `createTestMcpServer`, `installInMemoryHttp`, `nodeFetch`        |
| Standalone native-client test pairs                    | `./testing`: `createHttpTestPairWithTinyClient`                                    |
| Official SDK conformance oracle                        | `./testing`: `createHttpTestPair` (SDK as a development dependency)                |

## Get started

```ts
import { createHttpServer, defineSchema } from "tiny-http-mcp-server-rust";

const server = createHttpServer({ name: "echo", version: "1", enableJsonResponse: true });
server.tool(
  "echo",
  "Repeat a message",
  defineSchema({ message: { type: "string" } }),
  (args, context) => {
    context.signal.throwIfAborted();
    return args.message;
  }
);
const handle = await server.listenHttp({ hostname: "127.0.0.1", port: 0 });
console.log(handle.url);
// When the application shuts down:
await handle.close();
```

## Usage notes

Build an MCP service over HTTP with a native Rust protocol core. Its embedded
client credential runtime uses Safe FS, installed automatically. This private
additive rewrite supports legacy stateful
sessions and modern requests, JSON or SSE responses, resource/prompt/tool
registration, bearer authentication and Express-compatible middleware.

`createInMemoryTokenVerifier` lets tests issue opaque bearer tokens with explicit
issuer, audience, scope and expiry rules. An optional clock makes expiry
deterministic. Verification returns isolated claims through structured cloning;
custom claims cannot override the verified issuer, audience, expiry or scopes.

`./test-support` creates a fixture server with text, structured output, media,
error and large-output tools. Importing it leaves Node globals unchanged.
Call `installInMemoryHttp()` explicitly to exercise HTTP listeners without sockets;
`nodeFetch` preserves streamed responses and propagates cancellation to the server.
Unregistered hosts use the built-in HTTP/HTTPS client.
