import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError, toByteSource, type ByteSource, type FsOptions } from "safe-bash-contracts";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { classify } from "./classify.js";
import { fixtures } from "./fixtures.js";
import { deferred, proxyFs, run } from "./helpers.js";

test("bounded reads close retained authority at the prefix and ignore reported file size", async () => {
  const memory = createMemoryFuseFileSystem(); await writeFuseFile(memory, "/entry", Buffer.from("hello"));
  const core = memory;
  let reads = 0, released = 0, offset: bigint | undefined, size: number | undefined, signal: AbortSignal | undefined;
  const fs = proxyFs(core, {
    async getattr(...args: Parameters<typeof core.getattr>) { return { ...await core.getattr(...args), size: 1n << 60n }; },
    async read(...args: Parameters<typeof core.read>) {
      reads++; offset = args[2]; size = args[3]; signal = args[4]?.signal;
      return core.read(...args);
    },
    async release(...args: Parameters<typeof core.release>) { released++; await core.release(...args); },
  });
  const result = await run(["-bi", "entry"], { limits: { maxSniffBytes: 5 } }, { fs });
  assert.equal(result.stdout, "text/plain; charset=us-ascii\n");
  assert.equal(reads, 1); assert.equal(released, 1);
  assert.equal(offset, 0n); assert.equal(size, 5); assert.equal(signal!.aborted, true);
});

test("bounded file inspection reads through retained authority without a whole-file fallback", async () => {
  const memory = createMemoryFuseFileSystem(); await writeFuseFile(memory, "/entry", Buffer.from('{"ok":1}'));
  const core = memory;
  let reads = 0;
  const fs = proxyFs(core, { async read(...args: Parameters<typeof core.read>) {
    reads++; assert.ok(args[3] <= 4); return core.read(...args);
  } });
  assert.equal((await run(["-bi", "entry"], { limits: { maxChunkBytes: 4 } }, { fs })).stdout,
    "application/json; charset=us-ascii\n");
  assert.ok(reads > 1);
});

test("prefix cancellation reaches the core before handle release", async () => {
  const memory = createMemoryFuseFileSystem(); await writeFuseFile(memory, "/entry", Buffer.from("hello"));
  const core = memory;
  let released = false, signal: AbortSignal | undefined;
  const fs = proxyFs(core, {
    async read(...args: Parameters<typeof core.read>) { signal = args[4]?.signal; return core.read(...args); },
    async release(...args: Parameters<typeof core.release>) {
      assert.equal(signal!.aborted, true);
      await core.release(...args); released = true; throw signal!.reason;
    },
  });
  const result = await run(["-bi", "entry"], { limits: { maxSniffBytes: 5, maxDurationMs: 100 } }, { fs });
  assert.equal(result.exitCode, 0); assert.equal(result.stdout, "text/plain; charset=us-ascii\n"); assert.equal(released, true);
});

test("limit-error diagnostics still honor the active deadline", async () => {
  await assert.rejects(run(["one", "two"], { limits: { maxEntries: 1, maxDurationMs: 5 } }, { stderr: { write() {
    return new Promise(() => {});
  } } }), /time limit exceeded/);
});

test("oversized core read results fail before classification", async () => {
  const memory = createMemoryFuseFileSystem(); await writeFuseFile(memory, "/entry", Buffer.from("x"));
  let allocated = false;
  const fs = proxyFs(memory, { async read() { allocated = true; return new Uint8Array(100); } });
  const result = await run(["entry"], { limits: { maxSniffBytes: 8 } }, { fs });
  assert.equal(allocated, true); assert.equal(result.exitCode, 1); assert.match(result.stderr, /EIO/); assert.equal(result.stdout, "");
});

test("metadata size zero does not bypass permission checks", async () => {
  const memory = createMemoryFuseFileSystem(); await writeFuseFile(memory, "/entry", new Uint8Array());
  const fs = proxyFs(memory, { async read() { throw new FsError("EACCES", { path: "/entry" }); } });
  const result = await run(["entry"], {}, { fs });
  assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
  assert.equal(result.stdout, "entry: writable, regular file, no read permission\n");
});

