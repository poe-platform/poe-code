import { openFuseFile, statFusePath, readFuseFile, readFuseFileStream, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { FsError, isFsError } from "../../../src/contracts/errors.js";
import type { ErrnoCode } from "../../../src/contracts/errors.js";
import { collectBytes, toByteSource } from "../../../src/contracts/io.js";
import type { ByteSource } from "../../../src/contracts/io.js";
import { MockS3Client, createS3FuseFileSystem, S3ServiceError, createS3Transport } from "../../../src/fs/s3/index.js";
import type { S3StreamGetOutput } from "@poe-code/safe-fs";
import type { S3Transport } from "../../../src/fs/s3/index.js";

const bytes = (text: string) => new TextEncoder().encode(text);
const errno = (code: ErrnoCode) => (error: unknown) => isFsError(error, code);

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<Value>((accept, decline) => { resolve = accept; reject = decline; });
  return { promise, resolve, reject };
}

async function setup(overrides: Partial<S3Transport> = {}) {
  const client = new MockS3Client({ buckets: ["bucket"] });
  await client.putObject({ Bucket: "bucket", Key: "input", Body: bytes("abcdef") });
  const transport = { ...createS3Transport(client, client.capabilities), ...overrides };
  if (overrides.getObjectStream) {
    const get = overrides.getObjectStream;
    transport.getObjectStream = async (input, options) => ({
      ...await client.headObject(input, options), ...await get(input, options),
    });
  }
  return { client, transport, fs: createS3FuseFileSystem({ bucket: "bucket", transport }) };
}

test("native reads fall back to buffered transport without streaming methods", async () => {
  const { client } = await setup();
  const capable = createS3Transport(client, client.capabilities);
  const { getObjectStream: ignoredRead, putObjectStream: ignoredWrite, ...buffered } = capable;
  const fs = createS3FuseFileSystem({ bucket: "bucket", transport: buffered });
  const opened = await openFuseFile(fs, "/input", { flag: "r" });
  try { assert.equal((await fs.fileInfo!(opened.ino, opened.fh)).seekable, false); }
  finally { await opened.release(); }
  assert.deepEqual(await readFuseFile(fs, "/input"), bytes("abcdef"));
});

test("stream reads pull only on demand, split chunks and release on early return", async () => {
  let pulls = 0;
  let returns = 0;
  const payload = bytes("abcdef");
  const body: ByteSource = { [Symbol.asyncIterator]() { return {
    async next() { pulls++; return pulls === 1 ? { done: false, value: payload } : { done: true, value: undefined }; },
    async return() { returns++; return { done: true, value: undefined }; },
  }; } };
  const { fs } = await setup({ async getObjectStream() { return { ContentLength: 6, Body: body }; } });

  const iterator = readFuseFileStream(fs, "/input", { chunkSize: 2 })[Symbol.asyncIterator]();
  assert.equal(pulls, 0);
  const first = await iterator.next();
  assert.deepEqual(first.value, bytes("ab"));
  first.value!.fill(255);
  assert.equal(pulls, 1);
  assert.deepEqual((await iterator.next()).value, bytes("cd"));
  assert.equal(pulls, 1);
  await iterator.return!(undefined);
  await setImmediate();
  assert.equal(returns, 1);
  assert.deepEqual(payload, bytes("abcdef"));
});

test("early consumer return does not hang on an uncooperative response return hook", { timeout: 2000 }, async () => {
  let returned = false;
  const { fs } = await setup({ async getObjectStream() { return { ContentLength: 6, Body: {
    [Symbol.asyncIterator]() { return {
      async next() { return { done: false, value: bytes("abc") }; },
      return() { returned = true; return new Promise(() => {}); },
    }; },
  } }; } });

  const iterator = readFuseFileStream(fs, "/input")[Symbol.asyncIterator]();
  await iterator.next();
  await iterator.return!(undefined);
  await setImmediate();
  assert.equal(returned, true);
});

