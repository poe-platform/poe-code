import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import type { CurlArguments } from "./args.js";
import { createFetchTransport } from "./fetch-transport.js";
import { createTransferCommand } from "./transfer.js";
import type { NetworkCommandsOptions } from "./types.js";

// gzip("hello\n"): the encoded representation is 26 bytes, the decoded body is 6.
const gzip = Uint8Array.from(Buffer.from("H4sIAAAAAAAAA8tIzcnJ5wIAIDA6NgYAAAA=", "base64"));

async function run(options: NetworkCommandsOptions, args: Partial<CurlArguments> = {}) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/response", new TextEncoder().encode("original"));
  const command = createTransferCommand({ authorize: () => true, ...options }, {
    name: "curl", help: "", version: "", status: code => code,
    parse: (_context, limits) => ({
      urls: ["https://example.test/"], data: [], headers: [], include: false, head: false, get: false,
      location: false, remoteName: false, fail: false, failWithBody: false,
      silent: false, showError: false, verbose: false, globoff: true, help: false,
      version: false, retries: 0, retryDelayMs: 0, maxTimeMs: Infinity,
      maxRedirects: limits.maxRedirects, maxFileSize: limits.maxDownloadBytes, ...args,
      ...(args.output ? { outputs: [{ output: args.output, remoteName: false }] } : {}),
    }),
  });
  const output: Uint8Array[] = [];
  let stderr = "";
  const result = await command.execute({
    command: "curl", args: [], cwd: "/", env: {}, fs, stdin: toByteSource(""),
    stdout: { async write(bytes) { output.push(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  return { ...result, stdout: Buffer.concat(output), stderr, file: await readFuseFile(fs, "/response") };
}

for (const encoding of [undefined, "identity", "gzip"]) test(`Fetch identifies decoded content for ${encoding ?? "plain"} responses`, async () => {
  const transport = createFetchTransport({ fetch: async () => new Response("hello\n", {
    headers: encoding ? { "content-encoding": encoding } : {},
  }) });
  const response = await transport({ url: "https://example.test/", method: "GET", headers: [], signal: new AbortController().signal });
  assert.equal(response.contentDecoded, encoding === "gzip");
  assert.equal(response.httpVersion, undefined);
  await response.dispose();
});

for (const compressed of [false, true]) test(`curl requests ${compressed ? "supported encodings" : "identity"} through Fetch`, async () => {
  let accepted: string | null = null;
  const result = await run({ transport: createFetchTransport({ fetch: async input => {
    accepted = (input as Request).headers.get("accept-encoding");
    return new Response("hello\n");
  } }) }, { compressed });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.toString(), "hello\n");
  assert.equal(accepted, compressed ? "gzip, deflate" : "identity");
});

test("Fetch does not invent an HTTP version in headers or write-out", async () => {
  const result = await run({ transport: createFetchTransport({ fetch: async () => new Response("hello\n", { statusText: "OK" }) }) }, {
    include: true, writeOut: "version=%{http_version};size=%{size_download}",
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.toString().startsWith("HTTP 200 OK\r\n"));
  assert.ok(result.stdout.toString().endsWith("hello\nversion=;size=6"));
});

test("an explicit transport HTTP version is retained", async () => {
  const result = await run({ transport: async () => ({ status: 200, statusText: "OK", httpVersion: "2", headers: [], body: toByteSource("hello\n"), dispose: async () => {} }) }, {
    include: true, writeOut: "version=%{http_version};size=%{size_download}",
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.toString(), "HTTP/2 200 OK\r\n\r\nhello\nversion=2;size=6");
});

for (const args of [{}, { raw: true }, { raw: true, compressed: true }]) test(`decoded Fetch body cannot replace encoded output: ${JSON.stringify(args)}`, async () => {
  let cancelled = 0;
  const result = await run({ transport: createFetchTransport({ fetch: async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode("hello\n")); },
    pull(controller) { controller.close(); },
    cancel() { cancelled++; },
  }), { headers: { "content-encoding": "gzip", "content-length": "26" } }) }) }, { output: "/response", ...args });
  assert.equal(result.exitCode, 61, result.stderr);
  assert.match(result.stderr, /cannot preserve encoded response bytes/);
  assert.equal(result.stdout.length, 0);
  assert.equal(new TextDecoder().decode(result.file), "original");
  assert.equal(cancelled, 1);
});

