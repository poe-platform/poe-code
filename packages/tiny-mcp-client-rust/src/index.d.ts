export type RequestId = string | number;
export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}
export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: RequestId;
  method: string;
  params?: unknown;
}
export interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
}
export interface JsonRpcSuccessResponse {
  jsonrpc: "2.0";
  id: RequestId;
  result: unknown;
}
export interface JsonRpcErrorResponse {
  jsonrpc: "2.0";
  id: RequestId;
  error: JsonRpcErrorObject;
}
export type JsonRpcResponse = JsonRpcSuccessResponse | JsonRpcErrorResponse;
export type JsonRpcMessage = JsonRpcRequest | JsonRpcNotification | JsonRpcResponse;
export type ParsedJsonRpcMessage =
  | { type: "request"; message: JsonRpcRequest }
  | { type: "notification"; message: JsonRpcNotification }
  | { type: "response"; message: JsonRpcResponse }
  | { type: "invalid"; id: RequestId | null; error: McpError };
export declare class McpError extends Error {
  readonly code: number;
  readonly data?: unknown;
  constructor(code: number, message: string, data?: unknown);
}
export declare class McpInputRequiredError extends Error {
  readonly name: "McpInputRequiredError";
  readonly result: {
    resultType: "input_required";
    requestState?: unknown;
    inputRequests?: Record<string, { method: string; params?: unknown }>;
  };
  constructor(result: McpInputRequiredError["result"]);
}
export declare function parseJsonRpcMessage(line: string): ParsedJsonRpcMessage;
export declare const ERROR_PARSE: -32700;
export declare const ERROR_INVALID_REQUEST: -32600;
export declare const ERROR_METHOD_NOT_FOUND: -32601;
export declare const ERROR_INVALID_PARAMS: -32602;
export declare const ERROR_INTERNAL: -32603;

export interface JsonRpcRequestOptions {
  deferInputRequests?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number | null;
  onRequestId?: (id: RequestId) => void;
  onTimeout?: (id: RequestId) => void;
}
export interface McpRequestContext {
  readonly id: RequestId;
  readonly method: string;
  readonly signal: AbortSignal;
}
export declare class JsonRpcMessageLayer {
  requestMetadata?: Record<string, unknown>;
  readonly requestTimeoutMs: number;
  constructor(
    input: NodeJS.ReadableStream,
    output: NodeJS.WritableStream,
    requestTimeoutMs?: number,
    inputClosedReason?: Promise<Error>,
    maxConcurrentRequests?: number,
    maxMessageBytes?: number | ((pendingMethods: readonly string[]) => number),
    onProtocolError?: (error: Error) => void
  );
  sendRequest(method: string, params?: unknown, options?: JsonRpcRequestOptions): Promise<unknown>;
  sendNotification(method: string, params?: unknown): void;
  onRequest(
    method: string,
    handler: (params: unknown, context: McpRequestContext) => unknown | Promise<unknown>
  ): void;
  onNotification(
    method: string,
    handler: (params: unknown, context: { method: string }) => unknown | Promise<unknown>
  ): void;
  onInputRequest(
    method: string,
    handler: (params: unknown, context: McpRequestContext) => unknown | Promise<unknown>
  ): void;
  cancelRequest(id: RequestId, reason: unknown): boolean;
  dispose(reason?: Error): void;
}

import type { Readable, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams, SpawnOptions } from "node:child_process";
import type { Implementation, Resource, ResourceTemplate, Prompt, Server, Tool as CoreTool, ContentItem as CoreContentItem, ResourceContents as CoreResourceContents } from "tiny-stdio-mcp-server-rust";
export type { Implementation, Resource, ResourceTemplate, Prompt, ResourceLink, PromptArgument, ToolAnnotations, Icon, ContentAnnotations, ToolExecution } from "tiny-stdio-mcp-server-rust";
export interface ClientCapabilities {
    extensions?: Record<string, Record<string, unknown>>;
    elicitation?: { form?: Record<string, unknown>; url?: Record<string, unknown> };
    roots?: { listChanged?: boolean; [key: string]: unknown };
    sampling?: { [key: string]: unknown };
    experimental?: Record<string, unknown>;
}

export interface Tool extends Omit<CoreTool, "inputSchema" | "outputSchema"> {
    inputSchema: Record<string, unknown>;
    outputSchema?: Record<string, unknown>;
}

