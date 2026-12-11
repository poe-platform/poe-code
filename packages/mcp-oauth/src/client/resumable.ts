import { exchangeAuthorizationCode } from "./token-endpoint.js";
import { normalizeOAuthTokenEndpointAuthMethod } from "./token-auth-method.js";
import { normalizeOAuthScope } from "./scope.js";
import type { OAuthDiscoveryResult, OAuthMetadataFetch, StoredOAuthClient, StoredOAuthSession } from "./portable-types.js";

/** Sensitive, JSON-serializable record. Store only in private, authenticated host storage. */
export interface RemoteMcpAuthorizationTransaction {
  readonly state: string;
  readonly expiresAt: number;
  readonly redirectUri: string;
  readonly codeVerifier: string;
  readonly requireIssuer: boolean;
  readonly session: StoredOAuthSession;
}

/** Bind each store instance to the authenticated user and logical server. */
export interface RemoteMcpAuthorizationStore {
  /** Atomically insert a unique state and capture the current credential generation. Never overwrite a state. */
  create(transaction: RemoteMcpAuthorizationTransaction): Promise<void>;
  /** Atomically remove/mark consumed, returning at most once across all workers. Preserve the commit fence. */
  consume(state: string): Promise<RemoteMcpAuthorizationTransaction | null>;
  /** Atomically persist only if the consumed transaction's generation is still current.
   * Reset, deletion, reconfiguration and a superseding grant must invalidate the fence.
   * Return false if stale. Never implement as an unconditional credential save.
   */
  commit(transaction: RemoteMcpAuthorizationTransaction, session: StoredOAuthSession): Promise<boolean>;
}

export interface PrepareRemoteMcpAuthorizationOptions {
  readonly resource: string;
  readonly redirectUri: string;
  /** Consent preparation needs only public client identity; a durable host may load the secret at exchange. */
  readonly client: StoredOAuthClient;
  readonly scope?: string;
  /** Optional routing hint; entropy always comes from a fresh 256-bit nonce. */
  readonly statePrefix?: string;
  /** Host-validated discovery, including issuer trust and network policy. No implicit network access. */
  readonly discover: (resource: string, signal?: AbortSignal) => Promise<OAuthDiscoveryResult>;
  readonly signal?: AbortSignal;
  readonly now?: () => number;
  /** Transaction lifetime, at most ten minutes. */
  readonly ttlMs?: number;
}
export interface BeginRemoteMcpAuthorizationOptions extends PrepareRemoteMcpAuthorizationOptions {
  readonly store: RemoteMcpAuthorizationStore;
}
export interface CompleteRemoteMcpAuthorizationOptions {
  readonly callbackUrl: string;
  readonly store: RemoteMcpAuthorizationStore;
  /** Required host network policy. Redirects are rejected, including at the token endpoint. */
  readonly fetch: OAuthMetadataFetch;
  readonly signal?: AbortSignal;
  readonly now?: () => number;
}

const responseParameters = ["code", "state", "iss", "error", "error_description", "error_uri"];
function httpsUrl(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.href.includes("#")) throw new Error();
  return url;
}
function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).split("+").join("-").split("/").join("_").split("=").join("");
}
function timestamp(now: () => number): number {
  const value = now();
  if (!Number.isSafeInteger(value) || value < 0 || value > 8_640_000_000_000_000 - 600_000) throw new Error();
  return value;
}

/** Prepare consent for a host that owns a durable issuance journal.
 * The transaction contains secrets: persist privately before exposing the URL.
 * The host must consume state once, validate callback issuer/redirect/expiry,
 * and fence token persistence against reset or superseding grants.
 */
