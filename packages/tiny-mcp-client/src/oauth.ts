export type OAuthMetadataFetch = (
  input: string | URL,
  init?: RequestInit
) => Promise<Response>;

export interface OAuthProtectedResourceMetadata extends Record<string, unknown> {
  resource: string;
  authorization_servers: string[];
}

export interface OAuthAuthorizationServerMetadata extends Record<string, unknown> {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
  response_types_supported: string[];
  code_challenge_methods_supported: string[];
  authorization_response_iss_parameter_supported?: boolean;
}

export interface OAuthDiscoveryResult {
  resource: string;
  resourceMetadataUrl: string;
  resourceMetadata: OAuthProtectedResourceMetadata;
  authorizationServer: string;
  authorizationServerMetadataUrl: string;
  authorizationServerMetadata: OAuthAuthorizationServerMetadata;
}

export interface OAuthUnauthorizedChallenge {
  scheme: "Bearer";
  params: Record<string, string>;
  raw: string;
}

export interface StoredOAuthTokens {
  accessToken: string;
  refreshToken?: string;
  tokenType: "Bearer";
  expiresAt: number | null;
  scope?: string;
}

export interface OAuthClientProvider {
  /** Establish a grant explicitly, including when resource initialization is public. */
  authenticate?(input: {
    requestUrl: URL;
    fetch: OAuthMetadataFetch;
    /** Lazy validated discovery. Without it, recover/reuse known grants only. */
    discover?: () => Promise<OAuthDiscoveryResult>;
    signal?: AbortSignal;
  }): Promise<StoredOAuthTokens | void>;

  authorizeRequest?(input: {
    requestUrl: URL;
    headers: Headers;
    fetch: OAuthMetadataFetch;
    signal?: AbortSignal;
  }): Promise<StoredOAuthTokens | void> | StoredOAuthTokens | void;

  handleUnauthorized(input: {
    requestUrl: URL;
    response: Response;
    challenge: OAuthUnauthorizedChallenge | null;
    /** Validated metadata supplied by direct callers, if already available. */
    discovery?: OAuthDiscoveryResult;
    /** Lazy validated metadata; invoke only when OAuth recovery needs it. */
    discover?: () => Promise<OAuthDiscoveryResult>;
    fetch: OAuthMetadataFetch;
    signal?: AbortSignal;
    /** Headers actually attached to this rejected request. */
    requestHeaders?: Headers;
    /** Owned snapshot returned when this request was authorized, or null if absent. */
    presentedTokens?: StoredOAuthTokens | null;
  }): Promise<{ action: "retry" } | { action: "fail"; error?: Error }> | { action: "retry" } | { action: "fail"; error?: Error };
}

const oauthErrorBrand = Symbol.for("poe-platform.mcp-oauth.OAuthError");

export interface OAuthErrorShape {
  error: string;
  error_description?: string;
  error_uri?: string;
}

export class OAuthError extends Error {
  /** Recognize errors from separately bundled copies of this package or mcp-oauth. */
  static is(value: unknown): value is OAuthError {
    return value instanceof Error && Object.getOwnPropertyDescriptor(value, oauthErrorBrand)?.value === true;
  }

  readonly error: string;
  readonly errorDescription: string | undefined;
  readonly errorUri: string | undefined;
  readonly error_description: string | undefined;
  readonly error_uri: string | undefined;
  readonly status: number;
  readonly retryable: boolean;
  readonly terminal: boolean;
  /** True only when a complete OAuth error response establishes rejection. */
  readonly outcomeKnown: boolean;

  constructor(shape: OAuthErrorShape, status: number, outcomeKnown = true) {
    const description = Object.hasOwn(shape, "error_description") ? shape.error_description : undefined;
    const uri = Object.hasOwn(shape, "error_uri") ? shape.error_uri : undefined;
    super(description ?? (outcomeKnown ? shape.error : `OAuth HTTP response did not contain a valid error (HTTP ${status})`));
    this.name = "OAuthError";
    Object.defineProperty(this, oauthErrorBrand, { value: true });
    this.error = shape.error;
    this.errorDescription = description;
    this.errorUri = uri;
    this.error_description = description;
    this.error_uri = uri;
    this.status = status;
    this.retryable =
      status >= 500 ||
      shape.error === "server_error" ||
      shape.error === "temporarily_unavailable";
    this.terminal = !this.retryable;
    this.outcomeKnown = outcomeKnown;
  }
}

export function canonicalizeResourceIndicator(value: string | URL): string {
  let url: URL;
  try {
    url = value instanceof URL ? new URL(value.toString()) : new URL(value);
  } catch {
    throw new Error("Resource indicator must be an absolute URL");
  }
  url.hash = "";
  return url.toString();
}

export async function fetchMcpResponse(
  fetchImplementation: (input: string | URL, init?: RequestInit) => Promise<Response>,
  input: string | URL,
  init: RequestInit = {}
): Promise<Response> {
  const signal = init.signal;
  signal?.throwIfAborted();
  return new Promise<Response>((resolve, reject) => {
    let settled = false;
    const finish = (error?: unknown, response?: Response): void => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", abort);
      if (response === undefined) reject(error);
      else resolve(response);
    };
    const abort = () => finish(signal?.reason);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) { abort(); return; }
    let pending: Promise<Response>;
    try { pending = fetchImplementation(input, { ...init, redirect: "error" }); }
    catch (error) { finish(error); return; }
    void pending.then(response => {
      if (settled || signal?.aborted) {
        void response.body?.cancel().catch(() => undefined);
        if (!settled) abort();
        return;
      }
      if (response.redirected || response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
        void response.body?.cancel().catch(() => undefined);
        finish(new Error("MCP HTTP redirects are not allowed"));
      } else finish(undefined, response);
    }, error => finish(error));
  });
}
