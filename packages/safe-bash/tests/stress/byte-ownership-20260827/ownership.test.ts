import { readFuseFile, readFuseFileStream, resolveFusePath, type FuseFileHandle, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import {
  Shell, MockS3Client, createS3FuseFileSystem, createMemoryFuseFileSystem, createReadOnlyFuseFileSystem,
  collectBytes, createBytePipe, pipeBytes, standardCommands, createByteCommands,
  type ByteSource, type ShellResult,
} from "../../../src/index.js";

import { collect } from "../../../src/commands/internal.js";
import { vectors } from "./expectations.js";

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");
const signal = (): AbortSignal => new AbortController().signal;
const timeout = { timeout: 15_000 };

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>(accept => { resolve = accept; });
  return { promise, resolve };
}

function borrowed(kind: "Buffer" | "Uint8Array", events: string[]): ByteSource {
  const backing = kind === "Buffer" ? Buffer.alloc(11, 0x7e) : new Uint8Array(11).fill(0x7e);
  const window = backing.subarray(4, 7);
  assert.equal(window.byteOffset - backing.byteOffset, 4);
  return (async function* () {
    try {
      for (const [index, input] of vectors.chunks.entries()) {
        window.set(Buffer.from(input, "hex"));
        events.push(`yield:${index}:${hex(window)}`);
        yield window;
        events.push(`next:${index}`);
      }
    } finally {
      window.fill(0);
      events.push("finally:zero");
      assert.equal(backing[3], 0x7e);
      assert.equal(backing[7], 0x7e);
    }
  })();
}

function report(id: string, actual: unknown, expected: unknown, events: readonly string[] = []): void {
  console.log(`OWNERSHIP ${JSON.stringify({ id, actual, expected, events })}`);
  assert.deepEqual(actual, expected);
}

function shellFor(context: TestContext, fs: FuseFileSystem = createMemoryFuseFileSystem()): Shell {
  const shell = new Shell({ fs }).use(standardCommands());
  for (const command of createByteCommands()) shell.register(command);
  context.after(async () => { await shell.dispose(); });
  return shell;
}

async function named(context: TestContext, kind: "Buffer" | "Uint8Array", events: string[]): Promise<ReturnType<typeof createMemoryFuseFileSystem>> {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from(vectors.whole, "hex"));
  const native = fs;
  const input = await resolveFusePath(fs, "/input");
  context.after(() => input.forget());
  const open = native.open.bind(native), openSnapshot = native.openSnapshot!.bind(native), read = native.read.bind(native), release = native.release.bind(native);
  const readers = new Map<FuseFileHandle, Uint8Array>();
  const backing = () => (kind === "Buffer" ? Buffer.alloc(11, 0x7e) : new Uint8Array(11).fill(0x7e));
  context.after(() => assert.equal(readers.size, 0));
  native.open = async (ino, options) => {
    const handle = await open(ino, options);
    if (ino === input.ino) readers.set(handle, backing());
    return handle;
  };
  native.openSnapshot = async (ino, options) => {
    const handle = await openSnapshot(ino, options);
    if (ino === input.ino) readers.set(handle, backing());
    return handle;
  };
  native.read = async (ino, handle, offset, maximum, options) => {
    const reader = readers.get(handle);
    if (!reader) return read(ino, handle, offset, maximum, options);
    assert.ok(options?.signal);
    options.signal.throwIfAborted();
    // Keep the memory file's positioned-read contract, including short reads.
    const input = await read(ino, handle, offset, Math.min(maximum, 3), options);
    const bytes = reader.subarray(4, 4 + input.length);
    bytes.set(input);
    events.push(`read:${offset}:${hex(bytes)}`);
    return bytes;
  };
  native.release = async (ino, handle) => {
    const reader = readers.get(handle);
    readers.delete(handle);
    try {
      if (reader) {
        reader.subarray(4, 7).fill(0);
        events.push("finally:zero");
        assert.equal(reader[3], 0x7e);
        assert.equal(reader[7], 0x7e);
      }
    }
    finally { await release(ino, handle); }
  };
  return fs;
}

function resultBytes(result: ShellResult): object {
  return { stdout: hex(result.stdoutBytes), stderr: hex(result.stderrBytes), exitCode: result.exitCode };
}

