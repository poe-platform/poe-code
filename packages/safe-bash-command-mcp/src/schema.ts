import { snapshotRemoteMcpSchemaOptions } from "./schema-options.js";
import { snapshotOAuthBrowserOptions, snapshotOAuthPersistenceOptions } from "./oauth-policy.js";
import {
  MCP_PROTOCOL_VERSIONS,
  snapshotHttpTransportHeaders,
  type McpProtocolVersion,
  type HttpTransportOptions,
  type ElicitationParams,
  type ElicitationResult,
  type McpRequestContext,
  type Implementation,
  type ServerCapabilities,
  type Tool
} from "tiny-mcp-client";
import { remoteLimits, withRemoteMcpClient } from "./remote.js";

/** A caller-owned remote registry entry. An empty tools array disables discovery. */
export interface RemoteMcpServer {
  readonly name: string;
  readonly url: string;
  readonly transport?: "http" | "sse" | undefined;
  readonly tools?: readonly Tool[];
  readonly instructions?: string | undefined;
  readonly headers?: HttpTransportOptions["headers"];
  readonly oauth?: HttpTransportOptions["oauth"];
  readonly protocolVersion?: McpProtocolVersion | undefined;
}

export interface RemoteMcpSchema {
  readonly name: string;
  readonly url: string;
  readonly source: "provided" | "discovered";
  readonly tools: Tool[];
  readonly serverInfo?: Implementation;
  readonly capabilities?: ServerCapabilities;
  readonly instructions?: string | undefined;
}

export interface SchemaFetchOptions {
  readonly signal?: AbortSignal | undefined;
  readonly fetch?: HttpTransportOptions["fetch"];
  readonly oauthDiscoveryCache?: HttpTransportOptions["oauthDiscoveryCache"];
  readonly onWarning?: HttpTransportOptions["onWarning"];
  readonly maxPages?: number | undefined;
  readonly maxTools?: number | undefined;
  /** Bounds each complete JSON response body or individual SSE event. */
  readonly maxResponseBytes?: number | undefined;
  readonly requestTimeoutMs?: number | undefined;
  /** Handle server input explicitly. Without a hook, input is declined. */
  readonly onElicitationRequest?: RemoteMcpElicitationHandler;
}

export interface RemoteMcpElicitationContext extends McpRequestContext {
  readonly server: { readonly name: string; readonly url: string };
}
export type RemoteMcpElicitationHandler = (params: ElicitationParams, context: RemoteMcpElicitationContext) => ElicitationResult | Promise<ElicitationResult>;

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateTools(incoming: readonly Tool[], names: Set<string>, maxTools: number): void {
  if (!Array.isArray(incoming)) throw new Error("Tool schemas must be an array");
  if (incoming.length > maxTools) throw new Error("MCP schema tool limit exceeded");
  for (const tool of incoming) {
    const candidate: unknown = tool;
    if (!object(candidate) || typeof candidate.name !== "string" || candidate.name.length === 0 || !object(candidate.inputSchema))
      throw new Error("Invalid MCP tool schema: expected name and inputSchema");
    if (tool.outputSchema !== undefined && !object(tool.outputSchema))
      throw new Error(`Invalid outputSchema for tool '${tool.name}'`);
    if (names.has(tool.name)) throw new Error(`Duplicate tool '${tool.name}'`);
    names.add(tool.name);
  }
}

function appendTools(target: Tool[], incoming: readonly Tool[], names: Set<string>, maxTools: number): void {
  validateTools(incoming, names, maxTools - target.length);
  for (const tool of incoming) target.push(structuredClone(tool));
}

function validateServer(server: RemoteMcpServer, maxTools: number): void {
  if (typeof server.name !== "string" || server.name.trim().length === 0)
    throw new Error("Remote MCP server name is required");
  if (typeof server.url !== "string") throw new Error("Remote MCP server URL is required");
  const url = new URL(server.url);
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new Error("Only remote HTTP and SSE MCP servers are supported");
  if (url.username || url.password) throw new Error("MCP URL credentials must be supplied using headers or OAuth");
  if (url.href.includes("#")) throw new Error("MCP URLs cannot contain fragments");
  if (server.transport !== undefined && server.transport !== "http" && server.transport !== "sse")
    throw new Error("Unsupported remote MCP transport; use http or sse");
  if (server.protocolVersion !== undefined && !MCP_PROTOCOL_VERSIONS.includes(server.protocolVersion))
    throw new Error(`Unsupported protocolVersion; use ${MCP_PROTOCOL_VERSIONS.join(", ")}`);
  if (server.instructions !== undefined && typeof server.instructions !== "string")
    throw new Error("MCP instructions must be a string");
  if (server.tools !== undefined) validateTools(server.tools, new Set(), maxTools);
}

export function snapshotRemoteMcpServer(server: RemoteMcpServer): RemoteMcpServer {
  return {
    ...server, name: server.name, url: server.url, transport: server.transport,
    protocolVersion: server.protocolVersion, instructions: server.instructions,
    headers: snapshotHttpTransportHeaders(server.headers),
    ...(server.oauth === undefined ? {} : { oauth: snapshotOAuthOptions(server.oauth) }),
    ...(server.tools === undefined ? {} : { tools: structuredClone([...server.tools]) })
  };
}

