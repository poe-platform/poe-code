import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import type { ByteSource } from "../../../src/contracts/index.js";
import { archive, binary, direct, fixture, gate, header, member, source, wrapped } from "./helpers.js";

function pause(signal: AbortSignal): Promise<never> {
  signal.throwIfAborted();
  return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
}

for (const quantum of ["members", "input chunks"] as const) {
  test(`the first archive ${quantum} quantum admits queued cancellation before the elapsed deadline`, async context => {
    context.mock.method(performance, "now", () => 0);
    const { fs, shell } = await fixture();
    await shell.dispose();
    const bytes = quantum === "members"
      ? archive(...Array.from({ length: 256 }, (_, index) => member(`file-${index}`)))
      : archive(member("file", new Uint8Array(256 * 512)));
    const controller = new AbortController();
    const timer = setImmediate(() => controller.abort(null));
    try {
      await assert.rejects(direct(["tf", "-"], fs, {
        stdin: source(bytes, quantum === "members" ? bytes.length : 512), signal: controller.signal,
      }), error => error === null);
    } finally { clearImmediate(timer); }
  });
}

async function settle<Value>(promise: Promise<Value>): Promise<Value> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error("archive settlement watchdog")), 1500); })]);
  } finally { if (timer) clearTimeout(timer); }
}

test("pre-abort performs no FS or stream work", async () => {
  const { fs, shell } = await fixture(); await shell.dispose();
  let calls = 0;
  const adapter = wrapped(fs, { async getattr() { calls++; throw new Error("unexpected FS access"); } });
  const controller = new AbortController(); const reason = new Error("pre-abort"); controller.abort(reason);
  await assert.rejects(direct(["cf", "-", "file"], adapter, { signal: controller.signal }), error => error === reason);
  assert.equal(calls, 0);
});

for (const stage of ["header", "body"]) test(`cancellation while reading ${stage} closes cooperative input`, async () => {
  const { fs, shell } = await fixture(); await shell.dispose();
  const controller = new AbortController(); const entered = gate(); const closed = gate();
  const input: ByteSource = { async *[Symbol.asyncIterator]() {
    try { if (stage === "body") yield header("file", binary); entered.resolve(); await pause(controller.signal); }
    finally { closed.resolve(); }
  } };
  const reason = new Error(`cancel ${stage}`);
  const checked = assert.rejects(direct(["xf", "-", "-C", "/out"], fs, { stdin: input, signal: controller.signal }), error => error === reason);
  await settle(entered.promise); controller.abort(reason);
  await settle(checked); await settle(closed.promise);
});

test("blocked stdout backpressures before payload acquisition and abort settles", async () => {
  const { fs, shell } = await fixture(); await shell.dispose(); await writeFuseFile(fs, "/work/file", binary);
  let reads = 0;
  const adapter = wrapped(fs, { open(ino, options) { reads++; return fs.open(ino, options); } });
  const controller = new AbortController(); const entered = gate();
  const reason = new Error("blocked archive output");
  const checked = assert.rejects(direct(["cf", "-", "file"], adapter, { signal: controller.signal, stdout: { async write() { entered.resolve(); await pause(controller.signal); } } }), error => error === reason);
  await settle(entered.promise);
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(reads, 0);
  controller.abort(reason); await settle(checked);
});

for (const toStdout of [false, true]) test(`blocked extractor ${toStdout ? "stdout" : "file"} writer backpressures input and receives cancellation`, async () => {
  const { fs, shell } = await fixture(); await shell.dispose();
  const controller = new AbortController(); const entered = gate(); const closed = gate();
  let produced = 0;
  const bytes = archive(member("file", randomBytes(512 * 1024)));
  const input: ByteSource = { async *[Symbol.asyncIterator]() { try {
    for (let offset = 0; offset < bytes.length; offset += 1024) { produced++; yield bytes.subarray(offset, offset + 1024); }
  } finally { closed.resolve(); } } };
  const adapter = wrapped(fs, { async publish(_parent, _name, input, options) {
    for await (const ignoredChunk of input) { /* Consume privately before the blocked commit. */ }
    entered.resolve(); return pause(options.signal!);
  } });
  const reason = new Error("cancel extraction write");
  const checked = assert.rejects(direct([toStdout ? "xOf" : "xf", "-", "-C", "/out"], adapter, {
    stdin: input, signal: controller.signal,
    ...(toStdout ? { stdout: { async write() { entered.resolve(); await pause(controller.signal); } } } : {}),
  }), error => error === reason);
  await settle(entered.promise); await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(produced, toStdout ? 1 : Math.ceil((bytes.length - 1024) / 1024));
  controller.abort(reason); await settle(checked); await settle(closed.promise);
});

