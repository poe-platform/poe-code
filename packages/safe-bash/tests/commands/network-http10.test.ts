import assert from "node:assert/strict";
import { createServer, type Socket } from "node:net";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createServer as createTlsServer, type SecureContextOptions } from "node:tls";
import { setImmediate } from "node:timers/promises";
import { run } from "./network/helpers.js";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createNodeHttpTransport } from "../../src/commands/network/node.js";
import { collectBytes, toByteSource } from "../../src/contracts/index.js";

// Recorded with curl 8.5.0: curl -sS --http1.0 http://127.0.0.1:PORT/data.
const reference = { requestLine: "GET /data HTTP/1.0", exitCode: 0, bodyHex: "616c70686100ff0a" };

async function wireServer(reply: (socket: Socket, request: string) => void, tls?: SecureContextOptions) {
  const requests: string[] = [];
  const sockets = new Set<Socket>();
  const connection = (socket: Socket): void => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    let request = "";
    let replied = false;
    socket.on("data", chunk => {
      request += chunk.toString("latin1");
      const end = request.indexOf("\r\n\r\n");
      if (end < 0 || replied) return;
      const length = Number(/\r\ncontent-length: (\d+)/i.exec(request.slice(0, end))?.[1] ?? 0);
      if (request.length < end + 4 + length) return;
      replied = true;
      requests.push(request);
      reply(socket, request);
    });
  };
  const server = tls ? createTlsServer(tls, connection) : createServer(connection);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return {
    origin: `http://127.0.0.1:${address.port}`, requests,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

test("curl HTTP/1.0 sends the recorded request line and preserves binary output", async () => {
  const server = await wireServer(socket => socket.end(Buffer.concat([
    Buffer.from("HTTP/1.0 200 OK\r\nContent-Length: 8\r\n\r\n"), Buffer.from(reference.bodyHex, "hex"),
  ])));
  try {
    const result = await run(["-sS", "--http1.0", `${server.origin}/data`]);
    assert.equal(result.exitCode, reference.exitCode, result.stderr.toString());
    assert.equal(result.stdout.toString("hex"), reference.bodyHex);
    assert.equal(server.requests[0]?.split("\r\n")[0], reference.requestLine);
  } finally { await server.close(); }
});

for (const [name, response] of [
  ["EOF", "HTTP/1.0 200 OK\r\n\r\nalpha"],
  ["chunked", "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2;name=value\r\nal\r\n3\r\npha\r\n0\r\nX-Trailer: yes\r\n\r\n"],
  ["interim", "HTTP/1.1 100 Continue\r\n\r\nHTTP/1.0 200 OK\r\nContent-Length: 5\r\n\r\nalpha"],
] as const) test(`HTTP/1.0 reads ${name} response framing`, async () => {
  const server = await wireServer(socket => socket.end(response));
  try {
    const result = await run(["-sS", "--http1.0", server.origin]);
    assert.equal(result.exitCode, 0, result.stderr.toString());
    assert.equal(result.stdout.toString(), "alpha");
  } finally { await server.close(); }
});

test("HTTP/1.0 streams a known-length binary transport upload", async () => {
  const server = await wireServer((socket, request) => {
    const body = Buffer.from(request.slice(request.indexOf("\r\n\r\n") + 4), "latin1");
    socket.end(Buffer.concat([Buffer.from("HTTP/1.0 200 OK\r\nContent-Length: 8\r\n\r\n"), body]));
  });
  try {
    const response = await createNodeHttpTransport()({
      url: server.origin, method: "POST", httpVersion: "1.0", headers: [["Content-Length", "8"]],
      body: toByteSource(Buffer.from(reference.bodyHex, "hex")), signal: new AbortController().signal,
    });
    try {
      assert.equal(Buffer.from(await collectBytes(response.body, { maxBytes: 8 })).toString("hex"), reference.bodyHex);
      assert.equal(server.requests[0]?.split("\r\n")[0], "POST / HTTP/1.0");
      assert.ok(!server.requests[0]?.toLowerCase().includes("transfer-encoding"));
    } finally { await response.dispose(); }
  } finally { await server.close(); }
});

test("HTTP/1.0 downloads to the caller VFS and rejects unframed curl uploads", async () => {
  const server = await wireServer(socket => socket.end("HTTP/1.0 200 OK\r\nContent-Length: 5\r\n\r\nalpha"));
  try {
    const result = await run(["-sS", "--http1.0", "-o", "/work/data", server.origin]);
    assert.equal(result.exitCode, 0, result.stderr.toString());
    assert.equal(result.stdout.length, 0);
    assert.equal(Buffer.from(await readFuseFile(result.fs, "/work/data")).toString(), "alpha");
    const upload = await run(["-sS", "--http1.0", "--data-binary", "@-", server.origin], { stdin: "alpha" });
    assert.equal(upload.exitCode, 2);
    assert.match(upload.stderr.toString(), /requires Content-Length/);
    assert.equal(server.requests.length, 1);
  } finally { await server.close(); }
});

test("HTTP/1.0 authorizes every redirect and never contacts a denied origin", async () => {
  const denied = await wireServer(socket => socket.end("HTTP/1.0 200 OK\r\n\r\nsecret"));
  const allowed = await wireServer((socket, request) => socket.end(request.startsWith("GET /start ")
    ? "HTTP/1.0 302 Found\r\nLocation: /next\r\nContent-Length: 0\r\n\r\n"
    : `HTTP/1.0 302 Found\r\nLocation: ${denied.origin}/secret\r\nContent-Length: 0\r\n\r\n`));
  const authorized: string[] = [];
  try {
    const result = await run(["-sS", "--http1.0", "-L", `${allowed.origin}/start`], { options: {
      authorize: request => { authorized.push(request.url); return new URL(request.url).origin === allowed.origin; },
    } });
    assert.notEqual(result.exitCode, 0);
    assert.deepEqual(authorized, [`${allowed.origin}/start`, `${allowed.origin}/next`, `${denied.origin}/secret`]);
    assert.deepEqual(allowed.requests.map(request => request.split("\r\n")[0]), ["GET /start HTTP/1.0", "GET /next HTTP/1.0"]);
    assert.deepEqual(denied.requests, []);
  } finally { await allowed.close(); await denied.close(); }
});

test("HTTP/1.0 enforces the download budget", async () => {
  const server = await wireServer(socket => socket.end("HTTP/1.0 200 OK\r\nContent-Length: 5\r\n\r\nalpha"));
  try {
    const download = await run(["-sS", "--http1.0", server.origin], { options: { limits: { maxDownloadBytes: 4 } } });
    assert.equal(download.exitCode, 63);
    assert.equal(download.stdout.length, 0);
    assert.equal(server.requests.length, 1);
  } finally { await server.close(); }
});

for (const afterHeaders of [false, true]) test(`HTTP/1.0 cancels while waiting for ${afterHeaders ? "body" : "headers"}`, async () => {
  const controller = new AbortController();
  const reason = new Error("stop transfer");
  const server = await wireServer(socket => {
    if (afterHeaders) socket.write("HTTP/1.0 200 OK\r\nContent-Length: 100\r\n\r\n");
    else controller.abort(reason);
  });
  try {
    const transport = createNodeHttpTransport();
    const request = transport({ url: server.origin, method: "GET", headers: [], httpVersion: "1.0", signal: controller.signal });
    if (afterHeaders) {
      const response = await request;
      const reading = collectBytes(response.body, { maxBytes: 100 });
      controller.abort(reason);
      await assert.rejects(reading, error => error === reason);
      await response.dispose();
    } else await assert.rejects(request, error => error === reason);
  } finally { await server.close(); }
});

test("HTTP/1.0 keeps private-network denial and DNS connection deadlines", async () => {
  const transport = createNodeHttpTransport({ resolveAddress: async () => new Promise(() => {}) });
  const input = { method: "GET", headers: [], httpVersion: "1.0", signal: new AbortController().signal, denyPrivateNetworks: true } as const;
  await assert.rejects(transport({ ...input, url: "http://127.0.0.1" }), /Private network destination denied/);
  await assert.rejects(transport({ ...input, url: "http://public.example", connectTimeoutMs: 10 }), /Connection timed out/);
});

for (const [name, response, message] of [
  ["truncated body", "HTTP/1.0 200 OK\r\nContent-Length: 8\r\n\r\nshort", "Incomplete HTTP response body"],
  ["conflicting lengths", "HTTP/1.0 200 OK\r\nContent-Length: 5\r\nContent-Length: 8\r\n\r\nshort", "Invalid response Content-Length"],
  ["ambiguous framing", "HTTP/1.1 200 OK\r\nContent-Length: 5\r\nTransfer-Encoding: chunked\r\n\r\n", "Invalid response Transfer-Encoding"],
  ["oversized headers", `HTTP/1.0 200 OK\r\nX-Large: ${"a".repeat(100)}\r\n\r\n`, "Response headers exceed limit"],
] as const) test(`HTTP/1.0 rejects ${name}`, async () => {
  const server = await wireServer(socket => socket.end(response));
  try {
    const result = await run(["-sS", "--http1.0", server.origin], { options: { transport: createNodeHttpTransport({ maxHeaderBytes: 96 }) } });
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.toString().includes(message), result.stderr.toString());
  } finally { await server.close(); }
});