test("abort interrupts stalled response next and observes its late rejection", { timeout: 2000 }, async () => {
  const entered = deferred<void>();
  const pending = deferred<IteratorResult<Uint8Array>>();
  let returned = false;
  const { fs } = await setup({ async getObjectStream() { return { ContentLength: 6, Body: {
    [Symbol.asyncIterator]() { return {
      next() { entered.resolve(); return pending.promise; },
      async return() { returned = true; return { done: true, value: undefined }; },
    }; },
  } }; } });
  const controller = new AbortController();

  const reading = collectBytes(readFuseFileStream(fs, "/input", { signal: controller.signal }), { maxBytes: 6 });
  await entered.promise;
  controller.abort("stop");
  await assert.rejects(reading, error => error === controller.signal.reason);
  pending.reject(new Error("late response failure"));
  await setImmediate();
  assert.equal(returned, true);
});

test("abort stops awaiting transport and releases an eventual response body", { timeout: 2000 }, async () => {
  const entered = deferred<void>();
  const pending = deferred<S3StreamGetOutput>();
  let destroyed = false;
  const { fs } = await setup({ getObjectStream() { entered.resolve(); return pending.promise; } });
  const controller = new AbortController();

  const reading = collectBytes(readFuseFileStream(fs, "/input", { signal: controller.signal }), { maxBytes: 6 });
  await entered.promise;
  controller.abort();
  await assert.rejects(reading, error => error === controller.signal.reason);
  const body = Object.assign(toByteSource(bytes("abcdef")), { destroy() { destroyed = true; } });
  pending.resolve({ Body: body, ContentLength: 6 });
  await setImmediate();
  assert.equal(destroyed, true);
});

for (const variant of ["short", "long", "header", "etag", "text"] as const) {
  test(`corrupt streaming response ${variant} rejects and cleans up`, async () => {
    let destroyed = false;
    const body = Object.assign((async function* () {
      if (variant === "text") yield "abcdef" as unknown as Uint8Array;
      else yield bytes(variant === "short" ? "abc" : variant === "long" ? "abcdefg" : "abcdef");
    })(), { destroy() { destroyed = true; } });
    const { fs } = await setup({ async getObjectStream() { return {
      ContentLength: variant === "header" ? 7 : 6, Body: body, ...(variant === "etag" ? { ETag: '"wrong"' } : {}),
    }; } });

    await assert.rejects(collectBytes(readFuseFileStream(fs, "/input"), { maxBytes: 20 }), errno(variant === "etag" ? "EAGAIN" : "EIO"));
    assert.equal(destroyed, true);
  });
}

test("empty reads enforce GET authorization and bounded ranges preserve sequential handle semantics", async () => {
  let deny = false;
  const client = new MockS3Client({ buckets: ["bucket"], authorize(request) {
    if (deny && request.operation === "getObject") throw new S3ServiceError("AccessDenied", 403);
  } });
  const fs = createS3FuseFileSystem({ bucket: "bucket", transport: client });
  await writeFuseFile(fs, "/empty", new Uint8Array());

  assert.deepEqual(await collectBytes(readFuseFileStream(fs, "/empty"), { maxBytes: 0 }), new Uint8Array());
  assert.deepEqual(await collectBytes(readFuseFileStream(fs, "/empty", { start: 9 }), { maxBytes: 0 }), new Uint8Array());
  deny = true;
  await assert.rejects(collectBytes(readFuseFileStream(fs, "/empty"), { maxBytes: 0 }), errno("EACCES"));
  deny = false;
  await writeFuseFile(fs, "/input", bytes("abc"));
  assert.deepEqual(await collectBytes(readFuseFileStream(fs, "/input", { start: 9 }), { maxBytes: 0 }), new Uint8Array());
  assert.deepEqual(await collectBytes(readFuseFileStream(fs, "/input", { start: 1, endExclusive: 1 }), { maxBytes: 0 }), new Uint8Array());
  const opened = await openFuseFile(fs, "/input", { flag: "r" });
  try { await assert.rejects(fs.read(opened.ino, opened.fh, 1n, 1), errno("ESPIPE")); }
  finally { await opened.release(); }
});