export interface ServerCapabilities {
    extensions?: Record<string, Record<string, unknown>>;
    prompts?: {
        listChanged?: boolean;
        [key: string]: unknown;
    };
    resources?: {
        subscribe?: boolean;
        listChanged?: boolean;
        [key: string]: unknown;
    };
    tools?: {
        listChanged?: boolean;
        [key: string]: unknown;
    };
    logging?: {
        [key: string]: unknown;
    };
    completions?: {
        [key: string]: unknown;
    };
    experimental?: Record<string, unknown>;
}

export interface InitializeParams {
    protocolVersion: string;
    capabilities: ClientCapabilities;
    clientInfo: Implementation;
}

export interface InitializeResult {
    protocolVersion: string;
    capabilities: ServerCapabilities;
    serverInfo: Implementation;
    instructions?: string;
}

export interface ConnectResult {
    protocolVersion: string;
    capabilities: ServerCapabilities;
    serverInfo?: Implementation;
    instructions?: string;
}

export type ElicitationParams = {
    mode?: "form";
    message: string;
    requestedSchema: Record<string, unknown>;
} | {
    mode: "url";
    message: string;
    url: string;
    elicitationId: string;
};

export interface ElicitationResult {
    _meta?: Record<string, unknown>;
    action: "accept" | "decline" | "cancel";
    content?: Record<string, string | number | boolean | string[]>;
}

export interface McpClientOptions {
    clientInfo: Implementation;
    requestTimeoutMs?: number;
    maxConcurrentRequests?: number;
    maxMessageBytes?: number | ((pendingMethods: readonly string[]) => number);
    onProtocolError?: (error: Error) => void;
    protocolVersion?: McpProtocolVersion;
    capabilities?: ClientCapabilities;
    onToolsChanged?: () => void | Promise<void>;
    onResourcesChanged?: () => void | Promise<void>;
    onResourceUpdated?: (uri: string) => void | Promise<void>;
    onPromptsChanged?: () => void | Promise<void>;
    onLog?: (message: LogMessage) => void | Promise<void>;
    onProgress?: (params: ProgressParams) => void | Promise<void>;
    onSamplingRequest?: (params: CreateMessageParams, context: McpRequestContext) => CreateMessageResult | Promise<CreateMessageResult>;
    onRootsList?: (context: McpRequestContext) => Root[] | Promise<Root[]>;
    onElicitationRequest?: (params: ElicitationParams, context: McpRequestContext) => ElicitationResult | Promise<ElicitationResult>;
}

export interface CallToolParams {
    requestState?: unknown;
    inputResponses?: Record<string, unknown>;
    name: string;
    arguments?: Record<string, unknown>;
}

export interface CallToolOptions {
    deferInputRequests?: boolean;
    signal?: AbortSignal;
    progressToken?: ProgressToken;
}

export interface ReadResourceParams {
    uri: string;
}

export interface PaginatedParams {
    cursor?: string;
}

export interface ResultMetadata {
    resultType?: "complete";
    _meta?: Record<string, unknown>;
}

export interface CacheableResultMetadata extends ResultMetadata {
    ttlMs?: number;
    cacheScope?: "public" | "private";
}

export interface PaginatedResult extends CacheableResultMetadata {
    nextCursor?: string;
}

export type TextResourceContents = Extract<CoreResourceContents, {
    text: string;
}>;

export type BlobResourceContents = Extract<CoreResourceContents, {
    blob: string;
}>;

export type ResourceContents = CoreResourceContents;

export type TextContent = Extract<CoreContentItem, {
    type: "text";
}>;

export type ImageContent = Extract<CoreContentItem, {
    type: "image";
}>;

export type AudioContent = Extract<CoreContentItem, {
    type: "audio";
}>;

export type EmbeddedResource = Extract<CoreContentItem, {
    type: "resource";
}>;

export type ContentItem = CoreContentItem;

export interface PromptMessage {
    role: "user" | "assistant";
    content: ContentItem;
}

export interface GetPromptResult extends ResultMetadata {
    description?: string;
    messages: PromptMessage[];
}

export interface GetPromptParams {
    name: string;
    arguments?: Record<string, string>;
}

export interface CallToolResult extends ResultMetadata {
    content: ContentItem[];
    structuredContent?: unknown;
    isError?: boolean;
}

export interface Root {
    _meta?: Record<string, unknown>;
    uri: string;
    name?: string;
}

export type LogLevel = "debug" | "info" | "notice" | "warning" | "error" | "critical" | "alert" | "emergency";

export interface LogMessage {
    level: LogLevel;
    logger?: string;
    data: unknown;
}

export type ProgressToken = RequestId;

export interface ProgressParams {
    progressToken: ProgressToken;
    progress: number;
    total?: number;
    message?: string;
}

