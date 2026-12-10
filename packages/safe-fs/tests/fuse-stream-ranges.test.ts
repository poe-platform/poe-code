import assert from "node:assert/strict";
import { test } from "vitest";
import { FsError } from "../src/contracts/errors.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { collectBytes } from "../src/contracts/io.js";
import { readFuseFileStream, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { createS3FuseFileSystem } from "../src/fs/s3/fuse.js";
import { MockS3Client } from "../src/fs/s3/mock.js";
import { createWebDavFuseFileSystem } from "../src/fs/webdav/webdav.js";
import { MockDav, multistatus, resource, xmlResponse } from "./migration/fs/webdav/mock.js";

const bytes = (text: string) => new TextEncoder().encode(text);

test("S3 stream ranges retain selected-byte admission and conditional ranged GET", async () => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  await client.putObject({ Bucket: "bucket", Key: "file", Body: bytes("abcdef") });
  const fs = createS3FuseFileSystem({ transport: client, bucket: "bucket", readOnly: true, maxStreamBytes: 3 });
  try {
    assert.deepEqual(await collectBytes(readFuseFileStream(fs, "/file", {
      start: 2, endExclusive: 5, chunkSize: 2,
    }), { maxBytes: 3 }), bytes("cde"));
    const gets = client.requests.filter(request => request.operation === "getObject");
    assert.equal(gets.length, 1);
    assert.equal(Reflect.get(gets[0]!.input, "Range"), "bytes=2-4");
    assert.equal(typeof Reflect.get(gets[0]!.input, "IfMatch"), "string");
    await assert.rejects(collectBytes(readFuseFileStream(fs, "/file"), { maxBytes: 6 }), { code: "EFBIG" });
    assert.equal(client.requests.filter(request => request.operation === "getObject").length, 1);
  } finally { await fs.destroy(); }
});

test("unversioned WebDAV ranges preserve one response, backpressure and early cleanup", async () => {
  let gets = 0, pulls = 0, cancelled = 0;
  const payload = bytes("abcdefgh");
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: async (url, init) => {
    const path = new URL(url).pathname;
    if (init.method === "PROPFIND") return xmlResponse(multistatus(resource(path, path === "/dav/", payload.length)));
    gets++;
    return new Response(new ReadableStream<Uint8Array>({
      pull(controller) {
        const position = pulls++ * 2;
        if (position < payload.length) controller.enqueue(payload.slice(position, position + 2));
        else controller.close();
      },
      cancel() { cancelled++; },
    }, { highWaterMark: 0 }));
  } });
  try {
    const stream = readFuseFileStream(fs, "/file", { start: 2, endExclusive: 5, chunkSize: 2 });
    assert.equal(gets, 0);
    assert.deepEqual((await stream.next()).value, bytes("cd"));
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(gets, 1);
    assert.equal(pulls, 2);
    assert.deepEqual((await stream.next()).value, bytes("e"));
    assert.equal((await stream.next()).done, true);
    assert.equal(pulls, 3);
    assert.equal(cancelled, 1);
  } finally { await fs.destroy(); }
});

test("WebDAV stream cancellation while skipping a prefix closes the acquired response", async () => {
  let entered!: () => void, cancelled = 0;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const controller = new AbortController();
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: async (url, init) => {
    const path = new URL(url).pathname;
    if (init.method === "PROPFIND") return xmlResponse(multistatus(resource(path, path === "/dav/", 8)));
    return new Response(new ReadableStream<Uint8Array>({
      pull() { entered(); },
      cancel() { cancelled++; },
    }, { highWaterMark: 0 }));
  } });
  try {
    const stream = readFuseFileStream(fs, "/file", { start: 4, chunkSize: 2, signal: controller.signal });
    const reading = stream.next();
    await Promise.race([started, reading.then(() => {}, () => {})]);
    controller.abort(false);
    await assert.rejects(reading, reason => reason === false);
    assert.equal(cancelled, 1);
  } finally { controller.abort(false); await fs.destroy(); }
});

for (const provider of ["S3", "WebDAV"] as const) {
  test(`${provider} range boundaries preserve empty ranges, EOF and read-only handle metadata`, async () => {
    const payload = bytes("abcdef");
    const client = new MockS3Client({ buckets: ["bucket"] });
    await client.putObject({ Bucket: "bucket", Key: "file", Body: payload });
    const server = new MockDav(); server.files.set("/file", payload);
    const fs = provider === "S3"
      ? createS3FuseFileSystem({ transport: client, bucket: "bucket", readOnly: true })
      : createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: server.fetch });
    try {
      for (let start = 0; start <= 8; start++) {
        for (let endExclusive = start; endExclusive <= 9; endExclusive++) {
          const result = await collectBytes(readFuseFileStream(fs, "/file", { start, endExclusive, chunkSize: 1 }), { maxBytes: 6 });
          assert.deepEqual(result, payload.slice(start, endExclusive), `${start}:${endExclusive}`);
        }
      }
      const entry = await fs.lookup(fs.root, bytes("file"));
      const fh = await fs.openReadRange!(entry.ino, 2n, 5n);
      assert.equal((await fs.getattr(entry.ino, fh)).size, 6n);
      assert.equal((await fs.fileInfo!(entry.ino, fh)).seekable, false);
      await assert.rejects(fs.read(entry.ino, fh, 1n, 1), { code: "EINVAL" });
      assert.deepEqual(await fs.read(entry.ino, fh, 2n, 8), bytes("cde"));
      assert.deepEqual(await fs.read(entry.ino, fh, 5n, 8), new Uint8Array());
      await assert.rejects(fs.write!(entry.ino, fh, 2n, bytes("x")), error =>
        error instanceof FsError && (error.code === "EBADF" || error.code === "EROFS"));
      await fs.release(entry.ino, fh); await fs.forget(entry.ino, 1);
      const file = await fs.lookup(fs.root, bytes("file"));
      for (const [start, end] of [[-1n, 2n], [3n, 2n]] as const) {
        await assert.rejects(fs.openReadRange!(file.ino, start, end), { code: "EINVAL" });
      }
      await assert.rejects(fs.openReadRange!(file.ino, 0n, 1n, { signal: AbortSignal.abort(false) }), error => error === false);
      await fs.forget(file.ino, 1);
    } finally { await fs.destroy(); }
  });
}

test("range negotiation preserves refusal and bounds fallback snapshot byte limits", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", bytes("abcdef"));
  let snapshots = 0;
  const snapshot = fs.openSnapshot!;
  fs.openSnapshot = (...args) => { snapshots++; return snapshot(...args); };
  try {
    fs.openReadRange = async () => { throw new FsError("EACCES"); };
    await assert.rejects(readFuseFileStream(fs, "/file", { start: 1 }).next(), { code: "EACCES" });
    assert.equal(snapshots, 0);
    fs.openReadRange = async () => { throw new FsError("ENOTSUP"); };
    assert.deepEqual(await collectBytes(readFuseFileStream(fs, "/file", {
      start: 1, endExclusive: 3, maxBytes: 2, chunkSize: 1,
    }), { maxBytes: 2 }), bytes("bc"));
    assert.equal(snapshots, 1);
  } finally { await fs.destroy(); }
});