test("read arguments reject before GET and transfer budgets bound streaming reads", async () => {
  const { client, transport } = await setup();
  const fs = createS3FuseFileSystem({ bucket: "bucket", transport, maxStreamBytes: 3 });

  for (const options of [{ start: -1 }, { endExclusive: -1 }, { start: 3, endExclusive: 2 }, { chunkSize: 0 }, { start: 1.5 }]) {
    await assert.rejects(collectBytes(readFuseFileStream(fs, "/input", options), { maxBytes: 6 }), errno("EINVAL"));
  }
  assert.equal(client.requests.some(request => request.operation === "getObject"), false);
  await assert.rejects(collectBytes(readFuseFileStream(fs, "/input"), { maxBytes: 6 }), errno("EFBIG"));
  assert.deepEqual(await collectBytes(readFuseFileStream(fs, "/input", { endExclusive: 3, chunkSize: 1 }), { maxBytes: 3 }), bytes("abc"));
});

test("stream source snapshots reject a concurrent object replacement before GET", async () => {
  const { client, transport } = await setup();
  const fs = createS3FuseFileSystem({ bucket: "bucket", transport: { ...transport, async getObjectStream(input, options) {
    await client.putObject({ Bucket: "bucket", Key: "input", Body: bytes("newnew") });
    return client.getObjectStream(input, options);
  } } });

  await assert.rejects(collectBytes(readFuseFileStream(fs, "/input"), { maxBytes: 6 }), errno("EAGAIN"));
});

test("stream writes follow transport demand and do not mutate producer chunks", async () => {
  let pulls = 0;
  const payload = bytes("abc");
  const nextAllowed = deferred<void>();
  const entered = deferred<void>();
  const { client, transport } = await setup();
  const fs = createS3FuseFileSystem({ bucket: "bucket", transport: { ...transport, async putObjectStream(input, options) {
    assert.equal(pulls, 0);
    const iterator = input.Body[Symbol.asyncIterator]();
    const first = await iterator.next();
    assert.equal(pulls, 1);
    first.value!.fill(255);
    entered.resolve();
    await nextAllowed.promise;
    assert.equal(pulls, 1);
    const second = await iterator.next();
    assert.deepEqual(second.value, bytes("def"));
    assert.equal((await iterator.next()).done, true);
    return client.putObject({ ...input, Body: bytes("abcdef") }, options);
  } } });
  const source = (async function* () { pulls++; yield payload; pulls++; yield bytes("def"); })();

  const writing = fs.publish!(fs.root, bytes("output"), source, { expected: null });
  await entered.promise;
  assert.equal(pulls, 1);
  assert.deepEqual(payload, bytes("abc"));
  nextAllowed.resolve();
  await fs.forget((await writing).ino, 1);
  assert.deepEqual(await readFuseFile(fs, "/output"), bytes("abcdef"));
});

test("stream upload limit closes input and preserves an existing object", async () => {
  const { client, transport } = await setup();
  const fs = createS3FuseFileSystem({ bucket: "bucket", transport, maxStreamBytes: 4 });
  let closed = false;
  const source = (async function* () { try { yield bytes("abc"); yield bytes("de"); } finally { closed = true; } })();

  await assert.rejects(fs.publish!(fs.root, bytes("input"), source, { expected: (await statFusePath(fs, "/input")).revision! }), errno("EFBIG"));
  assert.equal(closed, true);
  assert.deepEqual((await client.getObject({ Bucket: "bucket", Key: "input" })).Body, bytes("abcdef"));
});

test("stream source failure preserves prior bytes and its original reason", async () => {
  const { fs } = await setup();

  const reason = new Error("source broke");
  await assert.rejects(fs.publish!(fs.root, bytes("input"), (async function* () {
    yield bytes("abc"); throw reason;
  })(), { expected: (await statFusePath(fs, "/input")).revision! }), error => error === reason);
  assert.deepEqual(await readFuseFile(fs, "/input"), bytes("abcdef"));
});