function snapshotOAuthOptions(oauth: NonNullable<RemoteMcpServer["oauth"]>): NonNullable<RemoteMcpServer["oauth"]> {
  if ("provider" in oauth) return { provider: oauth.provider };
  const initialGrant = oauth.initialGrant;
  const timing = initialGrant === undefined ? undefined : Object.fromEntries(
    (["expiresAt", "expiresIn", "issuedAt"] as const).filter(field => Object.hasOwn(initialGrant.tokens, field))
      .map(field => [field, initialGrant.tokens[field]])
  );
  const { allowInteractive, sessionLockTimeoutMs, persistenceNamespace, resourceIdentity, sessionStore, now } = oauth;
  const { mode, clientId, clientSecret, tokenEndpointAuthMethod } = oauth.client;
  const metadata = oauth.client.metadata;
  const browser = snapshotOAuthBrowserOptions(oauth.browser);
  return {
    ...oauth,
    ...(allowInteractive === undefined ? {} : { allowInteractive }),
    ...(sessionLockTimeoutMs === undefined ? {} : { sessionLockTimeoutMs }),
    ...(persistenceNamespace === undefined ? {} : { persistenceNamespace }),
    ...(resourceIdentity === undefined ? {} : { resourceIdentity }),
    ...(sessionStore === undefined ? {} : { sessionStore }),
    ...(now === undefined ? {} : { now: now.bind(oauth) }),
    client: {
      ...oauth.client,
      ...(mode === "static" ? { mode, clientId: clientId! } : { mode, ...(clientId === undefined ? {} : { clientId }) }),
      ...(clientSecret === undefined ? {} : { clientSecret }),
      ...(tokenEndpointAuthMethod === undefined ? {} : { tokenEndpointAuthMethod }),
      ...(metadata === undefined ? {} : { metadata: { ...metadata,
        ...(metadata.clientName === undefined ? {} : { clientName: metadata.clientName }),
        ...(metadata.scope === undefined ? {} : { scope: metadata.scope }),
        ...(metadata.softwareId === undefined ? {} : { softwareId: metadata.softwareId }),
        ...(metadata.softwareVersion === undefined ? {} : { softwareVersion: metadata.softwareVersion }) } }),
      ...(oauth.client.registration === undefined ? {} : { registration: structuredClone(oauth.client.registration) }) },
    browser,
    ...(initialGrant === undefined ? {} : { initialGrant: { ...initialGrant, tokens: { ...initialGrant.tokens, ...timing } } }),
    ...(oauth.authStore === undefined ? {} : { authStore: snapshotOAuthPersistenceOptions(oauth.authStore) })
  };
}

/** Discover every tool page, or return an isolated copy of authoritative supplied schemas. */
export async function fetchRemoteMcpSchema(
  server: RemoteMcpServer,
  options: SchemaFetchOptions = {},
  admit?: (schema: RemoteMcpSchema) => void
): Promise<RemoteMcpSchema> {
  options = snapshotRemoteMcpSchemaOptions(options);
  options.signal?.throwIfAborted();
  const limits = remoteLimits(options);
  validateServer(server, limits.maxTools);
  server = snapshotRemoteMcpServer(server);
  const instructions = server.instructions;
  if (server.tools !== undefined) {
    return { name: server.name, url: server.url, source: "provided", tools: structuredClone([...server.tools]),
      ...(instructions === undefined ? {} : { instructions }) };
  }
  return withRemoteMcpClient(server, options, async client => {
    const tools: Tool[] = [];
    const schema: RemoteMcpSchema = {
      name: server.name, url: server.url, source: "discovered", tools,
      ...(client.serverInfo === null ? {} : { serverInfo: client.serverInfo }),
      ...(client.serverCapabilities === null ? {} : { capabilities: client.serverCapabilities }),
      ...(instructions === undefined && client.instructions === undefined ? {} : { instructions: instructions ?? client.instructions })
    };
    admit?.(schema);
    const names = new Set<string>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < limits.maxPages; page++) {
      options.signal?.throwIfAborted();
      const result = await client.listTools(cursor === undefined ? {} : { cursor }, options.signal === undefined ? {} : { signal: options.signal });
      appendTools(tools, result.tools, names, limits.maxTools);
      admit?.(schema);
      if (result.nextCursor === undefined) return schema;
      if (typeof result.nextCursor !== "string") throw new Error("Invalid MCP pagination cursor");
      if (cursors.has(result.nextCursor)) throw new Error("MCP schema pagination cursor cycle detected");
      cursors.add(result.nextCursor);
      cursor = result.nextCursor;
    }
    throw new Error("MCP schema page limit exceeded");
  });
}

/** Preflight every remote registry entry before any connection or generation. */
export function preflightRemoteMcpServers(servers: readonly RemoteMcpServer[], options: SchemaFetchOptions = {}): void {
  options.signal?.throwIfAborted();
  const limits = remoteLimits(options);
  const names = new Set<string>();
  for (const server of servers) {
    validateServer(server, limits.maxTools);
    if (names.has(server.name)) throw new Error(`Duplicate server '${server.name}'`);
    names.add(server.name);
  }
}

/** Validate the complete registry before connecting, then preserve caller order. */
export async function resolveRemoteMcpSchemas(
  servers: readonly RemoteMcpServer[],
  options: SchemaFetchOptions = {}
): Promise<RemoteMcpSchema[]> {
  options = snapshotRemoteMcpSchemaOptions(options);
  preflightRemoteMcpServers(servers, options);
  const snapshots = servers.map(snapshotRemoteMcpServer);
  const schemas: RemoteMcpSchema[] = [];
  for (const server of snapshots) schemas.push(await fetchRemoteMcpSchema(server, options));
  return schemas;
}
