# MCP OAuth Client Rust

Keep a native MCP integration connected when a service requires browser authorization and expiring credentials. These private Rust bindings cover discovery, authorization, session persistence, and refresh through explicit client components.

Use them when your host needs the OAuth lifecycle around HTTP tool calls instead of implementing each exchange itself. The host still supplies its transports and interaction policy; native compatibility and availability are documented below.

```mermaid
flowchart LR
    Need["MCP service asks the client to authorize"] --> Work["Discover endpoints and<br/>establish a saved session"]
    Work --> Result["Make authenticated calls and<br/>refresh credentials"]
```

## Get started

```ts
import { generateCodeVerifier, generateCodeChallenge } from "mcp-oauth-rust";
const verifier = generateCodeVerifier();
const challenge = generateCodeChallenge(verifier);
```

```ts
import { createDefaultOAuthClientProvider } from "mcp-oauth-rust";
const provider = createDefaultOAuthClientProvider({
  client: { mode: "static", clientId: "my-client" },
  browser: {
    openBrowser: async (url) => {
      /* open your browser */
    }
  }
});
```

## Usage notes

Independent Rust MCP OAuth with native Node bindings and zero external npm runtime
dependencies. This private additive package is under development.

Token exchange and refresh validate token fields and expiry in Rust, encode OAuth
form bodies and classify protocol errors. Token helpers support public clients,
POST secrets and HTTP Basic authentication with form-encoded credentials.
Explicit public-client authentication never sends an available secret.
Successful refreshes retain the submitted refresh token when the server omits
a replacement, and use the new token when the server rotates it.
`exchangeAuthorizationCode`, `refreshAccessToken` and `revokeOAuthToken` expose
these primitives without managing persistence; revocation accepts empty successful
responses and never retries. Caller
cancellation combines with the request deadline. Scope sets reject invalid syntax,
retain case, sort and deduplicate printable ASCII tokens. Token-response scopes
must be nonempty when supplied; invalid scopes reject after expiry validation. The host adapter bounds token responses
to 1 MiB, refuses redirects and uses a 30-second request deadline. Public
`OAuthError` instances preserve protocol fields and retry/terminal classification.
Malformed non-OAuth errors retain an unknown outcome and a generic HTTP-status
message, without echoing response credentials. They are terminal below status500.

Loopback sessions use an ephemeral `127.0.0.1` port or your exact registered
HTTP redirect on `localhost`, `127.0.0.1` or `[::1]`. They support browser or pasted
callback input and caller cancellation. Callback waits default to unlimited;
set `timeoutMs` to a finite integer from 1 through 2147483647 for a deadline,
or use `Infinity` explicitly. Hosted callbacks follow the same timeout policy.
Rust enforces state/issuer binding before accepting codes
or denials and renders escaped success pages. Duplicate security parameters reject
before callback admission. Session creation captures landing-page title and body,
including hidden properties and prototype getters, before browser callbacks run.
`OAuthAuthorizationError.is(error)` recognizes owned
server denials across package copies. Closing a session disposes its
listeners and rejects pending waits; close is idempotent and code waits are single-use.

`prepareRemoteMcpAuthorization` returns a private transaction and consent URL
for host-owned durable journals; an optional state prefix retains fresh nonce
entropy. Confidential clients can prepare consent before supplying their exchange
secret; durable `beginRemoteMcpAuthorization` still requires that secret.
`beginRemoteMcpAuthorization` and `completeRemoteMcpAuthorization` support hosted
HTTPS callbacks across process restarts. A host-bound store atomically creates and
consumes authorization state and conditionally commits credentials against reset
or replacement races. Native PKCE, scope and token-exchange primitives retain the
same validation as the interactive flow; callback matching, issuer checks and
expiry checks precede persistence. Only the authorization URL and expiry leave the
begin operation; completion returns the resource identity.

`withOAuthSessionTransaction` serializes complete operations for a resource
across callers sharing a store, while other resources proceed independently.
Canceled or timed-out waiters cannot release the owner, and failures allow later
operations to continue. Cancellation settles the caller promptly while unfinished
host work keeps its lease until completion. `waitForOAuthOperation` provides the
same observation behavior for custom operations. An optional backend `withLock`
encloses the operation.
Rust owns ticket ordering and timeout admission; Node supplies promises and timers.

`fetchMcpResponse` refuses redirects, including manual 3xx responses, and cancels
unexpected redirect bodies without waiting for cancellation to finish.
Cancellation settles even when an injected host fetch ignores its signal; late
response bodies are canceled and request abort listeners are retired.
`readBoundedResponseText` enforces explicit declared and actual byte limits and
accepts `Infinity` for unlimited responses. It decodes strict
UTF-8 incrementally and releases reader locks/tracking entries on completion,
failure or abort. Length admission uses the allocation-free Rust core.

The default provider retains configured/imported token authentication methods
through code exchange and refresh. Discovery method lists are bounded and checked
before credentials are sent. Dynamic registration prefers public authentication,
then Basic, then POST when supported; explicit selections must be advertised.
Cached grants with a different explicitly selected method are rejected.