export interface ModelHint {
    name?: string;
}

export interface ModelPreferences {
    hints?: ModelHint[];
    costPriority?: number;
    speedPriority?: number;
    intelligencePriority?: number;
}

export interface ToolUseContent {
    _meta?: Record<string, unknown>;
    type: "tool_use";
    id: string;
    name: string;
    input: Record<string, unknown>;
}

export interface ToolResultContent {
    _meta?: Record<string, unknown>;
    type: "tool_result";
    toolUseId: string;
    content: ContentItem[];
    structuredContent?: unknown;
    isError?: boolean;
}

export type SamplingContent = TextContent | ImageContent | AudioContent | ToolUseContent | ToolResultContent;

export interface SamplingMessage {
    _meta?: Record<string, unknown>;
    role: "user" | "assistant";
    content: SamplingContent | SamplingContent[];
}

export type IncludeContext = "none" | "thisServer" | "allServers";

export interface CreateMessageParams {
    messages: SamplingMessage[];
    modelPreferences?: ModelPreferences;
    systemPrompt?: string;
    includeContext?: IncludeContext;
    temperature?: number;
    maxTokens: number;
    tools?: Tool[];
    toolChoice?: {
        mode: "auto" | "required" | "none";
    };
    stopSequences?: string[];
    metadata?: Record<string, unknown>;
}

export interface CreateMessageResult {
    _meta?: Record<string, unknown>;
    model: string;
    content: SamplingContent | SamplingContent[];
    role: "user" | "assistant";
    stopReason?: string;
}

export interface PromptReference {
    type: "ref/prompt";
    name: string;
}

export interface ResourceReference {
    type: "ref/resource";
    uri: string;
}

export interface CompleteArgument {
    name: string;
    value: string;
}

export interface CompleteParams {
    context?: {
        arguments?: Record<string, string>;
    };
    ref: PromptReference | ResourceReference;
    argument: CompleteArgument;
}

export interface Completion {
    values: string[];
    hasMore?: boolean;
    total?: number;
}

export interface CompleteResult extends ResultMetadata {
    completion: Completion;
}

export interface McpTransportClosedEvent {
    reason: Error;
    code?: number;
    signal?: NodeJS.Signals;
}

export interface McpTransport {
    readable: Readable;
    writable: Writable;
    closed: Promise<McpTransportClosedEvent>;
    closeReason?: Promise<Error>;
    dispose(reason?: Error): void;
    filterTools?(tools: Tool[], reset?: boolean): Tool[];
    completeInitialization?(options: { signal?: AbortSignal; timeoutMs: number; protocolVersion?: string }): Promise<void>;
}

