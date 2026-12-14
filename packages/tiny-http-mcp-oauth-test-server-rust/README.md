# OAuth MCP Test Server Rust

Reproduce an MCP login problem with endpoints you control. This private Rust-backed fixture starts an HTTP tool service and authorization server together, letting a client exercise discovery, consent, refresh, and revocation against a known setup.

Use it when testing the complete protected-tool connection rather than isolated token parsing. Direct credential helpers and controllable listener lifetimes make the desired test state accessible without a live account.

```mermaid
flowchart LR
    Need["MCP client whose login<br/>behavior needs checking"] --> Work["Connect to controllable local<br/>auth and tool endpoints"]
    Work --> Result["Verify authorization and the<br/>authenticated tool call"]
```

## What you can do

| Capability                                      | API                                   |
| ----------------------------------------------- | ------------------------------------- |
| Discover the resource and embedded issuer       | `prmUrl`, `oauth.issuer`              |
| Exercise DCR, consent, PKCE and refresh         | Embedded OAuth endpoints              |
| Issue and revoke direct test credentials        | `oauth.issueTokenFor`, `oauth.revoke` |
| Require scopes and resource-bound audiences     | `scopes`, `resource`                  |
| Call echo, reverse, uppercase and fixture tools | MCP endpoint                          |
| Start, close and reopen listeners               | `listen`, `close`                     |

## Get started

```typescript
import { createMcpOAuthTestServer } from "tiny-http-mcp-oauth-test-server-rust";

const server = createMcpOAuthTestServer({
  autoApprove: true,
  scopes: ["mcp.read"]
});
const handle = await server.listen();
const token = await handle.oauth.issueTokenFor({
  clientId: "test-client",
  resource: handle.resource,
  scopes: ["mcp.read"]
});
console.log(handle.mcpUrl, handle.prmUrl, token);
await handle.close();
```

The embedded client credential runtime uses SafeFS, installed automatically.

## Usage notes

Set `mcpPath`, `issuer`, `resource`, `ttlSeconds` or `staticClients` to cover
specific client configurations. The default route is `/mcp`, scope `mcp.read`
and credential lifetime 60 seconds. A configured issuer must use HTTP and a
non-root path such as `/oauth`, with no query or fragment. The embedded listeners
must use different host/port pairs. Listener startup rejects overlaps, retries
up to ten ephemeral-port collisions and reports failed rollback. Shutdown can
be retried after a listener close failure; stale handles leave later listeners
available.

This is an additive private package. Existing applications retain their imports.
SDK/client comparisons and real HTTP workers pass for the implemented surfaces;
malformed/getter, cross-platform and aggregate acceptance remain unfinished.
Performance measurements cover a bounded listener/token workload and do not
establish a general speed or memory improvement.