test("JSON requires an observed complete value; valid prefixes and exact stream boundary are not proof", async () => {
  for (const text of ['{"a":1}', '[1,true]', '  {"a":1}\n', '42', 'true', '"string"', 'null']) {
    const full = await run(["-b", "--mime-type", "-"], {}, { stdin: toByteSource(text) });
    assert.equal(full.stdout, "application/json\n");
    const prefix = await run(["-b", "--mime-type", "-"], { limits: { maxSniffBytes: Buffer.byteLength(text) } }, { stdin: toByteSource(text + "junk") });
    assert.equal(prefix.stdout, "text/plain\n");
    const boundary = await run(["-b", "--mime-type", "-"], { limits: { maxSniffBytes: Buffer.byteLength(text) } }, { stdin: toByteSource(text) });
    assert.equal(boundary.stdout, "text/plain\n");
  }
  for (const text of ['{"a":1} trailing', '{"a":1,}', '{/*x*/}', '[1,]']) {
    assert.equal((await run(["-b", "--mime-type", "-"], {}, { stdin: toByteSource(text) })).stdout, "text/plain\n");
  }
});

test("invalid UTF-16, NUL and nonprintable invalid UTF-8 are binary; NEL and prefix splits are tolerated", async () => {
  for (const bytes of [Buffer.from([237, 160, 128]), Buffer.from([244, 144, 128, 128]), Buffer.from([226, 130]),
    Buffer.from([255, 254, 65]), Buffer.from([255, 254, 0, 216]), Buffer.from([254, 255, 220, 0]),
    Buffer.from("hello\0world"), Buffer.from([255, 254, 0, 0, 0, 216, 0, 0])]) {
    const result = await run(["-bi", "-"], {}, { stdin: toByteSource(bytes) });
    assert.equal(result.stdout, "application/octet-stream; charset=binary\n", bytes.toString("hex"));
  }
  assert.equal((await run(["-bi", "-"], {}, { stdin: toByteSource("hello\u0085world") })).stdout, "text/plain; charset=utf-8\n");
  assert.equal((await run(["-bi", "-"], { limits: { maxSniffBytes: 3 } }, { stdin: toByteSource("a€z") })).stdout, "text/plain; charset=utf-8\n");
});

test("chunk partitioning and reused Buffer ownership do not change complete classification", async () => {
  for (const specimen of fixtures) {
    const source = (async function* () {
      const scratch = Buffer.alloc(3);
      for (let offset = 0; offset < specimen.bytes.length; offset += 3) {
        const length = Math.min(3, specimen.bytes.length - offset);
        scratch.set(specimen.bytes.subarray(offset, offset + length)); yield scratch.subarray(0, length); scratch.fill(255);
      }
    })();
    const result = await run(["-bi", "-"], {}, { stdin: source });
    assert.equal(result.stdout, `${specimen.bytes.length ? specimen.mime : "application/x-empty"}; charset=${specimen.encoding}\n`, specimen.name);
  }
});

test("signature truncation, invalid PNG dimensions, invalid tar checksum and oversized PE offset stay bounded", () => {
  for (const [name, minimum] of [["png", 33], ["gif", 13], ["gzip", 10], ["sqlite-header", 100], ["elf-header", 18], ["zip-empty", 22],
    ["wav-header", 12], ["webp-header", 16], ["bmp-header", 18], ["mp4-header", 16], ["7z-header", 8], ["rar-header", 7]] as const) {
    const specimen = fixtures.find(value => value.name === name)!;
    for (let length = 0; length < minimum; length++) assert.notEqual(classify(specimen.bytes.subarray(0, length), true).mime, specimen.mime, `${name} at ${length}`);
  }
  const png = Buffer.from(fixtures.find(value => value.name === "png")!.bytes); png.writeUInt32BE(0, 16);
  assert.notEqual(classify(png, true).mime, "image/png");
  const tar = Buffer.from(fixtures.find(value => value.name === "tar")!.bytes); tar[0] = 255;
  assert.notEqual(classify(tar, true).mime, "application/x-tar");
  const pe = Buffer.from(fixtures.find(value => value.name === "pe-header")!.bytes); pe.writeUInt32LE(0xffffffff, 60);
  assert.equal(classify(pe, true).mime, "application/x-dosexec");
  let seed = 123456789;
  for (let iteration = 0; iteration < 1000; iteration++) {
    const bytes = Uint8Array.from({ length: iteration % 150 }, () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed >>> 24; });
    assert.doesNotThrow(() => classify(bytes, iteration % 2 === 0));
  }
});