export interface InMemoryServerTransport { readable: Readable; writable: Writable; }
export interface InMemoryTransportPair {
  clientTransport: McpTransport;
  serverTransport: InMemoryServerTransport;
}
export declare function createInMemoryTransportPair(): InMemoryTransportPair;
export type StdioSpawn = (command: string, args: ReadonlyArray<string>, options: SpawnOptions) => ChildProcessWithoutNullStreams;
export declare function defaultStdioSpawn(command: string, args: ReadonlyArray<string>, options: SpawnOptions): ChildProcessWithoutNullStreams;
export interface StdioTransportOptions {
  command: string;
  args?: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  spawn?: StdioSpawn;
}
export declare class StdioTransport implements McpTransport {
  readonly readable: Readable;
  readonly writable: Writable;
  readonly closed: Promise<McpTransportClosedEvent>;
  constructor(options: StdioTransportOptions);
  getStderrOutput(): string;
  dispose(reason?: Error): void;
}
import type { OAuthClientProvider } from "./oauth/index.js";
export type { OAuthClientProvider, OAuthClientProviderOptions, OAuthSessionStore, StoredOAuthSession } from "./oauth/index.js";
export type HttpTransportFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;
export declare class HttpTransportError extends Error {
  readonly status: number;
  readonly method: "GET" | "POST" | "DELETE";
  readonly rpcMethod?: string;
  constructor(message: string, status: number, method: "GET" | "POST" | "DELETE", rpcMethod?: string);
}
export interface HttpTransportOptions {
  url: string;
  mode?: "streamable-http" | "sse";
  headers?: RequestInit["headers"];
  fetch?: HttpTransportFetch;
  oauth?: OAuthClientProvider;
  oauthDiscoveryCache?: OAuthDiscoveryCache;
  onWarning?: (message: string) => void;
  maxResponseBytes?: number;
}
export declare function snapshotHttpTransportHeaders(headers?: RequestInit["headers"]): Headers;
export declare class HttpTransport implements McpTransport {
  readonly readable: Readable;
  readonly writable: Writable;
  readonly closed: Promise<McpTransportClosedEvent>;
  readonly closeReason: Promise<Error>;
  constructor(options: HttpTransportOptions);
  filterTools(tools: Tool[], reset?: boolean): Tool[];
  completeInitialization(options: { signal?: AbortSignal; timeoutMs: number; protocolVersion?: string }): Promise<void>;
  dispose(reason?: Error): void;
}
export declare class McpClient {
  listSkills(params?: PaginatedParams, options?: { signal?: AbortSignal }): Promise<ListSkillsResult>;
  getSkill(params: { uri: string }, options?: { signal?: AbortSignal }): Promise<GetSkillResult>;
  readResourceDirectory(params: { uri: string; cursor?: string }, options?: { signal?: AbortSignal }): Promise<ReadResourceDirectoryResult>;
  constructor(options: McpClientOptions);
  readonly state: "disconnected" | "initializing" | "ready" | "closed";
  readonly serverCapabilities: ServerCapabilities | null;
  readonly serverInfo: Implementation | null;
  readonly instructions: string | undefined;
  connect(transport: McpTransport, options?: { signal?: AbortSignal }): Promise<ConnectResult>;
  listTools(params?: PaginatedParams, options?: { signal?: AbortSignal }): Promise<PaginatedResult & { tools: Tool[] }>;
  callTool(params: CallToolParams, options?: CallToolOptions): Promise<CallToolResult>;
  listResources(params?: PaginatedParams, options?: { signal?: AbortSignal }): Promise<PaginatedResult & { resources: Resource[] }>;
  listResourceTemplates(params?: PaginatedParams, options?: { signal?: AbortSignal }): Promise<PaginatedResult & { resourceTemplates: ResourceTemplate[] }>;
  readResource(params: ReadResourceParams, options?: { signal?: AbortSignal }): Promise<CacheableResultMetadata & { contents: ResourceContents[] }>;
  listenNotifications(filter: NotificationFilter, options?: SubscriptionOptions): Promise<McpSubscription>;
  subscribe(uri: string, options?: { signal?: AbortSignal }): Promise<void>;
  unsubscribe(uri: string, options?: { signal?: AbortSignal }): Promise<void>;
  listPrompts(params?: PaginatedParams, options?: { signal?: AbortSignal }): Promise<PaginatedResult & { prompts: Prompt[] }>;
  getPrompt(params: GetPromptParams, options?: { signal?: AbortSignal }): Promise<GetPromptResult>;
  complete(params: CompleteParams, options?: { signal?: AbortSignal }): Promise<CompleteResult>;
  setLogLevel(level: LogLevel, options?: { signal?: AbortSignal }): Promise<void>;
  cancel(requestId: RequestId, reason?: string): Promise<void>;
  sendRootsChanged(): Promise<void>;
  ping(options?: { signal?: AbortSignal }): Promise<void>;
  close(): Promise<void>;
}

export interface NotificationFilter {
  toolsListChanged?: boolean;
  promptsListChanged?: boolean;
  resourcesListChanged?: boolean;
  resourceSubscriptions?: string[];
}
export interface SubscriptionOptions { signal?: AbortSignal; }
export interface McpSubscription {
  readonly id: RequestId;
  readonly notifications: NotificationFilter;
  readonly closed: Promise<void>;
  cancel(): void;
}

export interface McpClientConnection {
  connect(transport: McpTransport): Promise<void>;
  close(): Promise<void>;
}
export interface SdkTestPair<TClient extends McpClientConnection> {
  client: TClient;
  cleanup(): Promise<void>;
}
// Match the public server contract without requiring native diagnostic session methods.
interface TestPairServer extends Omit<Server,
  "tool" | "registerTool" | "prompt" | "skills" | "resource" | "resourceTemplate" | "method" | "createMessageSession" | "connectSDK"