export async function prepareRemoteMcpAuthorization(options: PrepareRemoteMcpAuthorizationOptions): Promise<{ authorizationUrl: string; transaction: RemoteMcpAuthorizationTransaction }> {
  try {
    const { signal, discover } = options;
    const now = options.now?.bind(options) ?? Date.now;
    const resource = httpsUrl(options.resource).href;
    const redirect = httpsUrl(options.redirectUri);
    if (responseParameters.some(key => redirect.searchParams.has(key))) throw new Error();
    const client = structuredClone(options.client);
    if (typeof client.clientId !== "string" || !client.clientId.trim()) throw new Error();
    const method = normalizeOAuthTokenEndpointAuthMethod(client.tokenEndpointAuthMethod) ?? (client.clientSecret === undefined ? "none" : "client_secret_post");
    if (client.clientSecret !== undefined && (typeof client.clientSecret !== "string" || !client.clientSecret.trim())) throw new Error();
    if (client.registration !== undefined && (client.registration.client_id !== client.clientId ||
      (client.registration.client_secret != null && client.registration.client_secret !== client.clientSecret) ||
      (client.registration.token_endpoint_auth_method != null && client.registration.token_endpoint_auth_method !== method))) throw new Error();
    client.tokenEndpointAuthMethod = method;
    if (client.requestedRedirectUri !== undefined && client.requestedRedirectUri !== redirect.href) throw new Error();
    if (client.registration?.redirect_uris != null && !client.registration.redirect_uris.includes(redirect.href)) throw new Error();
    const statePrefix = options.statePrefix ?? "";
    if (typeof statePrefix !== "string" || statePrefix.length > 32 || [...statePrefix].some(c =>
      !(c >= "a" && c <= "z") && !(c >= "A" && c <= "Z") && !(c >= "0" && c <= "9") && c !== "_" && c !== "-")) throw new Error();
    const scope = normalizeOAuthScope(options.scope);
    const ttl = options.ttlMs ?? 600_000;
    if (!Number.isSafeInteger(ttl) || ttl < 1 || ttl > 600_000) throw new Error();
    signal?.throwIfAborted();
    const metadata = structuredClone(await discover(resource, signal));
    signal?.throwIfAborted();
    const server = metadata.authorizationServerMetadata;
    if (httpsUrl(metadata.resource).href !== resource || httpsUrl(metadata.resourceMetadata.resource).href !== resource ||
      server.issuer !== metadata.authorizationServer || !metadata.resourceMetadata.authorization_servers.includes(server.issuer) ||
      !server.response_types_supported.includes("code") || !server.code_challenge_methods_supported.includes("S256")) throw new Error();
    httpsUrl(server.issuer); httpsUrl(server.token_endpoint);
    const authorization = httpsUrl(server.authorization_endpoint);
    const state = statePrefix + base64url(crypto.getRandomValues(new Uint8Array(32)));
    const codeVerifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(codeVerifier))));
    const expiresAt = timestamp(now) + ttl;
    const session: StoredOAuthSession = { resource, authorizationServer: server.issuer,
      client: { ...client, registrationOwnership: "caller", requestedRedirectUri: redirect.href },
      ...(scope === undefined ? {} : { requestedScope: scope }),
      discovery: { resourceMetadataUrl: metadata.resourceMetadataUrl, resourceMetadata: metadata.resourceMetadata, authorizationServerMetadata: server } };
    for (const [key, value] of Object.entries({ response_type: "code", client_id: client.clientId, redirect_uri: redirect.href,
      resource, state, code_challenge: challenge, code_challenge_method: "S256" })) authorization.searchParams.set(key, value);
    authorization.searchParams.delete("scope");
    if (scope !== undefined) authorization.searchParams.set("scope", scope);
    signal?.throwIfAborted();
    return { authorizationUrl: authorization.href, transaction: { state, expiresAt, redirectUri: redirect.href, codeVerifier,
      requireIssuer: server.authorization_response_iss_parameter_supported === true, session } };
  } catch { throw new Error("Unable to prepare MCP authorization"); }
}

/** Start consent without a listener or a pending callback promise. Only the URL leaves private storage. */
export async function beginRemoteMcpAuthorization(options: BeginRemoteMcpAuthorizationOptions): Promise<{ authorizationUrl: string; expiresAt: number }> {
  try {
    const { store, signal } = options;
    const method = normalizeOAuthTokenEndpointAuthMethod(options.client.tokenEndpointAuthMethod);
    if (method !== undefined && method !== "none" && options.client.clientSecret === undefined) throw new Error();
    const { authorizationUrl, transaction } = await prepareRemoteMcpAuthorization(options);
    signal?.throwIfAborted();
    await store.create(transaction);
    signal?.throwIfAborted();
    return { authorizationUrl, expiresAt: transaction.expiresAt };
  } catch { throw new Error("Unable to begin MCP authorization"); }
}

/** Redeem once after any process restart, then conditionally persist. Returns no tokens or callback secrets. */
export async function completeRemoteMcpAuthorization(options: CompleteRemoteMcpAuthorizationOptions): Promise<{ resource: string }> {
  try {
    const { store, fetch, signal } = options;
    const now = options.now?.bind(options) ?? Date.now;
    const callback = httpsUrl(options.callbackUrl);
    for (const key of responseParameters) if (callback.searchParams.getAll(key).length > 1) throw new Error();
    const state = callback.searchParams.get("state");
    if (!state || state.length > 256) throw new Error();
    signal?.throwIfAborted();
    const stored = await store.consume(state);
    if (stored === null) throw new Error();
    const transaction = structuredClone(stored);
    if (transaction.state !== state || !Number.isSafeInteger(transaction.expiresAt) || transaction.expiresAt <= timestamp(now)) throw new Error();
    const expected = httpsUrl(transaction.redirectUri);
    const issuer = callback.searchParams.get("iss");
    if ((transaction.requireIssuer && issuer === null) || (issuer !== null && issuer !== transaction.session.authorizationServer)) throw new Error();
    const code = callback.searchParams.get("code");
    if (!code || callback.searchParams.has("error")) throw new Error();
    for (const key of responseParameters) callback.searchParams.delete(key);
    // Compare query pairs without changing their encoding/order requirements on the registered redirect.
    const actualPairs = [...callback.searchParams].sort(), expectedPairs = [...expected.searchParams].sort();
    if (callback.origin !== expected.origin || callback.pathname !== expected.pathname || JSON.stringify(actualPairs) !== JSON.stringify(expectedPairs)) throw new Error();
    const session = structuredClone(transaction.session);
    const tokenEndpoint = httpsUrl(String(session.discovery.authorizationServerMetadata.token_endpoint)).href;
    signal?.throwIfAborted();
    session.tokens = await exchangeAuthorizationCode({ tokenEndpoint, clientId: session.client.clientId,
      clientSecret: session.client.clientSecret, tokenEndpointAuthMethod: session.client.tokenEndpointAuthMethod,
      code, codeVerifier: transaction.codeVerifier, redirectUri: transaction.redirectUri, resource: session.resource, fetch, signal, now });
    if (session.tokens.scope === undefined && session.requestedScope !== undefined) session.tokens.scope = session.requestedScope;
    signal?.throwIfAborted();
    if (transaction.expiresAt <= timestamp(now) || !await store.commit(transaction, session)) throw new Error();
    return { resource: session.resource };
  } catch { throw new Error("Unable to complete MCP authorization"); }
}
