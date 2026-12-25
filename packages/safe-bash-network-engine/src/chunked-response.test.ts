import assert from "node:assert/strict";
import { createServer, type Socket } from "node:net";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createNodeHttpTransport } from "./node-transport.js";
import { createTransferCommand } from "./transfer.js";
import type { HttpTransport } from "./types.js";

async function serve(reply: (socket: Socket) => void, run: (url: string) => Promise<void>) {
  const sockets = new Set<Socket>();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.once("close", () => sockets.delete(socket));
    socket.once("data", () => reply(socket));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try { await run(`http://127.0.0.1:${address.port}/`); }
  finally {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

async function curl(url: string, transport: HttpTransport = createNodeHttpTransport()) {
  let stdout = "", stderr = "";
  const result = await createTransferCommand({ authorize: () => true, transport }, {
    name: "curl", help: "", version: "", status: code => code,
    parse: () => ({
      urls: [url], data: [], headers: [], include: false, head: false, get: false,
      location: false, remoteName: false, fail: false, failWithBody: false,
      silent: true, showError: true, verbose: false, globoff: true, help: false,
      version: false, retries: 0, retryDelayMs: 0, maxTimeMs: Infinity,
      maxRedirects: Infinity, maxFileSize: Infinity,
    }),
  }).execute({
    command: "curl", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

const chunkedHeaders = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n";

// Recorded curl 8.5.0 -q -sS: truncated chunk => 18, complete chunks => 0.
for (const [name, body, exitCode] of [
  ["truncated chunk", "6\r\nabc", 18],
  ["missing final chunk", "3\r\nabc\r\n", 18],
  ["complete chunks", "3\r\nabc\r\n0\r\n\r\n", 0],
  ["invalid chunk size", "z\r\nabc\r\n", 8],
] as const) test(`curl distinguishes ${name}`, async () => {
  await serve(socket => socket.end(chunkedHeaders + body), async url => {
    const result = await curl(url);
    assert.equal(result.exitCode, exitCode, result.stderr);
    if (exitCode === 0) assert.equal(result.stdout, "abc");
    if (exitCode === 18) assert.equal(result.stderr, "curl: (18) Partial HTTP response body\n");
    if (exitCode === 8) assert.equal(result.stderr, "curl: (8) Invalid HTTP response\n");
  });
});

test("curl retains partial-file status for a short Content-Length", async () => {
  await serve(socket => socket.end("HTTP/1.1 200 OK\r\nContent-Length: 6\r\nConnection: close\r\n\r\nabc"), async url => {
    assert.equal((await curl(url)).exitCode, 18);
  });
});

test("a connection closed before response headers remains a receive failure", async () => {
  await serve(socket => socket.end(), async url => {
    assert.equal((await curl(url)).exitCode, 56);
  });
});

test("close-delimited response bodies complete successfully", async () => {
  await serve(socket => socket.end("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\nabc"), async url => {
    assert.deepEqual(await curl(url), { exitCode: 0, stdout: "abc", stderr: "" });
  });
});

test("chunked responses stream before completion and retain caller cancellation", async () => {
  await serve(socket => socket.write(chunkedHeaders + "6\r\nabc"), async url => {
    const controller = new AbortController();
    const response = await createNodeHttpTransport()({ url, method: "GET", headers: [], signal: controller.signal });
    const body = response.body[Symbol.asyncIterator]();
    try {
      const first = await body.next();
      assert.equal(new TextDecoder().decode(first.value), "abc");
      const reason = new Error("caller canceled");
      controller.abort(reason);
      await assert.rejects(body.next(), error => error === reason);
    } finally { await response.dispose(); }
  });
});

for (const [code, expected] of [["ECONNRESET", 56], ["ECONNREFUSED", 7]] as const) {
  test(`unclassified transport ${code} remains ${expected}`, async () => {
    const result = await curl("http://example.test/", async () => {
      throw Object.assign(new Error("network failure"), { code });
    });
    assert.equal(result.exitCode, expected, result.stderr);
  });
}

test("an opaque chunked body read failure is not classified as partial framing", async () => {
  const result = await curl("http://example.test/", async () => ({
    status: 200, statusText: "OK", headers: [["Transfer-Encoding", "chunked"]],
    body: (async function* () { yield new TextEncoder().encode("abc"); throw new Error("read failed"); })(),
    async dispose() {},
  }));
  assert.equal(result.exitCode, 56, result.stderr);
});

test("a parser failure after streamed data takes precedence over the response abort", async () => {
  let peer!: Socket;
  await serve(socket => { peer = socket; socket.write(chunkedHeaders + "3\r\nabc\r\n"); }, async url => {
    const response = await createNodeHttpTransport()({ url, method: "GET", headers: [], signal: new AbortController().signal });
    const body = response.body[Symbol.asyncIterator]();
    try {
      assert.equal(new TextDecoder().decode((await body.next()).value), "abc");
      peer.end("z\r\n");
      await assert.rejects(body.next(), { code: "HPE_INVALID_CHUNK_SIZE" });
    } finally { await response.dispose(); }
  });
});