const success = (stdout: string): object => ({ stdout, stderr: "", exitCode: 0 });

test("01 contract collector snapshots borrowed Buffer windows", timeout, async () => {
  const events: string[] = [];
  const result = await collectBytes(borrowed("Buffer", events), { maxBytes: 6 });
  assert.deepEqual(events, vectors.events);
  report("01", hex(result), vectors.whole, events);
});

for (const [id, kind] of [["02", "Buffer"], ["03", "Uint8Array"]] as const) {
  test(`${id} shared collector ${kind} next-read/finalizer ownership`, timeout, async () => {
    const events: string[] = [];
    const result = await collect(borrowed(kind, events), signal(), 6);
    assert.deepEqual(events, vectors.events);
    report(id, hex(result), vectors.whole, events);
  });
}

for (const [id, kind, command, expected] of [
  ["04", "Buffer", "tail -n 1 /input", vectors.whole],
  ["05", "Uint8Array", "tail -n 1 /input", vectors.whole],
  ["06", "Buffer", "tail -c 4 /input", vectors.tail4],
  ["07", "Uint8Array", "tail -c 4 /input", vectors.tail4],
] as const) {
  test(`${id} public named VFS ${command} ${kind}`, timeout, async context => {
    const events: string[] = [];
    const result = await shellFor(context, (await named(context, kind, events))).exec(command);
    assert.deepEqual(events, command === "tail -n 1 /input"
      ? ["read:0:00ffc3", "read:3:a9410a", "read:0:00ffc3", "read:3:a9410a", "finally:zero"]
      : ["read:2:c3a941", "read:5:0a", "finally:zero"]);
    report(id, resultBytes(result), success(expected), events);
  });
}

for (const kind of ["Buffer", "Uint8Array"] as const) {
  for (const [command, expected] of [["tail -n 1", vectors.whole], ["tail -c 4", vectors.tail4]] as const) {
    test(`08 public stdin ${command} owns borrowed ${kind} windows`, timeout, async context => {
      const events: string[] = [];
      const result = await shellFor(context).exec(command, { stdin: borrowed(kind, events) });
      assert.deepEqual(events, vectors.events);
      report("08", resultBytes(result), success(expected), events);
    });
  }
}

test("09 public stdout capture owns bytes after awaited write", timeout, async context => {
  const events: string[] = [];
  const shell = shellFor(context);
  shell.register({ name: "emit-owned", async execute(command) {
    const backing = Buffer.alloc(11, 0x7e);
    const window = backing.subarray(4, 7);
    try {
      for (const [index, input] of vectors.chunks.entries()) {
        window.set(Buffer.from(input, "hex"));
        await command.stdout.write(window);
        events.push(`write-complete:${index}`);
      }
    } finally { window.fill(0); events.push("finally:zero"); }
    return { exitCode: 0 };
  } });
  const accepted: string[] = [];
  const result = await shell.exec("emit-owned", { stdout: { async write(bytes) {
    accepted.push(hex(bytes));
    events.push(`external-accept:${accepted.length - 1}`);
  } } });
  assert.deepEqual(events, ["external-accept:0", "write-complete:0", "external-accept:1", "write-complete:1", "finally:zero"]);
  assert.deepEqual(accepted, vectors.chunks);
  report("09", resultBytes(result), success(vectors.whole), events);
});

test("10 byte pipe awaited write reuse with acceptance handshake", timeout, async context => {
  const events: string[] = [];
  const pipe = createBytePipe({ highWaterMark: 3 });
  context.after(async () => { await pipe.abort(); });
  const window = Buffer.alloc(9).subarray(3, 6);
  window.set(Buffer.from(vectors.chunks[0]!, "hex"));
  await pipe.writable.write(window);
  events.push("first-write-complete");
  window.set(Buffer.from(vectors.chunks[1]!, "hex"));
  let completed = false;
  const second = pipe.writable.write(window).then(() => { completed = true; events.push("second-write-complete"); });
  await Promise.resolve();
  assert.equal(completed, false);
  const iterator = pipe.readable[Symbol.asyncIterator]();
  const first = await iterator.next();
  assert.equal(first.done, false);
  const firstHex = hex(first.value!);
  events.push(`first-read:${firstHex}`);
  await second;
  window.fill(0);
  events.push("after-write:zero");
  const next = await iterator.next();
  assert.equal(next.done, false);
  const nextHex = hex(next.value!);
  await pipe.close();
  assert.equal((await iterator.next()).done, true);
  report("10", firstHex + nextHex, vectors.whole, events);
});

