# Tiny OAuth Test Server Rust

Create the token and consent conditions needed to test a native-backed OAuth integration. This private fixture supplies local authorization endpoints, signed credentials, refresh rotation, and revocation with controllable decisions.

Use it to reproduce expiry, replay, or denied-consent behavior without waiting for a live provider to enter that state. Its direct token helper also supplies a known credential when the test starts after login.

```mermaid
flowchart LR
    Need["Test needs a specific authorization state"] --> Work["Configure local consent and<br/>credential behavior"]
    Work --> Result["Assert the client handles that<br/>state correctly"]
```

## What you can do

| Capability                                       | API or endpoint                          |
| ------------------------------------------------ | ---------------------------------------- |
| Discover issuer endpoints and signing keys       | OAuth metadata, JWKS                     |
| Register public clients and require PKCE         | `/register`, `/authorize`, `/token`      |
| Rotate refresh tokens and reject grant replay    | `/token`                                 |
| Show consent or approve the next request         | `setNextAuthorization`                   |
| Issue signed ES256 or RS256 test credentials     | `issueTokenFor`, `/testing/issue-token`  |
| Revoke credentials and inspect sanitized traffic | `revoke`, `isTokenRevoked`, `requestLog` |
| Bind an ephemeral local listener and close it    | `listen`                                 |

## Get started

```typescript
import { createOAuthTestServer } from "tiny-oauth-test-server-rust";

const oauth = createOAuthTestServer({
  signingKeySeed: "repeatable-test-key",
  defaultAuthorization: { autoApprove: true }
});
const listener = await oauth.listen();
const token = await oauth.issueTokenFor({
  clientId: "test-client",
  resource: "https://resource.example/mcp",
  scopes: ["read"]
});
console.log(oauth.issuer, token);
await listener.close();
```

## Usage notes

Tokens default to 60 seconds. Dynamic registration requires loopback HTTP redirect
URIs; authorization allows port-only variance against registered redirects, while
code exchange requires the exact authorized redirect. Codes expire after 300
seconds, refresh tokens after 3600 seconds. Both are consumed once. Reused PKCE
verifiers are rejected, and verifiers/refresh tokens are redacted from form logs.
RSA signing requires at least 2048 bits. Deterministic EC seeds are for fixtures.

Rust owns validation, grant/revocation state, listener admission, token/response
plans, endpoint paths, consent rendering, redaction and CLI values/output. Builtin
Node HTTP, URL, entropy, key and asynchronous signing primitives provide transport.
The core uses std and own repository JSON/SHA crates; one napi-rs addon is bundled.
No TypeScript implementation or runtime SDK executes as a fallback. Existing
applications retain their original imports; this is an additive private package.
