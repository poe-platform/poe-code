import { accessFusePath, readFuseFileStream } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createWebDavFuseFileSystem } from "../../../src/fs/webdav/index.js";
import type { ReadStreamOptions } from "../../../src/contracts/filesystem.js";
import { MockDav } from "./mock.js";

const payload = Uint8Array.from({ length: 4099 }, (_, index) => index % 256);

async function collect(source: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of source) chunks.push(chunk);
  return new Uint8Array(Buffer.concat(chunks));
}

function fixture(get?: () => Response, options: { timeoutMs?: number; maxResponseBytes?: number } = {}) {
  const mock = new MockDav();
  mock.files.set("/file", payload);
  mock.files.set("/empty", new Uint8Array());
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", ...options,
    fetch: (url, init) => {
      if (init.method !== "GET" || !get) return mock.fetch(url, init);
      const response = get();
      response.headers.set("ETag", mock.etag("/file")!);
      return Promise.resolve(response);
    },
  });
  return { fs, mock };
}

test("read access checks GET authorization, not synthesized POSIX mode bits", async () => {
  const { fs, mock } = fixture();
  await accessFusePath(fs, "/file", 4);
  await accessFusePath(fs, "/", 4);
  await assert.rejects(accessFusePath(fs, "/missing", 4), { code: "ENOENT" });
  for (const mode of [1, 2, 3, 5, 6, 7]) await assert.rejects(accessFusePath(fs, "/file", mode), { code: "ENOTSUP" });
  for (const mode of [-1, 8, 1.5, NaN]) await assert.rejects(accessFusePath(fs, "/file", mode), { code: "EINVAL" });
  assert.equal(mock.requests.filter(request => request.init.method === "GET").length, 1);
  for (const [status, code] of [[401, "EACCES"], [403, "EACCES"], [404, "ENOENT"], [423, "EBUSY"], [503, "EAGAIN"]] as const) {
    await assert.rejects(accessFusePath(fixture(() => new Response(null, { status })).fs, "/file", 4), { code });
  }
});

test("read streams are lazy, binary exact, ranged and chunk bounded", async () => {
  const { fs, mock } = fixture();
  const stream = readFuseFileStream(fs, "/file", { start: 13, endExclusive: 4097, chunkSize: 17 });
  assert.equal(mock.requests.length, 0);
  const chunks: Uint8Array[] = [];
  for await (const chunk of stream) { assert.ok(chunk.length <= 17); chunks.push(chunk); }
  assert.deepEqual(new Uint8Array(Buffer.concat(chunks)), payload.slice(13, 4097));
  assert.deepEqual(await collect(readFuseFileStream(fs, "/file")), payload);
  assert.deepEqual(await collect(readFuseFileStream(fs, "/file", { start: 5000 })), new Uint8Array());
  assert.deepEqual(await collect(readFuseFileStream(fs, "/file", { start: 2, endExclusive: 2 })), new Uint8Array());
  assert.deepEqual(await collect(readFuseFileStream(fs, "/empty")), new Uint8Array());
  assert.equal(typeof fs.openReadRange, "function");
  await assert.rejects(collect(readFuseFileStream(fs, "/")), { code: "EISDIR" });
  await assert.rejects(collect(readFuseFileStream(fs, "/missing")), { code: "ENOENT" });
  await assert.rejects(collect(readFuseFileStream(fs, "/file/")), { code: "ENOTDIR" });
});

test("invalid stream options and pre-aborted requests do not dispatch", async () => {
  const { fs, mock } = fixture();
  for (const options of [{ start: -1 }, { start: NaN }, { endExclusive: Infinity }, { start: 3, endExclusive: 2 },
    { chunkSize: 0 }, { chunkSize: 0.5 }, { start: Number.MAX_SAFE_INTEGER + 1 }] satisfies ReadStreamOptions[]) {
    await assert.rejects(collect(readFuseFileStream(fs, "/file", options)), { code: "EINVAL" });
  }
  const signal = AbortSignal.abort();
  await assert.rejects(collect(readFuseFileStream(fs, "/file", { signal })), error => error === signal.reason);
  await assert.rejects(accessFusePath(fs, "/file", 4, { signal }), error => error === signal.reason);
  assert.equal(mock.requests.length, 0);
});

test("stream backpressure and early return cancel without draining the response", async () => {
  let pulls = 0;
  let cancelled = 0;
  const { fs } = fixture(() => new Response(new ReadableStream<Uint8Array>({
    pull(controller) { pulls++; controller.enqueue(payload.slice(0, 3)); },
    cancel() { cancelled++; },
  }, { highWaterMark: 0 })));
  const stream = readFuseFileStream(fs, "/file");
  assert.deepEqual((await stream.next()).value, payload.slice(0, 3));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pulls, 1);
  await stream.return(undefined);
  assert.equal(pulls, 1);
  assert.equal(cancelled, 1);
});

test("blocked response reads and consumer pauses observe cancellation and deadlines", { timeout: 2000 }, async context => {
  const keepAlive = setInterval(() => {}, 1000);
  context.after(() => clearInterval(keepAlive));
  for (const deadline of [false, true]) {
    let ready!: () => void;
    const started = new Promise<void>(resolve => { ready = resolve; });
    let cancelled = 0;
    const { fs } = fixture(() => new Response(new ReadableStream<Uint8Array>({
      pull() { ready(); }, cancel() { cancelled++; },
    }, { highWaterMark: 0 })), { timeoutMs: deadline ? 30 : 1000 });
    const controller = new AbortController();
    const result = collect(readFuseFileStream(fs, "/file", { signal: controller.signal }));
    const rejected = assert.rejects(result, error => deadline
      ? error instanceof Error && Reflect.get(error, "code") === "ETIMEDOUT" : error === controller.signal.reason);
    await started;
    if (!deadline) controller.abort(new Error("stop"));
    await rejected;
    assert.equal(cancelled, 1);
  }
  const controller = new AbortController();
  const { fs } = fixture();
  const stream = readFuseFileStream(fs, "/file", { chunkSize: 1, signal: controller.signal });
  await stream.next();
  controller.abort();
  await assert.rejects(stream.next(), error => error === controller.signal.reason);
});

test("stream bodies enforce byte limits, declared lengths and actual HTTP failures", async () => {
  for (const length of ["bogus", "9007199254740992", "1", "4"]) {
    const { fs } = fixture(() => new Response(new Uint8Array([0, 255]), { headers: { "Content-Length": length } }));
    await assert.rejects(collect(readFuseFileStream(fs, "/file")), { code: "EIO" });
  }
  await assert.rejects(collect(readFuseFileStream(fixture(() => new Response(payload), { maxResponseBytes: 100 }).fs, "/file")), { code: "EFBIG" });
  await assert.rejects(collect(readFuseFileStream(fixture(() => new Response(null, { status: 403 })).fs, "/file")), { code: "EACCES" });
  await assert.rejects(collect(readFuseFileStream(fixture(() => new Response(new ReadableStream({ start(controller) { controller.error(new Error("broken")); } }))).fs, "/file")), { code: "EIO" });
});
