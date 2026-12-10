import { HttpTransport, HttpTransportError, McpClient, type McpClientOptions, type ConnectResult } from "tiny-mcp-client";
import type { RemoteMcpServer, SchemaFetchOptions } from "./schema.js";
import { preflightRemoteMcpServers, snapshotRemoteMcpServer } from "./schema.js";
import { snapshotRemoteMcpSchemaOptions } from "./schema-options.js";

function positiveLimit(value: number, name: string): number {
  if (value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) throw new Error(`${name} must be a positive safe integer`);
  return value;
}

export function remoteLimits(options: SchemaFetchOptions) {
  const requestTimeoutMs = positiveLimit(options.requestTimeoutMs ?? Infinity, "requestTimeoutMs");
  if (requestTimeoutMs !== Infinity && requestTimeoutMs > 2_147_483_647) throw new Error("requestTimeoutMs must not exceed 2147483647");
  return {
    maxPages: positiveLimit(options.maxPages ?? Infinity, "maxPages"),
    maxTools: positiveLimit(options.maxTools ?? Infinity, "maxTools"),
    maxResponseBytes: positiveLimit(options.maxResponseBytes ?? Infinity, "maxResponseBytes"),
    requestTimeoutMs
  };
}

/** Own connection negotiation and cleanup for a single schema or tool operation. */
export async function withRemoteMcpClient<T>(
  server: RemoteMcpServer,
  options: SchemaFetchOptions & Pick<McpClientOptions, "onProgress">,
  operation: (client: McpClient, limits: ReturnType<typeof remoteLimits>, connection: ConnectResult) => Promise<T>,
  mode: "streamable-http" | "sse" = server.transport === "sse" ? "sse" : "streamable-http"
): Promise<T> {
  options.signal?.throwIfAborted();
  options = snapshotRemoteMcpSchemaOptions(options);
  preflightRemoteMcpServers([server], options);
  server = snapshotRemoteMcpServer(server);
  const limits = remoteLimits(options);
  const identity = { name: server.name, url: server.url };
  const client = new McpClient({
    clientInfo: { name: "safe-bash-mcp", version: "0.0.1" },
    ...(server.protocolVersion === undefined ? {} : { protocolVersion: server.protocolVersion }),
    requestTimeoutMs: limits.requestTimeoutMs,
    ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
    capabilities: { elicitation: { form: {}, url: {} } },
    onElicitationRequest: (params, context) => {
      if (options.onElicitationRequest !== undefined)
        return options.onElicitationRequest(params, { ...context, server: { ...identity } });
      options.onWarning?.("Remote MCP requested input; provide onElicitationRequest to handle it.");
      return { action: "decline" };
    }
  });
  const transport = new HttpTransport({
    url: server.url, mode, headers: server.headers, ...(server.oauth === undefined ? {} : { oauth: server.oauth }),
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }), ...(options.oauthDiscoveryCache === undefined ? {} : { oauthDiscoveryCache: options.oauthDiscoveryCache }),
    ...(options.onWarning === undefined ? {} : { onWarning: options.onWarning }), maxResponseBytes: limits.maxResponseBytes
  });
  try {
    let connection: ConnectResult;
    if (server.tools !== undefined && transport.filterTools([...server.tools]).length !== server.tools.length)
      throw new Error("Unsupported MCP parameter header metadata in supplied schemas");
    try {
      connection = await client.connect(transport, options.signal === undefined ? {} : { signal: options.signal });
    } catch (primaryError) {
      options.signal?.throwIfAborted();
      if (server.transport !== undefined || server.protocolVersion === "2026-07-28" || mode !== "streamable-http" ||
          !(primaryError instanceof HttpTransportError) || primaryError.method !== "POST" ||
          (primaryError.rpcMethod !== undefined && primaryError.rpcMethod !== "initialize" && primaryError.rpcMethod !== "server/discover") ||
          (primaryError.status !== 404 && primaryError.status !== 405)) throw primaryError;
      await client.close();
      transport.dispose();
      await transport.closed;
      options.signal?.throwIfAborted();
      try { return await withRemoteMcpClient(server, options, operation, "sse"); }
      catch (fallbackError) {
        options.signal?.throwIfAborted();
        throw new AggregateError([primaryError, fallbackError], "Remote MCP HTTP and legacy SSE connection failed", { cause: primaryError });
      }
    }
    return await operation(client, limits, connection);
  } finally {
    await client.close();
    transport.dispose();
    await transport.closed;
  }
}
