import { type ByteSource } from "safe-bash-contracts";
import { CurlError,type HttpTransport } from "./types.js";
import { curlRequestTarget } from "./url.js";
import { scheduleNetworkDeadline } from "./deadline.js";
import { withSignal } from "./shared.js";

export interface FetchTransportOptions {
  /** Must honor RequestInit overrides, including credentials: "omit". */
  readonly fetch?: typeof globalThis.fetch;
  /** Override the supplied Fetch implementation's decoding behavior. Native Bun defaults to encoded bytes. */
  readonly contentDecoded?: boolean;
}

function requestBody(source: ByteSource | undefined, signal: AbortSignal): ReadableStream<Uint8Array> | undefined {
  if (!source) return undefined;
  const iterator = source[Symbol.asyncIterator]();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        signal.throwIfAborted();
        const next = await iterator.next();
        if (next.done) controller.close();
        // Fetch can retain the bytes after the producer reuses its borrowed chunk.
        else controller.enqueue(Uint8Array.from(next.value));
      } catch (error) { controller.error(error); }
    },
    async cancel(reason) { await iterator.return?.(reason); },
  }, { highWaterMark: 0 });
}

export function createFetchTransport(options: FetchTransportOptions = {}): HttpTransport {
  const fetchRequest = options.fetch ?? globalThis.fetch;
  if (typeof fetchRequest !== "function") throw new TypeError("Fetch is unavailable");
  // Bun leaves stacked encodings untouched. Request encoded bytes consistently
  // so the engine can decode every layer without guessing from response headers.
  const encodedBunFetch = !options.fetch && "Bun" in globalThis && options.contentDecoded !== true;
  const transport: HttpTransport = async input => {
    input.signal.throwIfAborted();
    if (input.connectTimeoutMs !== undefined) throw new CurlError(2, "Fetch transport cannot enforce exact connection timeout");
    if (input.insecure) throw new CurlError(2, "Fetch transport cannot disable TLS verification");
    if (input.ca !== undefined) throw new CurlError(2, "Fetch transport cannot enforce request CA trust");
    if (input.httpVersion !== undefined) throw new CurlError(2, "Transport cannot enforce requested HTTP version");
    if (input.ignoreContentLength) throw new CurlError(2, "Transport cannot enforce ignored Content-Length");
    const url = new URL(input.url);
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new CurlError(1, "Unsupported protocol");
    if (input.denyPrivateNetworks === true) throw new CurlError(7, "Fetch transport cannot enforce private-network denial");
    if (curlRequestTarget(input.url, true) !== url.pathname + url.search) {
      throw new CurlError(2, "Fetch transport cannot preserve the literal request target");
    }
    if (input.body && ["GET", "HEAD"].includes(input.method.toUpperCase())) {
      throw new CurlError(2, "Fetch transport cannot send GET/HEAD request bodies");
    }
    const stopped = new AbortController();
    const signal = AbortSignal.any([input.signal, stopped.signal]);
    let body: ReadableStream<Uint8Array> | undefined;
    // Cleanup must be registered before the request settles, so assignment happens afterward.
    let response: Response | undefined;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let disposal: Promise<void> | undefined;
    const cancelDeadline = scheduleNetworkDeadline(input.responseHeaderTimeoutMs && input.responseHeaderTimeoutMs > 0
      ? input.responseHeaderTimeoutMs : Infinity, () => stopped.abort(new CurlError(28, "Response headers timed out")));
    const dispose = (): Promise<void> => {
      // Share completion before abort or cancellation can re-enter cleanup.
      disposal ??= Promise.resolve().then(async () => {
        try {
          if (body && !body.locked) await body.cancel();
        } catch { /* Preserve the request error if the upload producer cannot be retired. */ }
        try {
          await (reader ? reader.cancel() : response?.body?.cancel());
        } catch { /* Cancellation errors must not prevent releasing the owned lock. */ }
        finally { reader?.releaseLock(); reader = undefined; }
      });
      cancelDeadline();
      stopped.abort();
      return disposal;
    };
    try {
      input.registerCleanup?.(dispose);
      body = requestBody(input.body, signal);
      const headers = new Headers();
      for (const [name, value] of input.headers) headers.append(name, value);
      const request = new Request(url, {
        method: input.method,
        headers,
        body,
        credentials: "omit",
        redirect: "manual",
        signal,
        ...(body ? { duplex: "half" } : {}),
      } as RequestInit & { duplex?: "half" });
      response = await withSignal(async () => {
        signal.throwIfAborted();
        // Bun 1.4.2 reports Request.credentials as "include" even when constructed with "omit".
        const received = await fetchRequest(request, { credentials: "omit", ...(encodedBunFetch ? { decompress: false } : {}) });
        if (signal.aborted) {
          void received.body?.cancel().catch(() => undefined);
          signal.throwIfAborted();
        }
        return received;
      }, signal);
    } catch (error) {
      await dispose();
      throw error;
    } finally { cancelDeadline(); }
    reader = response.body?.getReader();
    const responseBody: ByteSource = (async function* () {
      try {
        while (reader) {
          input.signal.throwIfAborted();
          const next = await reader.read();
          if (next.done) return;
          yield next.value;
        }
      } finally { await dispose(); }
    })();
    return {
      status: response.status,
      statusText: response.statusText,
      headers: [...response.headers.entries()],
      body: responseBody,
      contentDecoded: (options.contentDecoded ?? !encodedBunFetch) && (response.headers.get("content-encoding") ?? "")
        .split(",").some(encoding => encoding.trim() !== "" && encoding.trim().toLowerCase() !== "identity"),
      dispose,
    };
  };
  return Object.assign(transport, { supportsResponseHeaderTimeout: true as const });
}
