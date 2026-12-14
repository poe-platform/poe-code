# MCP OAuth Server Rust

Add an OAuth authorization server to an MCP application. Register public clients, require PKCE, issue audience-bound access tokens, and rotate refresh tokens using storage and consent flows owned by your application. This private Rust implementation exposes native bindings; its supported surface and host requirements are described below.

```mermaid
flowchart LR
    Input["Client and user consent"] --> Work["PKCE authorization exchange in Rust"]
    Work --> Output["Access and refresh tokens"]
```

## What you can do

| Endpoint                                  | Purpose                                   |
| ----------------------------------------- | ----------------------------------------- |
| `/.well-known/oauth-authorization-server` | Authorization metadata                    |
| `/.well-known/jwks.json`                  | Public verification keys                  |
| `/register`                               | Public client registration                |
| `/authorize`                              | Authorization-code consent with S256 PKCE |
| `/token`                                  | Code exchange and refresh-token rotation  |
| `/revoke`                                 | Token and associated grant revocation     |

## Get started

```ts
import {
  createInMemoryAuthorizationServerStore,
  createAuthorizationInteractionSecurity,
  verifyAuthorizationInteractionCsrf
} from "mcp-oauth-server-rust";

const store = createInMemoryAuthorizationServerStore();
const security = createAuthorizationInteractionSecurity();
const accepted = verifyAuthorizationInteractionCsrf({
  cookieHeader: "__Host-mcp_oauth_csrf=opaque-token",
  submittedToken: "opaque-token"
});
```

```ts
import { generateKeyPairSync } from "node:crypto";
import { createOAuthAuthorizationServer } from "mcp-oauth-server-rust";

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const server = createOAuthAuthorizationServer({
  issuer: "https://auth.example",
  resources: ["https://api.example/mcp"],
  scopesSupported: ["read"],
  signingKey: {
    algorithm: "ES256",
    keyId: "current",
    privateKey,
    publicJwk: publicKey.export({ format: "jwk" })
  },
  store,
  interaction: {
    start: ({ transaction }) => new Response(`Consent for ${transaction.clientId}`)
  }
});
const response = await server.handle(request);
// After authenticating the user and validating consent/CSRF:
const result = await server.completeAuthorization({ transactionId, subject: userId });
```

## Usage notes

Rust MCP authorization server with native Node bindings and zero npm runtime
dependencies. Register public clients, request consent, issue ES256 or RS256 access
tokens, rotate refresh tokens, revoke grants and verify resource-bound credentials.
This private package is an additive alternative to `mcp-oauth-server`.

CSRF helpers produce host-bound HttpOnly, Secure, SameSite=Lax cookies and compare
submitted UTF-8 token bytes using the platform's timing-safe primitive.

Rust owns request admission, protocol errors, PKCE hashing, token plans and JWT claim
policy. Node built-ins supply HTTP objects, URL parsing, storage callbacks and
cryptographic signing/verification. Request bodies have configured byte limits;
cancellation releases readers without waiting for a stalled underlying cancel.
