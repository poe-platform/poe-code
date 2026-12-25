import { validateHeaderName, validateHeaderValue } from "node:http";
import type { Socket } from "node:net";
import { readBytes } from "../../contracts/index.js";
import { CurlError, type HttpRequest, type HttpResponse } from "./types.js";
import { withSignal } from "./shared.js";
import { curlRequestTarget } from "./url.js";

// HTTP/1.0 has no chunked request framing. Keep uploads streaming when their
// length is known; never buffer an unbounded upload to invent a Content-Length.
export async function requestHttp10(
  socket: Socket, input: HttpRequest, headers: Record<string, string[]>,
  maxHeaderBytes: number, dispose: () => Promise<void>,
): Promise<HttpResponse> {
  validateHeaderName(input.method);
  const target = curlRequestTarget(input.url, true);
  if (/[^\x21-\xff]|\x7f/.test(target)) throw new CurlError(3, "Invalid request target");
  if (headers["transfer-encoding"]) throw new CurlError(2, "HTTP/1.0 does not support Transfer-Encoding");
  const lengths = headers["content-length"];
  const uploadLength = lengths === undefined ? 0 : Number(lengths[0]);
  if (lengths && (lengths.length !== 1 || !/^\d+$/.test(lengths[0]!) || !Number.isSafeInteger(uploadLength))) {
    throw new CurlError(2, "Invalid Content-Length");
  }
  if (input.body && !lengths) throw new CurlError(2, "HTTP/1.0 upload requires Content-Length");
  headers.host ??= [new URL(input.url).host];
  // One request per connection, including when the caller supplied keep-alive.
  headers.connection = ["close"];
  const head = `${input.method} ${target} HTTP/1.0\r\n`
    + Object.entries(headers).flatMap(([name, values]) => values.map(value => `${name}: ${value}\r\n`)).join("") + "\r\n";
  const write = (chunk: Uint8Array): Promise<void> => withSignal(() => new Promise((resolve, reject) => {
    input.signal.throwIfAborted();
    socket.write(chunk, error => error ? reject(error) : resolve());
  }), input.signal);
  const upload = async (): Promise<void> => {
    await write(Buffer.from(head, "latin1"));
    let sent = 0;
    if (input.body) for await (const chunk of readBytes(input.body, input.signal)) {
      sent += chunk.byteLength;
      if (sent > uploadLength) throw new CurlError(26, "Upload exceeds Content-Length");
      await write(chunk);
    }
    if (sent !== uploadLength) throw new CurlError(26, "Upload shorter than Content-Length");
  };
  void upload().catch(error => socket.destroy(error instanceof Error ? error : new Error("Upload canceled")));

  const source = socket[Symbol.asyncIterator]();
  let pending: Buffer = Buffer.alloc(0);
  const read = async (): Promise<boolean> => {
    const next = await withSignal(() => source.next(), input.signal);
    if (next.done) return false;
    const chunk = next.value as Buffer;
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    return true;
  };
  let headerBytes = 0;
  const line = async (): Promise<string> => {
    while (true) {
      input.signal.throwIfAborted();
      const end = pending.indexOf("\r\n");
      if (headerBytes + (end < 0 ? pending.length : end + 2) > maxHeaderBytes) {
        throw new CurlError(63, "Response headers exceed limit");
      }
      if (end >= 0) {
        const value = pending.subarray(0, end).toString("latin1");
        pending = pending.subarray(end + 2);
        headerBytes += end + 2;
        return value;
      }
      if (!await read()) throw new CurlError(18, "Incomplete HTTP response headers");
    }
  };
  const readHeaders = async (): Promise<[string, string][]> => {
    const result: [string, string][] = [];
    for (let value = await line(); value !== ""; value = await line()) {
      const colon = value.indexOf(":");
      if (colon < 1) throw new CurlError(8, "Invalid HTTP response header");
      const name = value.slice(0, colon);
      const content = value.slice(colon + 1).trim();
      validateHeaderName(name);
      validateHeaderValue(name, content);
      result.push([name, content]);
    }
    return result;
  };
  let status: number;
  let statusText: string;
  let httpVersion: string;
  let responseHeaders: [string, string][];
  do {
    const statusLine = /^(HTTP\/1\.[01]) ([1-5]\d\d)(?: ([^\r\n]*))?$/.exec(await line());
    if (!statusLine) throw new CurlError(8, "Invalid HTTP response status");
    httpVersion = statusLine[1]!.slice(5);
    status = Number(statusLine[2]);
    statusText = statusLine[3] ?? "";
    responseHeaders = await readHeaders();
    if (status === 101) throw new CurlError(8, "HTTP protocol upgrade is unsupported");
  } while (status < 200);

  const values = (name: string): string[] => responseHeaders.filter(([key]) => key.toLowerCase() === name).map(([, value]) => value);
  const contentLengths = values("content-length");
  const transferEncodings = values("transfer-encoding");
  const length = contentLengths.length ? Number(contentLengths[0]) : undefined;
  if (contentLengths.length > 1 || (length !== undefined && (!/^\d+$/.test(contentLengths[0]!) || !Number.isSafeInteger(length)))) {
    throw new CurlError(8, "Invalid response Content-Length");
  }
  if (transferEncodings.length && (transferEncodings.length !== 1 || transferEncodings[0]!.toLowerCase() !== "chunked" || length !== undefined)) {
    throw new CurlError(8, "Invalid response Transfer-Encoding");
  }
  async function* take(count: number): AsyncGenerator<Uint8Array> {
    while (count > 0) {
      input.signal.throwIfAborted();
      if (!pending.length && !await read()) throw new CurlError(18, "Incomplete HTTP response body");
      const size = Math.min(count, pending.length);
      const chunk = pending.subarray(0, size);
      pending = pending.subarray(size);
      count -= size;
      yield chunk;
    }
  }
  const body = (async function* () {
    try {
      input.signal.throwIfAborted();
      if (input.method === "HEAD" || status === 204 || status === 304) return;
      if (transferEncodings.length) {
        while (true) {
          // Chunk metadata is bounded per chunk, independently of the payload.
          headerBytes = 0;
          const sizeLine = await line();
          const sizeToken = sizeLine.split(";", 1)[0]!;
          const size = Number.parseInt(sizeToken, 16);
          if (!/^[\da-f]+$/i.test(sizeToken) || !Number.isSafeInteger(size)) throw new CurlError(8, "Invalid HTTP chunk size");
          if (size === 0) { await readHeaders(); return; }
          yield* take(size);
          if (await line() !== "") throw new CurlError(8, "Invalid HTTP chunk terminator");
        }
      } else if (length !== undefined) {
        yield* take(length);
      } else {
        do {
          input.signal.throwIfAborted();
          if (pending.length) {
            const chunk = pending;
            pending = Buffer.alloc(0);
            yield chunk;
          }
        } while (await read());
      }
    } finally { await dispose(); }
  })();
  return { status, statusText, httpVersion, headers: responseHeaders, body, dispose };
}
