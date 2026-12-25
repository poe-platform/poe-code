import { encodeBytes } from "../../byte-encoding.js";
import { scheduleNetworkDeadline } from "./deadline.js";
import { curlRequestTarget } from "./url.js";
import { request as httpRequest, validateHeaderName, validateHeaderValue, type ClientRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { lookup } from "node:dns/promises";
import { connect, isIP, type LookupFunction, type Socket } from "node:net";
import { connect as connectTls, checkServerIdentity, type PeerCertificate } from "node:tls";
import { requestHttp10 } from "./http10.js";
import { readBytes, type ByteSource } from "../../contracts/index.js";
import { CurlError, type HttpTransport } from "./types.js";
import { withSignal } from "./shared.js";
import { privateHostname } from "./private-address.js";

export interface NodeHttpTransportOptions {
  readonly ca?: string | Uint8Array | readonly (string | Uint8Array)[];
  readonly maxHeaderBytes?: number;
  readonly resolveAddress?: (hostname: string, signal: AbortSignal) => Promise<{ address: string; family: 4 | 6 }>;
}

export function createNodeHttpTransport(options: NodeHttpTransportOptions = {}): HttpTransport {
  const maxHeaderSize = options.maxHeaderBytes ?? Infinity;
  if (maxHeaderSize !== Infinity && (!Number.isSafeInteger(maxHeaderSize) || maxHeaderSize < 1)) throw new RangeError("Invalid header limit");
  const ca = Array.isArray(options.ca) ? [...options.ca] : options.ca;
  const resolveAddress = options.resolveAddress ?? (async (hostname: string) => lookup(hostname, { all: false }));
  const transport: HttpTransport = async input => {
    input.signal.throwIfAborted();
    const requestCa = input.ca === undefined ? ca : encodeBytes(input.ca);
    if (input.httpVersion !== undefined && input.httpVersion !== "1.1" && input.httpVersion !== "1.0") throw new CurlError(2, "Transport cannot enforce requested HTTP version");
    if (input.ignoreContentLength) throw new CurlError(2, "Transport cannot enforce ignored Content-Length");
    const url = new URL(input.url);
    if (!["http:", "https:"].includes(url.protocol)) throw new CurlError(1, "Unsupported protocol");
    const headers: Record<string, string[]> = Object.create(null) as Record<string, string[]>;
    for (const [name, value] of input.headers) {
      validateHeaderName(name);
      validateHeaderValue(name, value);
      (headers[name.toLowerCase()] ??= []).push(value);
    }
    // Node does not implicitly frame streamed bodies for every HTTP method.
    if (input.httpVersion !== "1.0" && input.body && !headers["content-length"] && !headers["transfer-encoding"]) {
      headers["transfer-encoding"] = ["chunked"];
    }
    const stopped = new AbortController();
    const signal = AbortSignal.any([input.signal, stopped.signal]);
    let cancelConnect: (() => void) | undefined;
    let request: ClientRequest | undefined;
    let requestFailure: Error | undefined;
    let socket: Socket | undefined;
    let finish: (() => void) | undefined;
    const closed = new Promise<void>(resolve => { finish = resolve; });
    let cleanup: Promise<void> | undefined;
    const dispose = (): Promise<void> => {
      cancelConnect?.();
      stopped.abort();
      cleanup ??= Promise.resolve().then(async () => {
        if (request || socket) { request?.destroy(); socket?.destroy(); await closed; }
      });
      return cleanup;
    };
    const hostname = url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
    let pinned: { lookup: LookupFunction; family: 4 | 6; autoSelectFamily: false } | undefined;
    try {
      input.registerCleanup?.(dispose);
      signal.throwIfAborted();
      if (input.connectTimeoutMs !== undefined) {
        if (!Number.isFinite(input.connectTimeoutMs) || input.connectTimeoutMs <= 0) {
          throw new CurlError(2, "Invalid connection timeout");
        }
        cancelConnect = scheduleNetworkDeadline(input.connectTimeoutMs, () => stopped.abort(new CurlError(28, "Connection timed out")));
      }
      if (input.denyPrivateNetworks === true) {
        if (privateHostname(url.hostname)) throw new CurlError(7, "Private network destination denied");
        const literalFamily = isIP(hostname);
        const candidate = literalFamily ? { address: hostname, family: literalFamily } : await withSignal(() => {
          signal.throwIfAborted();
          return resolveAddress(hostname, signal);
        }, signal);
        signal.throwIfAborted();
        const address = candidate?.address;
        const family = candidate?.family;
        if (typeof address !== "string" || (family !== 4 && family !== 6) || isIP(address) !== family) {
          throw new CurlError(7, "Invalid resolved network address");
        }
        const canonical = new URL(`http://${family === 6 ? `[${address}]` : address}/`).hostname;
        if (privateHostname(canonical)) throw new CurlError(7, "Private network destination denied");
        const pinnedLookup: LookupFunction = (_hostname, lookupOptions, callback) => {
          if (lookupOptions.all) callback(null, [{ address, family }]);
          else callback(null, address, family);
        };
        pinned = { lookup: pinnedLookup, family, autoSelectFamily: false };
      }
      signal.throwIfAborted();
    } catch (error) {
      await dispose();
      throw error;
    }
    try {
    if (input.httpVersion === "1.0") {
      const connection = { host: hostname, port: Number(url.port || (url.protocol === "https:" ? 443 : 80)), signal, ...pinned };
      socket = url.protocol === "https:" ? connectTls({
        ...connection,
        ...(requestCa === undefined ? {} : { ca: requestCa as NonNullable<import("node:tls").ConnectionOptions["ca"]> }),
        servername: isIP(hostname) ? "" : hostname,
        rejectUnauthorized: !input.insecure,
        checkServerIdentity: (_servername, certificate) => checkServerIdentity(hostname, certificate),
      }) : connect(connection);
      socket.on("error", error => stopped.abort(error));
      socket.on("close", () => { finish?.(); });
      socket.once(url.protocol === "https:" ? "secureConnect" : "connect", () => cancelConnect?.());
      return await requestHttp10(socket, { ...input, signal }, headers, maxHeaderSize, dispose);
    }
    return await withSignal(() => new Promise((resolve, reject) => {
      signal.throwIfAborted();
      request = (url.protocol === "https:" ? httpsRequest : httpRequest)(url, {
        method: input.method,
        path: curlRequestTarget(input.url, true),
        headers: headers.host?.length === 1 ? { ...headers, host: headers.host[0]! } : headers,
        signal, maxHeaderSize: Number.isFinite(maxHeaderSize) ? maxHeaderSize : Number.MAX_SAFE_INTEGER, agent: false,
        ...(requestCa === undefined ? {} : { ca: requestCa as NonNullable<import("node:https").RequestOptions["ca"]> }),
        ...(input.ca === undefined ? {} : { rejectUnauthorized: true }),
        ...pinned,
        ...(url.protocol === "https:" ? {
          servername: isIP(hostname) ? "" : hostname,
          rejectUnauthorized: !input.insecure,
          checkServerIdentity: (_servername: string, certificate: PeerCertificate) => checkServerIdentity(hostname, certificate),
        } : {}),
      }, response => {
        const responseHeaders: [string, string][] = [];
        for (let index = 0; index < response.rawHeaders.length; index += 2) {
          responseHeaders.push([response.rawHeaders[index]!, response.rawHeaders[index + 1]!]);
        }
        const body: ByteSource = (async function* () {
          try {
            for await (const chunk of response) {
              input.signal.throwIfAborted();
              yield new Uint8Array(chunk as Uint8Array);
            }
          } catch (error) {
            input.signal.throwIfAborted();
            // A parser/upload error can abort the response with a generic ECONNRESET.
            if (requestFailure) throw requestFailure;
            if (!response.complete && response.headers["transfer-encoding"]?.toLowerCase().split(",").at(-1)?.trim() === "chunked" &&
                error instanceof Error && "code" in error && error.code === "ECONNRESET") {
              throw new CurlError(18, "Partial HTTP response body");
            }
            throw error;
          } finally { response.destroy(); await dispose(); }
        })();
        resolve({
          status: response.statusCode ?? 0, statusText: response.statusMessage ?? "",
          httpVersion: response.httpVersion, headers: responseHeaders, body,
          async dispose() { response.destroy(); await dispose(); },
        });
      });
      request.maxHeadersCount = 0;
      request.on("error", error => { requestFailure = error; stopped.abort(error); reject(error); });
      request.on("close", () => { stopped.abort(); finish?.(); });
      request.once("socket", socket => {
        socket.once(url.protocol === "https:" ? "secureConnect" : "connect", () => cancelConnect?.());
      });
      const upload = async (): Promise<void> => {
        signal.throwIfAborted();
        if (input.body) for await (const chunk of readBytes(input.body, signal)) {
          await withSignal(() => new Promise<void>((done, failed) => {
            signal.throwIfAborted();
            request!.write(chunk, error => error ? failed(error) : done());
          }), signal);
        }
        signal.throwIfAborted();
        request!.end();
      };
      void upload().catch(error => request!.destroy(error instanceof Error ? error : new Error("Upload canceled")));
    }), signal);
    } catch (error) {
      await dispose();
      throw error;
    } finally { cancelConnect?.(); }
  };
  Object.defineProperty(transport, "supportsPrivateNetworkDeny", { value: true });
  Object.defineProperty(transport, "supportsConnectTimeout", { value: true });
  Object.defineProperty(transport, "supportsRequestCa", { value: true });
  Object.defineProperty(transport, "supportsInsecureTls", { value: true });
  Object.defineProperty(transport, "supportedHttpVersions", { value: Object.freeze(["1.0", "1.1"]) });
  return transport;
}