for (const length of [undefined, "26"]) test(`decoded Fetch download reports ${length ?? "unknown"} wire size`, async () => {
  const result = await run({ transport: createFetchTransport({ fetch: async () => new Response("hello\n", {
    headers: { "content-encoding": "gzip", ...(length ? { "content-length": length } : {}) },
  }) }) }, { compressed: true, writeOut: "size=%{size_download}" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.toString(), `hello\nsize=${length ?? ""}`);
});

test("plain Fetch responses still validate Content-Length", async () => {
  const result = await run({ transport: createFetchTransport({ fetch: async () => new Response("hello\n", { headers: { "content-length": "8" } }) }) });
  assert.equal(result.exitCode, 18, result.stderr);
  assert.equal(result.stdout.toString(), "hello\n");
});

test("curl accepts an explicit nonzero range without resuming", async () => {
  const result = await run({ transport: async request => {
    assert.ok(request.headers.some(([name, value]) => name === "Range" && value === "bytes=1-3"));
    return { status: 206, statusText: "Partial Content", headers: [["Content-Range", "bytes 1-3/8"], ["Content-Length", "3"]],
      body: toByteSource("lph"), async dispose() {},
    };
  } }, { range: "1-3" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.toString(), "lph");
});

for (const raw of [false, true]) test(`encoded transport preserves wire size with raw=${raw}`, async () => {
  const result = await run({ transport: createFetchTransport({ contentDecoded: false, fetch: async () => new Response(gzip, {
    headers: { "content-encoding": "gzip", "content-length": String(gzip.length) },
  }) }) }, { compressed: true, raw, output: "/response", writeOut: "%{size_download}" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.file, raw ? gzip : new TextEncoder().encode("hello\n"));
  assert.equal(result.stdout.toString(), String(gzip.length));
});

for (const encoding of ["br", "zstd"]) test(`unsupported explicit ${encoding} decoding fails`, async () => {
  const result = await run({ transport: createFetchTransport({ contentDecoded: false, fetch: async () => new Response("encoded", {
    headers: { "content-encoding": encoding },
  }) }) }, { compressed: true });
  assert.equal(result.exitCode, 61, result.stderr);
  assert.match(result.stderr, /Unsupported content encoding/);
  assert.equal(result.stdout.length, 0);
});

test("transparent decoding still respects the decoded byte quota", async () => {
  const result = await run({ limits: { maxDownloadBytes: 5 }, transport: createFetchTransport({ fetch: async () => new Response("hello\n", {
    headers: { "content-encoding": "gzip", "content-length": "4" },
  }) }) }, { compressed: true, writeOut: "size=%{size_download}" });
  assert.equal(result.exitCode, 63, result.stderr);
  assert.equal(result.stdout.toString(), "size=");
});

test("custom Accept-Encoding overrides the identity default", async () => {
  const result = await run({ transport: createFetchTransport({ fetch: async input => {
    assert.equal((input as Request).headers.get("accept-encoding"), "gzip");
    return new Response("hello\n");
  } }) }, { headers: [["Accept-Encoding", "gzip"]] });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.toString(), "hello\n");
});

test("unrequested compression is preserved by an encoded-body transport", async () => {
  const result = await run({ transport: createFetchTransport({ contentDecoded: false, fetch: async () => new Response(gzip, {
    headers: { "content-encoding": "gzip", "content-length": String(gzip.length) },
  }) }) });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(new Uint8Array(result.stdout), gzip);
});

test("a partial decoded response cannot claim its complete encoded Content-Length", async () => {
  const result = await run({ transport: async () => ({
    status: 200, statusText: "OK", headers: [["content-length", "26"], ["content-encoding", "gzip"]], contentDecoded: true,
    body: (async function* () { yield new TextEncoder().encode("hel"); throw new Error("connection lost"); })(),
    dispose: async () => {},
  }) }, { compressed: true, writeOut: "size=%{size_download}" });
  assert.equal(result.exitCode, 56, result.stderr);
  assert.equal(result.stdout.toString(), "helsize=");
});

test("HEAD does not require encoded body access", async () => {
  const result = await run({ transport: createFetchTransport({ fetch: async () => new Response(null, {
    statusText: "OK", headers: { "content-encoding": "gzip", "content-length": "26" },
  }) }) }, { head: true, raw: true, writeOut: "size=%{size_download}" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.toString().startsWith("HTTP 200 OK\r\n"));
  assert.ok(result.stdout.toString().endsWith("\r\n\r\nsize=0"));
});

for (const invalid of [
  { status: 99 }, { statusText: "OK\r\nInjected: value" }, { httpVersion: "invalid" },
  { headers: [["Invalid Header", "value"]] as [string, string][] },
]) test(`malformed HTTP metadata is a protocol failure: ${JSON.stringify(invalid)}`, async () => {
  let disposed = 0;
  const result = await run({ transport: async () => ({
    status: 200, statusText: "OK", headers: [], body: toByteSource("untrusted"),
    async dispose() { disposed++; }, ...invalid,
  }) }, { output: "/response" });
  assert.equal(result.exitCode, 8, result.stderr);
  assert.ok(result.stderr.includes("Invalid HTTP response"));
  assert.equal(result.stdout.length, 0);
  assert.equal(new TextDecoder().decode(result.file), "original");
  assert.equal(disposed, 1);
});

for (const [code, expected] of [["HPE_INVALID_HEADER_TOKEN", 8], ["ECONNRESET", 56], ["CERT_HAS_EXPIRED", 60]] as const) {
  for (const wrapped of [false, true]) test(`transport error ${code}, Fetch wrapper=${wrapped}`, async () => {
    const cause = Object.assign(new Error("transport failed"), { code });
    const result = await run({ transport: createFetchTransport({ fetch: async () => {
      throw wrapped ? new TypeError("fetch failed", { cause }) : cause;
    } }) });
    assert.equal(result.exitCode, expected, result.stderr);
    assert.equal(result.stdout.length, 0);
  });
}

for (const [code, exitCode, message] of [
  ["ENOTFOUND", 6, "Could not resolve host"],
  ["ECONNREFUSED", 7, "Failed to connect"],
  ["CERT_HAS_EXPIRED", 60, "TLS certificate verification failed"],
  ["UNKNOWN", 56, "Network transfer failed"],
] as const) for (const nested of [false, true]) test(`Fetch ${nested ? "nested" : "direct"} ${code} retains its diagnostic`, async () => {
  let calls = 0;
  const result = await run({ transport: createFetchTransport({ fetch: async () => {
    calls++;
    const error = Object.assign(new Error("transport failed"), { code });
    throw nested ? new TypeError("fetch failed", { cause: error }) : error;
  } }) }, { output: "/response", retries: 1, retryDelayMs: 1 });
  assert.equal(result.exitCode, exitCode);
  assert.equal(result.stderr, `curl: (${exitCode}) ${message}\n`);
  assert.equal(result.stdout.length, 0);
  assert.equal(new TextDecoder().decode(result.file), "original");
  assert.equal(calls, 1, "selective transport retries remain opt-in");
});