test("stream late read and return failures are not mistaken for EOF success", async () => {
  const denied = new FsError("EACCES", { path: "/entry", message: "late stream permission denied" });
  const memory = createMemoryFuseFileSystem(); await writeFuseFile(memory, "/entry", Buffer.from("x"));
  const fs = proxyFs(memory, { async read(_ino: unknown, _fh: unknown, offset: bigint) { if (offset === 0n) return Buffer.from("hello"); throw denied; } });
  const result = await run(["entry"], {}, { fs });
  assert.equal(result.exitCode, 1); assert.equal(result.stdout, ""); assert.match(result.stderr, /late stream permission denied/);
  const reason = new Error("return failed");
  const stdin: ByteSource = { [Symbol.asyncIterator]() { return {
    async next() { return { done: false, value: Buffer.from("abcd") }; }, async return() { throw reason; },
  }; } };
  await assert.rejects(run(["-"], { limits: { maxSniffBytes: 4 } }, { stdin }), error => error === reason);
});

test("entry and argument preflight happen before filesystem access", async () => {
  let reads = 0;
  const fs = proxyFs(createMemoryFuseFileSystem(), { async lookup() { reads++; throw new Error("unexpected"); } });
  for (const limits of [{ maxEntries: 1 }, { maxArgumentBytes: 2 }]) {
    const result = await run(["one", "two"], { limits }, { fs });
    assert.equal(result.exitCode, 1); assert.match(result.stderr, /entry|argument/);
  }
  assert.equal(reads, 0);
});

test("ENOENT after a successful lookup remains a processing failure", async () => {
  const memory = createMemoryFuseFileSystem(); await writeFuseFile(memory, "/entry", Buffer.from("hello"));
  const failure = new FsError("ENOENT", { message: "processing failed" });
  for (const overrides of [
    { async open() { throw failure; }, async openSnapshot() { throw failure; } },
    { async read(_ino: unknown, _fh: unknown, offset: bigint) { if (offset === 0n) return Buffer.from("x"); throw failure; } },
    { async release(...args: Parameters<typeof memory["release"]>) { await memory.release(...args); throw failure; } },
  ]) {
    const result = await run(["-b", "entry"], { limits: { maxSniffBytes: 4 } }, { fs: proxyFs(memory, overrides) });
    assert.equal(result.exitCode, 1); assert.equal(result.stdout, "");
    assert.equal(result.stderr, "file: entry: ENOENT: processing failed\n");
  }
});

test("shared input/output/chunk/step limits include multiple operands and bounded diagnostics", async () => {
  const backing = createMemoryFuseFileSystem(); const fs = backing; await writeFuseFile(backing, "/one", Buffer.from("hello")); await writeFuseFile(backing, "/two", Buffer.from("world"));
  const input = await run(["-b", "one", "two"], { limits: { maxInputBytes: 9 } }, { fs });
  assert.equal(input.exitCode, 1); assert.equal(input.stdout, "ASCII text, with no line terminators\n"); assert.match(input.stderr, /input limit/);
  for (const limits of [{ maxChunkBytes: 4 }, { maxSteps: 1 }]) {
    const result = await run(["-b", "-"], { limits }, { stdin: toByteSource("hello") });
    assert.equal(result.exitCode, 1); assert.match(result.stderr, /chunk|step/);
  }
  for (const args of [["one", "two"], ["missing"]]) {
    const output = await run(args, { limits: { maxOutputBytes: 4 } }, { fs });
    assert.equal(output.exitCode, 1); assert.ok(output.stdoutBytes.length + output.stderrBytes.length <= 4);
  }
});

test("empty-chunk producers have finite step quotas and yield to timer cancellation", async () => {
  const source = () => (async function* () { while (true) yield new Uint8Array(); })();
  const result = await run(["-"], { limits: { maxSteps: 12 } }, { stdin: source() });
  assert.equal(result.exitCode, 1); assert.match(result.stderr, /step limit/);
  const controller = new AbortController(), reason = new FsError("ENOENT", { message: "abort empty stream" });
  const running = run(["-"], {}, { stdin: source(), signal: controller.signal });
  const check = assert.rejects(running, error => error === reason);
  const timer = setTimeout(() => controller.abort(reason), 5);
  try { await check; } finally { clearTimeout(timer); }
});