test("gzip compressor has bounded read-ahead at a blocked output sink", async () => {
  const { fs, shell } = await fixture(); await shell.dispose();
  const payload = randomBytes(2 * 1024 * 1024); await writeFuseFile(fs, "/work/file", payload);
  const controller = new AbortController(); const entered = gate(); const closed = gate();
  let produced = 0;
  const adapter = wrapped(fs, { async read(ino, fh, offset, size, options) { produced++; return fs.read(ino, fh, offset, Math.min(size, 4096), options); },
    async release(ino, fh) { try { await fs.release(ino, fh); } finally { closed.resolve(); } } });
  const reason = new Error("cancel gzip output");
  const checked = assert.rejects(direct(["czf", "-", "file"], adapter, { signal: controller.signal, stdout: { async write() { entered.resolve(); await pause(controller.signal); } } }), error => error === reason);
  await settle(entered.promise); await new Promise(resolve => setTimeout(resolve, 30));
  assert.ok(produced < 100, `gzip unexpectedly consumed ${produced} chunks`);
  controller.abort(reason); await settle(checked);
  if (produced > 0) await settle(closed.promise);
});

test("cancellation during compressor source read closes the source task", async () => {
  const { fs, shell } = await fixture(); await shell.dispose(); await writeFuseFile(fs, "/work/file", binary);
  const entered = gate(); const closed = gate(); const controller = new AbortController();
  const adapter = wrapped(fs, { async read(_ino, _fh, _offset, _size, options) { entered.resolve(); return pause(options!.signal!); },
    async release(ino, fh) { try { await fs.release(ino, fh); } finally { closed.resolve(); } } });
  const reason = new Error("cancel gzip producer");
  const checked = assert.rejects(direct(["czf", "-", "file"], adapter, { signal: controller.signal }), error => error === reason);
  await settle(entered.promise); controller.abort(reason); await settle(checked); await settle(closed.promise);
});

for (const gzip of [false, true]) test(`early consumer sink rejection closes ${gzip ? "gzip" : "plain"} producer`, async () => {
  const { fs, shell } = await fixture(); await shell.dispose(); await writeFuseFile(fs, "/work/file", binary);
  let closed = false; let opened = false;
  const adapter = wrapped(fs, { async open(ino, options) { opened = true; return fs.open(ino, options); },
    async release(ino, fh) { try { await fs.release(ino, fh); } finally { closed = true; } } });
  const result = await settle(direct([gzip ? "czf" : "cf", "-", "file"], adapter, { stdout: { async write() { throw new Error("EPIPE early consumer"); } } }));
  assert.equal(result.exitCode, 2, result.stderr);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.ok(!opened || closed);
});

test("Shell head partial consumer closes plain/gzip archive pipelines", async () => {
  const { fs, shell } = await fixture();
  try {
    await writeFuseFile(fs, "/work/file", randomBytes(256 * 1024));
    for (const flags of ["cf", "czf"]) {
      const result = await settle(shell.exec(`tar ${flags} - file | head -c 16`));
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdoutBytes.length, 16);
    }
  } finally { await shell.dispose(); }
});

test("gzip decoding with a blocked listing sink remains cancellable", async () => {
  const { fs, shell } = await fixture(); await shell.dispose();
  const controller = new AbortController(); const entered = gate();
  const bytes = gzipSync(archive(member("file", binary)));
  const reason = new Error("cancel decoded listing");
  const checked = assert.rejects(direct(["tzf", "-"], fs, { stdin: source(bytes, 11), signal: controller.signal, stdout: { async write() { entered.resolve(); await pause(controller.signal); } } }), error => error === reason);
  await settle(entered.promise); controller.abort(reason); await settle(checked);
});

test("late producer and iterator-return rejections are observed after abort", async () => {
  const { fs, shell } = await fixture(); await shell.dispose();
  const controller = new AbortController(); const entered = gate(); const returned = gate();
  let rejectNext!: (error: Error) => void;
  const input: ByteSource = { [Symbol.asyncIterator]() { return {
    next() { entered.resolve(); return new Promise((_resolve, reject) => { rejectNext = reject; }); },
    async return() { returned.resolve(); throw new Error("late return rejection"); },
  }; } };
  const reason = new Error("cancel uncooperative header producer");
  const checked = assert.rejects(direct(["tf", "-"], fs, { stdin: input, signal: controller.signal }), error => error === reason);
  await settle(entered.promise); controller.abort(reason); await settle(checked); await settle(returned.promise);
  rejectNext(new Error("late source rejection"));
  await new Promise(resolve => setTimeout(resolve, 10));
});

test("bad compressed input cancels its blocked upstream producer", async () => {
  const { fs, shell } = await fixture(); await shell.dispose();
  const controller = new AbortController(); const closed = gate();
  const input: ByteSource = { [Symbol.asyncIterator]() {
    let first = true;
    let finish!: (value: IteratorResult<Uint8Array>) => void;
    return {
      async next() { if (first) { first = false; return { done: false, value: Buffer.from("not gzip") }; } return new Promise(resolve => { finish = resolve; }); },
      async return() { finish?.({ done: true, value: undefined }); closed.resolve(); return { done: true, value: undefined }; },
    };
  } };
  const result = await settle(direct(["tzf", "-"], fs, { stdin: input, signal: controller.signal }));
  assert.equal(result.exitCode, 2, result.stderr);
  await settle(closed.promise);
});