test("HTTP/1.0 refuses unframed uploads and request-line injection", async () => {
  const server = await wireServer(socket => socket.end());
  try {
    const transport = createNodeHttpTransport();
    const input = { url: server.origin, method: "POST", headers: [], httpVersion: "1.0", signal: new AbortController().signal } as const;
    await assert.rejects(transport({ ...input, body: toByteSource("unbounded") }), /requires Content-Length/);
    await assert.rejects(transport({ ...input, method: "GET\r\nInjected" }), /valid HTTP token/);
    assert.deepEqual(server.requests, []);
  } finally { await server.close(); }
});

test("the same transport continues to send HTTP/1.1 when selected", async () => {
  const server = await wireServer(socket => socket.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok"));
  try {
    const result = await run(["-sS", "--http1.1", server.origin]);
    assert.equal(result.exitCode, 0, result.stderr.toString());
    assert.equal(result.stdout.toString(), "ok");
    assert.equal(server.requests[0]?.split("\r\n")[0], "GET / HTTP/1.1");
  } finally { await server.close(); }
});

test("HTTP/1.0 cancellation wins over an already-buffered response body", async () => {
  const controller = new AbortController();
  const reason = new Error("stop buffered transfer");
  const server = await wireServer(socket => socket.end("HTTP/1.0 200 OK\r\nContent-Length: 5\r\n\r\nalpha"));
  try {
    const response = await createNodeHttpTransport()({ url: server.origin, method: "GET", headers: [], httpVersion: "1.0", signal: controller.signal });
    controller.abort(reason);
    await assert.rejects(collectBytes(response.body, { maxBytes: 5 }), error => error === reason);
    await response.dispose();
  } finally { await server.close(); }
});


test("HTTP/1.0 TLS honors default verification, explicit CA, and insecure opt-in", async () => {
  const tls = JSON.parse(readFileSync(new URL("../fixtures/network-http10-tls.json", import.meta.url), "utf8")) as { key: string; cert: string };
  const server = await wireServer(socket => socket.end("HTTP/1.0 200 OK\r\nContent-Length: 2\r\n\r\nok"), tls);
  try {
    const input = { url: server.origin.replace("http:", "https:"), method: "GET", headers: [], httpVersion: "1.0", signal: new AbortController().signal } as const;
    const transport = createNodeHttpTransport();
    await assert.rejects(transport(input), /certificate|self.signed/i);
    for (const options of [{ ca: Buffer.from(tls.cert) }, { insecure: true as const }]) {
      const response = await transport({ ...input, ...options });
      try { assert.equal(Buffer.from(await collectBytes(response.body, { maxBytes: 2 })).toString(), "ok"); }
      finally { await response.dispose(); }
    }
    assert.deepEqual(server.requests.map(request => request.split("\r\n")[0]), ["GET / HTTP/1.0", "GET / HTTP/1.0"]);
  } finally { await server.close(); }
});

test("HTTP/1.0 handles fragmented headers and chunk framing", async () => {
  const server = await wireServer(socket => {
    void (async () => {
      for (const byte of Buffer.from("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nalpha\r\n0\r\n\r\n")) {
        socket.write(Uint8Array.of(byte));
        await setImmediate();
      }
      socket.end();
    })();
  });
  try {
    const result = await run(["-sS", "--http1.0", server.origin]);
    assert.equal(result.exitCode, 0, result.stderr.toString());
    assert.equal(result.stdout.toString(), "alpha");
  } finally { await server.close(); }
});

test("HTTP/1.0 HEAD does not wait for a body or a persistent connection to close", async () => {
  const server = await wireServer(socket => socket.write("HTTP/1.0 200 OK\r\nContent-Length: 500\r\n\r\n"));
  try {
    const result = await run(["-sS", "--http1.0", "-I", server.origin]);
    assert.equal(result.exitCode, 0, result.stderr.toString());
    assert.match(result.stdout.toString(), /HTTP\/1.0 200 OK/);
    assert.equal(server.requests[0]?.split("\r\n")[0], "HEAD / HTTP/1.0");
  } finally { await server.close(); }
});