> {
  tool<T, TOut = never>(
    name: string,
    description: string,
    inputSchema: import("tiny-stdio-mcp-server-rust").TypedSchema<T>,
    handler: import("tiny-stdio-mcp-server-rust").ToolHandler<T, TOut>,
    outputSchema?: import("tiny-stdio-mcp-server-rust").TypedOutputSchema<TOut>
  ): TestPairServer;
  registerTool<T, TOut = never>(
    definition: Omit<import("tiny-stdio-mcp-server-rust").ToolDefinition<T, TOut>, "handler">,
    handler: import("tiny-stdio-mcp-server-rust").ToolHandler<T, TOut>
  ): TestPairServer;
  prompt(...args: Parameters<Server["prompt"]>): TestPairServer;
  skills(...args: Parameters<Server["skills"]>): TestPairServer;
  resource(...args: Parameters<Server["resource"]>): TestPairServer;
  resourceTemplate(...args: Parameters<Server["resourceTemplate"]>): TestPairServer;
  method(...args: Parameters<Server["method"]>): TestPairServer;
  createMessageSession(...args: Parameters<Server["createMessageSession"]>):
    Pick<ReturnType<Server["createMessageSession"]>, "handleMessage" | "close">;
  connectSDK(transport: import("tiny-stdio-mcp-server-rust").SDKTransport): Promise<void>;
}
export declare function createSdkTestPair<TClient extends McpClientConnection>(
  server: { connect(transport: unknown): Promise<void> },
  createClient: () => TClient
): Promise<SdkTestPair<TClient>>;
export declare function createTestPair<TClient extends McpClientConnection>(
  server: TestPairServer,
  createClient: () => TClient
): Promise<SdkTestPair<TClient>>;
export interface OAuthUnauthorizedChallenge {
  scheme: "Bearer";
  params: Record<string, string>;
  raw: string;
}
export declare function parseBearerWwwAuthenticateHeader(headerValue: string | null): OAuthUnauthorizedChallenge | null;
export type OAuthMetadataFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;
export declare function fetchMcpResponse(fetchImpl: OAuthMetadataFetch, input: string | URL, init?: RequestInit): Promise<Response>;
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
export interface OAuthDiscoveryCache {
  get(resourceUrl: string): OAuthDiscoveryResult | null | undefined | Promise<OAuthDiscoveryResult | null | undefined>;
  set(resourceUrl: string, value: OAuthDiscoveryResult): void | Promise<void>;
  delete?(resourceUrl: string): void | Promise<void>;
}
export interface OAuthMetadataDiscoveryOptions { fetch?: OAuthMetadataFetch; cache?: OAuthDiscoveryCache; }
export interface OAuthMetadataLookupOptions { expectedIssuer?: string; resourceMetadataUrl?: string | URL; signal?: AbortSignal; }
export type OAuthMetadataFailureReason = "invalid-metadata" | "issuer-mismatch" | "pkce-unsupported"
  | "response-type-unsupported" | "invalid-endpoint" | "invalid-json" | "http-error" | "network-error";
export type OAuthMetadataFailureCategory = "validation" | "json" | "http" | "network";
export interface OAuthMetadataFailure {
  readonly phase: "protected-resource" | "authorization-server";
  readonly category: OAuthMetadataFailureCategory;
  readonly reason: OAuthMetadataFailureReason;
  readonly status?: number;
}
export declare class OAuthMetadataError extends Error {
  readonly phase: "protected-resource" | "authorization-server";
  readonly status?: number;
  readonly category: OAuthMetadataFailureCategory;
  readonly reason: OAuthMetadataFailureReason;
  readonly failures: readonly OAuthMetadataFailure[];
  constructor(phase: "protected-resource" | "authorization-server", message: string, status?: number,
    reason?: OAuthMetadataFailureReason, failures?: readonly OAuthMetadataFailure[]);
  static is(value: unknown): value is OAuthMetadataError;
}
export declare class OAuthMetadataDiscovery {
  constructor(options?: OAuthMetadataDiscoveryOptions);
  discover(resourceUrl: string | URL, options?: OAuthMetadataLookupOptions): Promise<OAuthDiscoveryResult>;
}
export declare function discoverOAuthMetadata(resourceUrl: string | URL, options?: OAuthMetadataDiscoveryOptions & OAuthMetadataLookupOptions): Promise<OAuthDiscoveryResult>;
export declare function resolveAuthorizationServerMetadataUrl(issuer: string | URL): string;
export declare function resolveProtectedResourceMetadataUrl(resourceUrl: string | URL, resourceMetadataUrl?: string | URL): string;

export declare const MCP_PROTOCOL_VERSIONS: readonly ["2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"];
export type McpProtocolVersion = typeof MCP_PROTOCOL_VERSIONS[number];

import type { ListSkillsResult, GetSkillResult, ReadResourceDirectoryResult } from "tiny-stdio-mcp-server-rust";
export type { Skill, SkillResource, ListSkillsResult, GetSkillResult, ReadResourceDirectoryResult } from "tiny-stdio-mcp-server-rust";