test("abort interrupts a stalled upload source without publishing partial data", { timeout: 2000 }, async () => {
  const { fs } = await setup();
  const entered = deferred<void>();
  const pending = deferred<IteratorResult<Uint8Array>>();
  let returned = false;
  const source: ByteSource = { [Symbol.asyncIterator]() { return {
    next() { entered.resolve(); return pending.promise; },
    async return() { returned = true; return { done: true, value: undefined }; },
  }; } };
  const controller = new AbortController();

  const writing = fs.publish!(fs.root, bytes("input"), source, { expected: (await statFusePath(fs, "/input")).revision!, signal: controller.signal });
  await entered.promise;
  controller.abort();
  await assert.rejects(writing, error => error === controller.signal.reason);
  pending.reject(new Error("late source rejection"));
  await setImmediate();
  assert.equal(returned, true);
  assert.deepEqual(await readFuseFile(fs, "/input"), bytes("abcdef"));
});

for (const failure of ["partial", "swallowed source error"] as const) {
  test(`publication rejects transport success after ${failure}`, async () => {
    const reason = new Error("producer failed");
    const { fs } = await setup({ async putObjectStream(input) {
      const iterator = input.Body[Symbol.asyncIterator]();
      await iterator.next();
      if (failure === "swallowed source error") {
        try { await iterator.next(); } catch { /* The transport swallowed the producer failure. */ }
      }
      return { ETag: '"claimed-success"' };
    } });
    let closed = false;
    const source = (async function* () {
      try {
        yield bytes("first");
        if (failure === "swallowed source error") throw reason;
        yield bytes("second");
      } finally { closed = true; }
    })();
    await assert.rejects(fs.publish!(fs.root, bytes("input"), source,
      { expected: (await statFusePath(fs, "/input")).revision! }),
    error => failure === "swallowed source error" ? error === reason : isFsError(error, "EIO"));
    assert.equal(closed, true);
    assert.deepEqual(await readFuseFile(fs, "/input"), bytes("abcdef"));
  });
}

test("early transport success without consuming the stream is not reported as a completed write", async () => {
  const { fs } = await setup({ async putObjectStream() { return {}; } });

  await assert.rejects(fs.publish!(fs.root, bytes("input"), toByteSource(bytes("replacement")), { expected: (await statFusePath(fs, "/input")).revision! }), errno("EIO"));
  assert.deepEqual(await readFuseFile(fs, "/input"), bytes("abcdef"));
});

test("a transport failure cancels a pending producer pull and observes its late failure", { timeout: 2000 }, async () => {
  const entered = deferred<void>();
  const pending = deferred<IteratorResult<Uint8Array>>();
  let returned = false;
  const { fs } = await setup({ async putObjectStream(input) {
    const iterator = input.Body[Symbol.asyncIterator]();
    void iterator.next().catch(() => {});
    await entered.promise;
    throw new S3ServiceError("AccessDenied", 403);
  } });
  const source: ByteSource = { [Symbol.asyncIterator]() { return {
    next() { entered.resolve(); return pending.promise; },
    async return() { returned = true; return { done: true, value: undefined }; },
  }; } };

  await assert.rejects(fs.publish!(fs.root, bytes("input"), source, { expected: (await statFusePath(fs, "/input")).revision! }), errno("EACCES"));
  pending.reject(new Error("late failure"));
  await setImmediate();
  assert.equal(returned, true);
});

test("absent-target publication conditions are evaluated after upload and preserve a concurrent winner", async () => {
  const { client, fs } = await setup();

  await assert.rejects(fs.publish!(fs.root, bytes("output"), (async function* () {
    yield bytes("loser");
    await client.putObject({ Bucket: "bucket", Key: "output", Body: bytes("winner") });
  })(), { expected: null }), errno("EAGAIN"));
  assert.deepEqual(await readFuseFile(fs, "/output"), bytes("winner"));
});

