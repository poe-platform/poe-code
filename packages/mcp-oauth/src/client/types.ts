import type http from "node:http";
import type { CreateSecretStoreInput } from "auth-store";

import type { OAuthClientProvider, OAuthClientMetadata, OAuthClientRegistration, OAuthTokenEndpointAuthMethod,
  ImportedOAuthTokens, OAuthSessionStore } from "./portable-types.js";
export type * from "./portable-types.js";

/** Configuration values are captured at creation; selected host dependencies remain live. */
export interface DefaultOAuthClientProviderOptions {
  client:
    | {
        mode: "dynamic";
        clientId?: string;
        clientSecret?: string;
        metadata?: OAuthClientMetadata;
        /** Import a complete registration owned by the caller. */
        registration?: OAuthClientRegistration;
        tokenEndpointAuthMethod?: OAuthTokenEndpointAuthMethod;
      }
    | {
        mode: "static";
        clientId: string;
        clientSecret?: string;
        metadata?: OAuthClientMetadata;
        registration?: OAuthClientRegistration;
        tokenEndpointAuthMethod?: OAuthTokenEndpointAuthMethod;
      };
  /** Disable interactive authorization while allowing cached tokens and silent refresh. */
  allowInteractive?: boolean;
  /** Maximum wait to acquire a session transaction lock (default 30,000 ms). */
  sessionLockTimeoutMs?: number;
  /** Isolate native persisted sessions and registrations for a named profile. */
  persistenceNamespace?: string;
  /** Native-owned durable logical server identity; changing URL retires its credentials. */
  resourceIdentity?: string;
  /** Import an existing grant for one resource. Persisted sessions take precedence. */
  initialGrant?: {
    resource: string;
    tokens: ImportedOAuthTokens;
  };
  browser: {
    openBrowser?(url: string): Promise<void>;
    /** Return the full hosted HTTPS callback URL; the client validates redirect, state and issuer. */
    waitForCallback?(request: { authorizationUrl: string; redirectUri: string; signal: AbortSignal }): Promise<string>;
    /** Exact registered HTTP loopback redirect URI. */
    redirectUri?: string;
    signal?: AbortSignal;
    timeoutMs?: number;
    readLine?: () => Promise<string>;
    createServer?: () => http.Server;
    landingPage?: {
      title: string;
      body: string;
    };
  };
  sessionStore?: OAuthSessionStore;
  authStore?: CreateSecretStoreInput;
  now?: () => number;
}

export type OAuthClientProviderOptions =
  | {
      provider: OAuthClientProvider;
    }
  | DefaultOAuthClientProviderOptions;