test("abort during pending stream read returns upstream and observes late rejection", async () => {
  const started = deferred(), controller = new AbortController(), reason = new FsError("ENOENT", { message: "cancel read" });
  let rejectRead!: (reason: unknown) => void, returned = false;
  const stdin: ByteSource = { [Symbol.asyncIterator]() { return {
    next() { started.resolve(); return new Promise((_resolve, reject) => { rejectRead = reject; }); },
    async return() { returned = true; return { done: true, value: undefined }; },
  }; } };
  const running = run(["-"], {}, { stdin, signal: controller.signal });
  const check = assert.rejects(running, error => error === reason);
  await started.promise; controller.abort(reason); await check;
  rejectRead(new Error("late rejected read")); await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(returned, true);
});

test("pending lookup and retained reads propagate signal and observe late rejections", async () => {
  for (const method of ["lookup", "read"] as const) {
    const memory = createMemoryFuseFileSystem(); await writeFuseFile(memory, "/entry", Buffer.from("hello"));
    const started = deferred(), controller = new AbortController(), reason = new FsError("ENOENT", { message: "cancel host" });
    let rejectHost!: (reason: unknown) => void, suppliedSignal: AbortSignal | undefined;
    const fs = proxyFs(memory, { [method](...args: unknown[]) {
      suppliedSignal = (args.at(-1) as FsOptions).signal;
      started.resolve(); return new Promise((_resolve, reject) => { rejectHost = reject; });
    } });
    const running = run(["entry"], {}, { fs, signal: controller.signal });
    const check = assert.rejects(running, error => error === reason);
    await started.promise; controller.abort(reason); await check;
    assert.equal(suppliedSignal!.aborted, true); rejectHost(new Error("late host failure"));
    await new Promise<void>(resolve => setImmediate(resolve));
  }
});

test("family deadline interrupts uncooperative host operations without claiming to stop their effects", async () => {
  const fs = proxyFs(createMemoryFuseFileSystem(), { lookup() { return new Promise(() => {}); } });
  await assert.rejects(run(["entry"], { limits: { maxDurationMs: 5 } }, { fs }), /time limit exceeded/);
});

test("deadline does not retry a blocked diagnostic sink after timeout", async context => {
  let now = 0;
  context.mock.method(performance, "now", () => now);
  context.mock.timers.enable({ apis: ["setTimeout"] });
  for (const [args, destination] of [[["missing"], "stdout"], [["-f", "missing"], "stderr"]] as const) {
    let writes = 0;
    const started = deferred();
    const running = run(args, { limits: { maxDurationMs: 5 } }, { [destination]: { write() {
      writes++; started.resolve(); return new Promise(() => {});
    } } });
    const check = assert.rejects(running, /time limit exceeded/);
    await started.promise;
    now += 5;
    context.mock.timers.tick(5);
    await check;
    assert.equal(writes, 1);
  }
});

test("sink backpressure blocks next operand; rejection and abort retain their identities", async () => {
  const backing = createMemoryFuseFileSystem(); const fs = backing; await writeFuseFile(backing, "/one", Buffer.from("hello")); await writeFuseFile(backing, "/two", Buffer.from("world"));
  const started = deferred(), controller = new AbortController(), reason = new FsError("EIO", { message: "abort sink" });
  let inspected = 0, rejectWrite!: (reason: unknown) => void;
  const proxy = proxyFs(fs, {
    async open(...args: Parameters<typeof fs.open>) { inspected++; return fs.open(...args); },
    async openSnapshot(...args: Parameters<NonNullable<typeof fs.openSnapshot>>) { inspected++; return fs.openSnapshot!(...args); },
  });
  const running = run(["one", "two"], {}, { fs: proxy, signal: controller.signal, stdout: { write() {
    started.resolve(); return new Promise((_resolve, reject) => { rejectWrite = reject; });
  } } });
  const check = assert.rejects(running, error => error === reason);
  await started.promise; assert.equal(inspected, 1); controller.abort(reason); await check;
  rejectWrite(new Error("late write failure")); await new Promise<void>(resolve => setImmediate(resolve));
  const broken = new FsError("EPIPE", { message: "sink closed" });
  await assert.rejects(run(["one"], {}, { fs, stdout: { async write() { throw broken; } } }), error => error === broken);
  await assert.rejects(run(["missing"], {}, { fs, stdout: { async write() { throw broken; } } }), error => error === broken);
  await assert.rejects(run(["-f", "missing"], {}, { fs, stderr: { async write() { throw broken; } } }), error => error === broken);
});