test("11 public named cat consumes before next-read reuse", timeout, async context => {
  const events: string[] = [];
  const result = await shellFor(context, (await named(context, "Buffer", events))).exec("cat /input");
  assert.deepEqual(events, ["read:0:00ffc3", "read:3:a9410a", "read:6:", "finally:zero"]);
  report("11", resultBytes(result), success(vectors.whole), events);
});

test("12 public named head captures before early finalizer zero", timeout, async context => {
  const events: string[] = [];
  const result = await shellFor(context, (await named(context, "Buffer", events))).exec("head -c 2 /input");
  assert.deepEqual(events, ["read:0:00ff", "finally:zero"]);
  report("12", resultBytes(result), success(vectors.prefix2), events);
});

test("13 public cat tee base64 pipeline preserves VFS bytes/effects", timeout, async context => {
  const events: string[] = [];
  const fs = await named(context, "Buffer", events);
  const result = await shellFor(context, fs).exec("cat /input | tee /out | base64 -w 0");
  assert.deepEqual(events, ["read:0:00ffc3", "read:3:a9410a", "read:6:", "finally:zero"]);
  const actual = { ...resultBytes(result), file: hex(await readFuseFile(fs, "/out")) };
  report("13", actual, { ...success(vectors.base64), file: vectors.whole }, events);
});

test("14 readonly positioned tail preserves borrowed bytes", timeout, async context => {
  const events: string[] = [];
  const fs = createReadOnlyFuseFileSystem(await named(context, "Buffer", events));
  const result = await shellFor(context, fs).exec("tail -n 1 /input");
  assert.deepEqual(events, ["read:0:00ffc3", "read:3:a9410a", "read:0:00ffc3", "read:3:a9410a", "finally:zero"]);
  report("14", resultBytes(result), success(vectors.whole), events);
});

test("15 memory awaited writes and returned read bytes are independent", timeout, async () => {
  const observed: string[] = [];
  const events: string[] = [];
  for (const kind of ["Buffer", "Uint8Array"] as const) {
    const fs = createMemoryFuseFileSystem();
    const backing = kind === "Buffer" ? Buffer.alloc(12) : new Uint8Array(12);
    const window = backing.subarray(3, 9);
    window.set(Buffer.from(vectors.whole, "hex"));
    await writeFuseFile(fs, "/file", window);
    window.fill(0);
    const returned = await readFuseFile(fs, "/file");
    observed.push(hex(returned));
    returned.fill(0);
    for await (const chunk of readFuseFileStream(fs, "/file", { chunkSize: 2 })) chunk.fill(0);
    observed.push(hex(await readFuseFile(fs, "/file")));
    await writeFuseFile(fs, "/stream", borrowed(kind, events));
    observed.push(hex(await readFuseFile(fs, "/stream")));
  }
  assert.deepEqual(events, [...vectors.events, ...vectors.events]);
  report("15", observed, Array<string>(6).fill(vectors.whole), events);
});

test("16 readonly readFile snapshots delegate Buffer storage", timeout, async () => {
  const delegate = createMemoryFuseFileSystem();
  const backing = Buffer.alloc(12, 0x7e);
  const stored = backing.subarray(3, 9);
  stored.set(Buffer.from(vectors.whole, "hex"));
  await writeFuseFile(delegate, "/input", stored);
  delegate.read = async (_ino, _handle, offset, size) => stored.subarray(Number(offset), Number(offset) + size);
  const fs = createReadOnlyFuseFileSystem(delegate);
  const returned = await readFuseFile(fs, "/input");
  const original = hex(returned);
  returned.fill(0);
  const next = await readFuseFile(fs, "/input");
  stored.fill(0);
  report("16", [original, hex(next), backing[2], backing[9]], [vectors.whole, vectors.whole, 0x7e, 0x7e]);
  await assert.rejects(writeFuseFile(fs, "/input", new Uint8Array()), { code: "EROFS", path: "/input" });
});

