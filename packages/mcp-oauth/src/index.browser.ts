/** @internal Used by transport adapters; desktop persistence is unavailable here. */
export { snapshotOAuthPersistenceOptions } from "./client/persistence-options.js";
export { OAuthAuthorizationError } from "./client/authorization-error.js";
export { OAuthError } from "./client/token-endpoint.js";
export { canonicalizeResourceIndicator } from "./resource-indicator.js";
export { readBoundedResponseText } from "./http-response.js";
export { fetchMcpResponse } from "./http-fetch.js";
export type * from "./client/portable-types.js";
export type DefaultOAuthClientProviderOptions = never;
export type OAuthClientProviderOptions = { provider: OAuthClientProvider };
import type { OAuthClientProvider } from "./client/portable-types.js";

/** Remote hosts own credentials and authorization; desktop defaults are unavailable. */
export function createOAuthClientProvider(options: OAuthClientProviderOptions): OAuthClientProvider {
  if ("provider" in options && options.provider !== undefined) return options.provider;
  throw new Error("Worker MCP requires a host-owned OAuth provider or authenticated fetch; desktop OAuth is unavailable");
}
export function createDefaultOAuthClientProvider(): never {
  throw new Error("Desktop OAuth is unavailable in Worker MCP");
}
export function createAuthStoreSessionStore(): never {
  throw new Error("Desktop OAuth persistence is unavailable in Worker MCP");
}

export { prepareRemoteMcpAuthorization, beginRemoteMcpAuthorization, completeRemoteMcpAuthorization } from "./client/resumable.js";
export type { RemoteMcpAuthorizationTransaction, RemoteMcpAuthorizationStore, PrepareRemoteMcpAuthorizationOptions, BeginRemoteMcpAuthorizationOptions, CompleteRemoteMcpAuthorizationOptions } from "./client/resumable.js";

export { normalizeOAuthScope } from "./client/scope.js";
export { waitForOAuthOperation } from "./client/cancellable-operation.js";
export { parseOAuthTokenGrant } from "./client/token-grant.js";
export { parseOAuthClientRegistration, normalizeStoredOAuthClient } from "./client/client-registration.js";

/** Native persistence needs a desktop host; portable callers provide atomic hooks. */
export function createResourceBoundOAuthStores(): never {
  throw new Error("Desktop OAuth persistence is unavailable in Worker MCP; provide host-owned import/reset hooks");
}

export { generateCodeChallenge, generateCodeVerifier } from "./client/pkce.js";

export { exchangeAuthorizationCode, refreshAccessToken } from "./client/token-endpoint.js";

export { revokeOAuthToken } from "./client/revoke-token.js";

export { registerOAuthClient, type RegisterOAuthClientOptions } from "./client/register-client.js";