test("pre-aborted stream operations and readonly mutations consume no input", async () => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  const fs = createS3FuseFileSystem({ bucket: "bucket", transport: client });
  const readonly = createS3FuseFileSystem({ bucket: "bucket", transport: client, readOnly: true });
  const signal = AbortSignal.abort();
  const source = (async function* () { throw new FsError("EIO", { message: "must not consume" }); })();

  await assert.rejects(collectBytes(readFuseFileStream(fs, "/input", { signal }), { maxBytes: 0 }), error => error === signal.reason);
  await assert.rejects(fs.publish!(fs.root, bytes("input"), source, { expected: null, signal }), error => error === signal.reason);
  await assert.rejects(readonly.publish!(readonly.root, bytes("input"), source, { expected: null }), errno("EROFS"));
  assert.equal(client.requests.length, 0);
});

test("stream append is explicitly bounded and preserves metadata with a conditional write", async () => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  const fs = createS3FuseFileSystem({ bucket: "bucket", transport: client, maxStreamBytes: 4, maxReadBytes: 8 });
  await client.putObject({ Bucket: "bucket", Key: "input", Body: bytes("ab"), Metadata: { custom: "retained" } });

  await writeFuseFile(fs, "/input", toByteSource(bytes("cd")), { flag: "a" });
  assert.deepEqual(await readFuseFile(fs, "/input"), bytes("abcd"));
  await assert.rejects(writeFuseFile(fs, "/input", toByteSource(bytes("e")), { flag: "a" }), errno("EFBIG"));
  assert.equal((await client.headObject({ Bucket: "bucket", Key: "input" })).Metadata?.custom, "retained");
});

test("stream flags cover empty replacement, new append, exclusive append and concurrent append conflicts", async () => {
  const { client, fs } = await setup();

  await writeFuseFile(fs, "/empty", toByteSource(new Uint8Array()), { flag: "wx" });
  assert.deepEqual(await readFuseFile(fs, "/empty"), new Uint8Array());
  await writeFuseFile(fs, "/append", toByteSource(bytes("a")), { flag: "a", mode: 0o600 });
  await writeFuseFile(fs, "/exclusive", toByteSource(bytes("b")), { flag: "ax" });
  await assert.rejects(writeFuseFile(fs, "/exclusive", toByteSource(bytes("c")), { flag: "ax" }), errno("EEXIST"));
  await assert.rejects(writeFuseFile(fs, "/append", (async function* () {
    yield bytes("loser");
    await client.putObject({ Bucket: "bucket", Key: "append", Body: bytes("winner") });
  })(), { flag: "a" }), errno("EAGAIN"));
  assert.deepEqual(await readFuseFile(fs, "/append"), bytes("winner"));
  await writeFuseFile(fs, "/input", toByteSource(new Uint8Array()));
  assert.deepEqual(await readFuseFile(fs, "/input"), new Uint8Array());
});

test("buffered handle ranges preserve boundaries and one-byte reads", async () => {
  const { fs } = await setup();
  const opened = await openFuseFile(fs, "/input", { flag: "r", access: "readwrite" });
  try {
    assert.equal((await fs.fileInfo!(opened.ino, opened.fh)).seekable, true);
    for (let start = 0; start <= 8; start++) {
      for (let endExclusive = start; endExclusive <= 9; endExclusive++) {
        const actual: number[] = [];
        for (let position = start; position < endExclusive; position++) {
          const chunk = await fs.read(opened.ino, opened.fh, BigInt(position), 1);
          assert.ok(chunk.length <= 1);
          if (!chunk.length) break;
          actual.push(...chunk);
        }
        assert.deepEqual(new Uint8Array(actual), bytes("abcdef").slice(start, endExclusive), `${start}:${endExclusive}`);
      }
    }
  } finally { await opened.release(); }
});