test("17 readonly stream snapshots before consumer mutation and finalizer", timeout, async () => {
  const delegate = createMemoryFuseFileSystem();
  const stored = Buffer.alloc(9).subarray(3, 6);
  const events: string[] = [];
  await writeFuseFile(delegate, "/input", Buffer.from(vectors.whole, "hex"));
  const source = (async function* () {
    try {
      stored.set(Buffer.from(vectors.chunks[0]!, "hex"));
      yield stored;
      assert.equal(hex(stored), vectors.chunks[0]);
      events.push("consumer-did-not-mutate-storage");
      stored.set(Buffer.from(vectors.chunks[1]!, "hex"));
      yield stored;
    } finally { stored.fill(0); events.push("finally:zero"); }
  })();
  const release = delegate.release;
  delegate.read = async (_ino, _handle, _offset, size) => {
    const next = await source.next();
    const bytes = next.done ? new Uint8Array() : next.value;
    assert.ok(bytes.length <= size);
    return bytes;
  };
  delegate.release = async (...args) => {
    try { await source.return(); }
    finally { await release(...args); }
  };
  const iterator = readFuseFileStream(createReadOnlyFuseFileSystem(delegate), "/input")[Symbol.asyncIterator]();
  const first = await iterator.next();
  assert.equal(first.done, false);
  const original = hex(first.value!);
  first.value!.fill(0);
  const second = await iterator.next();
  assert.equal(second.done, false);
  await iterator.return?.(undefined);
  report("17", [original, hex(second.value!), ...events], [...vectors.chunks, "consumer-did-not-mutate-storage", "finally:zero"]);
});

test("18 S3 mock backed FS snapshots writes and readonly read bytes", timeout, async () => {
  const mock = new MockS3Client({ buckets: ["owned"] });
  const fs = createS3FuseFileSystem({ transport: mock, bucket: "owned" });
  assert.ok(fs.read);
  assert.ok(fs.write);
  const bytes = Buffer.alloc(12).subarray(3, 9);
  bytes.set(Buffer.from(vectors.whole, "hex"));
  await writeFuseFile(fs, "/file", bytes);
  bytes.fill(0);
  const first = await readFuseFile(fs, "/file");
  const original = hex(first);
  first.fill(0);
  for await (const chunk of readFuseFileStream(fs, "/file")) chunk.fill(0);
  const readonly = createReadOnlyFuseFileSystem(fs);
  (await readFuseFile(readonly, "/file")).fill(0);
  const events: string[] = [];
  await writeFuseFile(fs, "/stream", borrowed("Buffer", events));
  report("18", [original, hex(await readFuseFile(fs, "/file")), hex(await readFuseFile(fs, "/stream"))], Array<string>(3).fill(vectors.whole), events);
});

test("19 collector byte-limit and sink-error preserve cleanup/error identity", timeout, async () => {
  const events: string[] = [];
  await assert.rejects(collectBytes(borrowed("Buffer", events), { maxBytes: 2 }), { code: "EFBIG" });
  assert.deepEqual(events, ["yield:0:00ffc3", "finally:zero"]);
  const reason = new Error("owned-sink-failure");
  const rejected: string[] = [];
  await assert.rejects(pipeBytes(borrowed("Buffer", rejected), { async write() { throw reason; } }), error => error === reason);
  assert.deepEqual(rejected, ["yield:0:00ffc3", "finally:zero"]);
  report("19", [events, rejected], [["yield:0:00ffc3", "finally:zero"], ["yield:0:00ffc3", "finally:zero"]]);
});

test("20 public sink acceptance barrier and cancellation finalize named source", timeout, async context => {
  const events: string[] = [];
  const controller = new AbortController();
  const reason = new Error("owned-cancellation");
  const entered = deferred();
  const released = deferred();
  context.after(() => { released.resolve(); });
  const shell = shellFor(context, (await named(context, "Buffer", events)));
  const execution = shell.exec("cat /input", { signal: controller.signal, stdout: { async write(bytes) {
    assert.equal(hex(bytes), vectors.chunks[0]);
    entered.resolve();
    await released.promise;
  } } });
  const rejected = assert.rejects(execution, error => error === reason);
  await entered.promise;
  assert.deepEqual(events, ["read:0:00ffc3"]);
  controller.abort(reason);
  released.resolve();
  await rejected;
  await shell.dispose();
  report("20", events, ["read:0:00ffc3", "finally:zero"]);
});
