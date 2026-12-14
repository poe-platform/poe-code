# MCP OAuth Client

Connect an MCP client to services that require a browser login, then keep that connection usable as tokens expire. MCP OAuth handles endpoint discovery, authorization, credential persistence, and refresh through components your host can compose.

Use it when a tool connection must survive beyond one request or resume after user consent arrives. Your application owns the browser interaction and storage policy instead of spreading OAuth state handling across individual tool calls.

```mermaid
flowchart LR
    Need["Protected tool service<br/>requires authorization"] --> Work["Complete login and persist the session"]
    Work --> Result["Reuse the connection and<br/>refresh expiring credentials"]
```

## Usage

```ts
import {
  createAuthStoreSessionStore,
  createDefaultOAuthClientProvider,
  createJwksTokenVerifier
} from "mcp-oauth";

const provider = createDefaultOAuthClientProvider({
  client: { mode: "dynamic" },
  browser: { openBrowser: async (url) => console.log(url) },
  sessionStore: createAuthStoreSessionStore({ serviceName: "mcp-client" })
});

const verifier = createJwksTokenVerifier({
  jwksUrl: "https://example.com/.well-known/jwks.json"
});
```

## API

`OAuthError.is(value)` recognizes native token/challenge failures across separately
bundled package copies while preserving the SDK diagnostic fields. Error names
alone do not establish either native error type.

- `createDefaultOAuthClientProvider(options)`: default MCP OAuth client provider with dynamic or static client registration.
- `createOAuthClientProvider(options)`: lower-level provider constructor.
- `createAuthStoreSessionStore(options)`: persisted OAuth session store backed by `auth-store`.
- `createLoopbackAuthorizationSession(options)`: local callback server for browser authorization.
- `OAuthAuthorizationError`: a callback denial with its original `error`, `errorDescription` and message for host observers. Use `OAuthAuthorizationError.is(value)` to recognize errors across separately bundled package copies.
- `generateCodeVerifier()` and `generateCodeChallenge(...)`: PKCE helpers.
- `normalizeStoredOAuthClient(value)`: normalize a saved client identity, full registration and ownership marker.
- `normalizeOAuthScope(value)`: validate scope syntax and normalize its case-sensitive set.
- `waitForOAuthOperation(promise, signal?)`: settle the caller on cancellation while continuing to observe host completion.
- `canonicalizeResourceIndicator(value)`: resource indicator canonicalization.
- `createJwksTokenVerifier(options)`: JWKS-backed access-token verifier for MCP servers.
- `OAuthError`: OAuth HTTP error type with status, retryability and known-outcome fields.

## Resumable server authorization

`beginRemoteMcpAuthorization` and `completeRemoteMcpAuthorization` are available
in both Node and Worker exports, and through the `safe-bash-command-mcp` workspace.
They use Web Crypto and host storage, with no filesystem, listener, browser opener
or pending callback promise. Supply a statically registered client and trusted
discovery. See [MCP command integration](../safe-bash-command-mcp/README.md)
for host requirements.

Hosts with an existing durable issuance journal can use
`prepareRemoteMcpAuthorization` to obtain `{ authorizationUrl, transaction }`
without persisting or exchanging. Store the sensitive transaction before
exposing the URL. Optional `statePrefix` (at most 32 ASCII letters, digits,
underscores or hyphens) adds a routing hint to a fresh 256-bit nonce; it never
identifies or authorizes the caller. `beginRemoteMcpAuthorization` uses the same
preparation before calling `store.create`.

`registerOAuthClient`, `exchangeAuthorizationCode`, `refreshAccessToken`,
`revokeOAuthToken`, and `discoverOAuthMetadata`
are also available through the bundled MCP API. They use the existing protocol
implementation; token operations return normalized `StoredOAuthTokens` and never
persist or retry the exchange. Supply a policy-checked fetch and signal. A host
using these operations owns one-use callback validation, issuer/redirect/expiry
checks, durable dispatch/settlement, and credential generation fences. Returned
tokens and `OAuthError` diagnostics are private; redact them at user boundaries.
Revocation uses RFC 7009 form authentication, accepts empty success bodies, and
never clears host credentials or retries a request. It shares token-operation
authentication and has a 30-second deadline and a 1 MiB response limit.
Registration accepts a host-approved `registrationEndpoint`, either `redirectUri` or `redirectUris`, optional
`metadata` and `tokenEndpointAuthMethod`, plus the policy-checked fetch. It reuses
the native client registration path without consent or persistence; it bounds the
request to 64 KiB and response to 1 MiB with a 30-second deadline, and never
retries. `redirectUris` accepts one to 32 distinct HTTPS or HTTP loopback callbacks,
preserving their exact spelling and order. Empty lists, duplicates, invalid redirects,
and supplying both forms fail before network access. Hosts serving multiple callback
origins should register all of them together and validate the exact returned set.
Bind and store the returned registration privately before starting consent.

## Configuration

`createDefaultOAuthClientProvider(options)` accepts:

- `client`
  - `mode: "dynamic"` with optional `metadata`
    and optional existing `clientId`/`clientSecret`
  - `mode: "static"` with `clientId`, optional `clientSecret`, optional `metadata`
- `allowInteractive: false` prevents interactive login while retaining cached tokens and silent refresh
- `sessionLockTimeoutMs` limits acquisition waits for a session transaction lock (default 30,000 ms; integer from 1 to 2147483647)
- `persistenceNamespace` isolates native sessions and registrations for a named profile (nonempty string, at most 1024 UTF-8 bytes)
- `initialGrant: { resource, tokens }` optionally imports an existing Bearer grant for one HTTP resource; requires the original client ID
- `browser.openBrowser(url)` optional
- `browser.readLine()` optional
- `browser.createServer()` optional
- `browser.landingPage` optional
- `browser.redirectUri` exact registered HTTP loopback callback with a fixed port, or HTTPS callback when `waitForCallback` is supplied
- `browser.waitForCallback({ authorizationUrl, redirectUri, signal })` lets a web host receive its HTTPS callback. Return the complete callback URL; the client checks its redirect, fixed query, state and issuer before exchanging the PKCE code. The host owns navigation and callback routing; no local listener starts. Observe `signal` to release canceled or timed-out host work.
- `browser.signal` optional cancellation signal
- `browser.timeoutMs` optional authorization deadline (default 120,000 ms)
- `sessionStore` optional
- `authStore` optional `auth-store` backend config for the default session store
- `now()` optional clock override returning integer Unix epoch milliseconds within the JavaScript Date range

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

Select a separate persistence namespace for another scope profile. No scope is
invented when the client does not configure one.

## Environment Variables

This package exposes no direct environment variables. When `authStore` is used,
`auth-store` honors its own backend environment variables.

Malformed OAuth HTTP errors retain their numeric HTTP status without echoing
response bodies. Raw/incomplete client-error responses (including registration
HTTP 403) are nonretryable `invalid_response` errors; authorization fails without
waiting for consent that never started. Raw server errors remain transient.
`outcomeKnown: false` still withholds an uncertain rotating refresh family: a
nonretryable HTTP status alone does not prove a refresh token was unconsumed.

A host can use `browser: { redirectUri: "https://poe.com/oauth/mcp/callback", waitForCallback }`
with its registered OAuth app. The authorization server must allow that exact URL;
a desktop-only Google app still needs a web-client registration. Existing loopback
callbacks keep their local-listener behavior. Token responses with `scope: ""`
(such as Notion MCP) preserve an explicit empty grant, including on refresh and
reload; they never inherit a configured nonempty requested scope.
