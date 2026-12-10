import { setattrFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Shell, ShellLimitError, agentCommands, createMemoryFuseFileSystem, FsError,
  type ByteSource, type FuseFileSystem, type FuseInode,
} from "../../src/index.js";
import { cmpCommand } from "../../src/commands/cmp.js";
import type { CommandContext } from "../../src/contracts/command.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function producer(chunks: readonly Uint8Array[], close?: () => Promise<void>) {
  const state = { opened: 0, next: 0, returned: 0, closed: false };
  const slab = new Uint8Array(Math.max(0, ...chunks.map(chunk => chunk.length)));
  const source: ByteSource = { [Symbol.asyncIterator]() {
    state.opened++;
    let offset = 0;
    return {
      async next() {
        state.next++;
        slab.fill(0xee);
        const chunk = chunks[offset++];
        if (!chunk) return { done: true, value: undefined };
        slab.set(chunk);
        return { done: false, value: slab.subarray(0, chunk.length) };
      },
      async return() {
        state.returned++;
        slab.fill(0xdd);
        await close?.();
        state.closed = true;
        return { done: true, value: undefined };
      },
    };
  } };
  let chunkIndex = 0, chunkOffset = 0;
  return { state, source,
    open() { state.opened++; },
    async read(maximum: number) {
      state.next++;
      slab.fill(0xee);
      while (chunks[chunkIndex] && chunkOffset === chunks[chunkIndex]!.length) { chunkIndex++; chunkOffset = 0; }
      const chunk = chunks[chunkIndex];
      if (!chunk) return new Uint8Array();
      const count = Math.min(maximum, chunk.length - chunkOffset);
      slab.set(chunk.subarray(chunkOffset, chunkOffset + count));
      chunkOffset += count;
      return slab.subarray(0, count);
    },
    async release() { state.returned++; slab.fill(0xdd); await close?.(); state.closed = true; },
  };
}

async function fixture(overrides: Partial<FuseFileSystem> | ((core: FuseFileSystem) => Partial<FuseFileSystem>) = {}) {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/left", Uint8Array.of(0x80, 0, 0xff, 10, 1, 2));
  await writeFuseFile(memory, "/right", Uint8Array.of(0x80, 0, 0xff, 10, 1, 2));
  const core = memory;
  const fs = { ...core, ...(typeof overrides === "function" ? overrides(core) : overrides) };
  const shell = new Shell({ fs }).use(agentCommands());
  return { shell, memory, fs };
}

function nativeInputs(left: ReturnType<typeof producer>, right: ReturnType<typeof producer>) {
  return (core: FuseFileSystem): Partial<FuseFileSystem> => {
    const inputs = new Map<FuseInode, typeof left>();
    return {
      async lookup(...args) {
        const entry = await core.lookup(...args);
        const name = new TextDecoder().decode(args[1]);
        if (name === "left" || name === "right") inputs.set(entry.ino, name === "left" ? left : right);
        return entry;
      },
      async open(...args) { const fh = await core.open(...args); inputs.get(args[0])!.open(); return fh; },
      async read(ino, _fh, _offset, maximum, options) {
        assert.ok(options?.signal); options.signal.throwIfAborted();
        return inputs.get(ino)!.read(maximum);
      },
      async release(...args) { await core.release(...args); await inputs.get(args[0])!.release(); },
    };
  };
}

for (const [leftWidth, rightWidth] of [[1, 3], [4, 1], [2, 5]]) {
  test(`cmp preserves reused native buffers across short reads ${leftWidth}/${rightWidth}`, async () => {
    const payload = Uint8Array.of(0x80, 0, 0xff, 10, 0x81, 13, 0xc0, 0xaf, 1);
    const split = (width: number) => {
      const chunks: Uint8Array[] = [new Uint8Array()];
      for (let offset = 0; offset < payload.length; offset += width) {
        chunks.push(payload.slice(offset, offset + width), new Uint8Array());
      }
      return chunks;
    };
    const left = producer(split(leftWidth!));
    const right = producer(split(rightWidth!));
    const { shell } = await fixture(nativeInputs(left, right));
    try {
      const result = await shell.exec("cmp /left /right");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      assert.equal(left.state.opened, 1);
      assert.equal(right.state.opened, 1);
    } finally { await shell.dispose(); }
  });
}

test("cmp does not merge distinct invalid UTF-8 bytes with identical decoded text", async () => {
  const left = producer([Uint8Array.of(0, 0x80), Uint8Array.of(10)]);
  const right = producer([Uint8Array.of(0), new Uint8Array(), Uint8Array.of(0x81, 10)]);
  const { shell } = await fixture(nativeInputs(left, right));
  try {
    const result = await shell.exec("cmp -s /left /right");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(left.state.next, 1);
    assert.equal(left.state.returned, 1);
    assert.equal(right.state.returned, 1);
  } finally { await shell.dispose(); }
});

for (const mode of ["difference", "limit"] as const) {
  test(`cmp ${mode} awaits each admitted producer close once without another pull`, async () => {
    const entered = deferred();
    const release = deferred();
    const close = async () => { entered.resolve(); await release.promise; };
    const left = producer([Uint8Array.of(1, 2), Uint8Array.of(99)], close);
    const right = producer([Uint8Array.of(mode === "difference" ? 3 : 1, 2), Uint8Array.of(98)], close);
    const { shell } = await fixture(nativeInputs(left, right));
    let settled = false;
    const running = shell.exec(`cmp ${mode === "limit" ? "-n 1 " : ""}/left /right`);
    void running.then(() => { settled = true; }, () => { settled = true; });
    try {
      await entered.promise;
      await Promise.resolve();
      assert.equal(settled, false, "Shell settled before cooperative producer cleanup");
      release.resolve();
      const result = await running;
      assert.equal(result.exitCode, mode === "difference" ? 1 : 0, result.stderr);
      for (const side of [left, right]) assert.deepEqual(side.state, { opened: 1, next: 1, returned: 1, closed: true });
    } finally { release.resolve(); await running.catch(() => {}); await shell.dispose(); }
  });
}

test("cmp -n 0 does not pull either producer", async () => {
  const left = producer([Uint8Array.of(1)]);
  const right = producer([Uint8Array.of(2)]);
  const { shell } = await fixture(nativeInputs(left, right));
  try {
    const result = await shell.exec("cmp -n 0 /left /right");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(left.state.next + right.state.next, 0);
  } finally { await shell.dispose(); }
});

for (const reason of [false, 0, "", null]) {
  test(`cmp pending-read cancellation retains ${JSON.stringify(reason)} and awaits admitted cleanup`, async () => {
    const controller = new AbortController();
    const entered = deferred();
    const closing = deferred();
    const release = deferred();
    let opened = 0;
    let returned = 0;
    let closed = 0;
    const { shell } = await fixture(core => ({
      async open(...args) { const fh = await core.open(...args); opened++; return fh; },
      async read(_ino, _fh, _offset, _size, options) {
        entered.resolve();
        return new Promise<Uint8Array>((_, reject) => {
          if (options!.signal!.aborted) reject(options!.signal!.reason);
          else options!.signal!.addEventListener("abort", () => reject(options!.signal!.reason), { once: true });
        });
      },
      async release(...args) { await core.release(...args); returned++; closing.resolve(); await release.promise; closed++; },
    }));
    let settled = false;
    const running = shell.exec("cmp /left /right", { signal: controller.signal });
    const rejected = assert.rejects(running, error => Object.is(error, reason));
    void running.then(() => { settled = true; }, () => { settled = true; });
    try {
      await entered.promise;
      const admitted = opened;
      assert.ok(admitted > 0 && admitted <= 2);
      controller.abort(reason);
      await closing.promise;
      await Promise.resolve();
      assert.equal(settled, false, "caller cancellation bypassed producer cleanup");
      release.resolve();
      await rejected;
      assert.equal(opened, admitted);
      assert.equal(returned, admitted);
      assert.equal(closed, admitted);
    } finally { release.resolve(); controller.abort(reason); await running.catch(() => {}); await shell.dispose(); }
  });
}

for (const denied of [false, true]) {
  test(`cmp native reads honor admission and bounded requests: denied=${denied}`, async () => {
    const reads: number[] = [];
    const { shell } = await fixture(core => ({
      async open(...args) { if (denied) throw new FsError("EACCES"); return core.open(...args); },
      async read(...args) {
        assert.ok(args[4]?.signal);
        assert.ok(args[3] > 0 && args[3] <= 4096);
        if (args[2] === 0n) reads.push(args[3]);
        return core.read(...args);
      },
    }));
    try {
      const result = await shell.exec("cmp /left /right");
      assert.equal(result.exitCode, denied ? 2 : 0, result.stderr);
      assert.equal(reads.length, denied ? 0 : 2);
    } finally { await shell.dispose(); }
  });
}

test("cmp canceled path admission never opens a late producer", async () => {
  const controller = new AbortController();
  const entered = deferred();
  const left = producer([Uint8Array.of(1)]);
  const right = producer([Uint8Array.of(1)]);
  const { shell } = await fixture(core => {
    const inputs = nativeInputs(left, right)(core);
    return { ...inputs, async lookup(...args) {
      if (new TextDecoder().decode(args[1]) === "right") {
        entered.resolve();
        const signal = args[2]!.signal!;
        await new Promise<void>((_, reject) => {
          if (signal.aborted) reject(signal.reason);
          else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      }
      return inputs.lookup!(...args);
    } };
  });
  const running = shell.exec("cmp /left /right", { signal: controller.signal });
  const rejected = assert.rejects(running, error => error === false);
  try {
    await entered.promise;
    const admitted = left.state.opened;
    controller.abort(false);
    await rejected;
    assert.equal(right.state.opened, 0);
    assert.equal(left.state.opened, admitted);
    assert.equal(left.state.returned, admitted);
    assert.equal(left.state.closed, admitted === 1);
  } finally { controller.abort(false); await running.catch(() => {}); await shell.dispose(); }
});

test("cmp output budget rejection closes both inputs without consuming later chunks", async () => {
  const entered = deferred();
  const release = deferred();
  const close = async () => { entered.resolve(); await release.promise; };
  const left = producer([Uint8Array.of(1), Uint8Array.of(3)], close);
  const right = producer([Uint8Array.of(2), Uint8Array.of(4)], close);
  const { shell } = await fixture(nativeInputs(left, right));
  const running = shell.exec("cmp /left /right", { limits: { maxOutputBytes: 1 } });
  const rejected = assert.rejects(running, error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
  let settled = false;
  void running.then(() => { settled = true; }, () => { settled = true; });
  try {
    await entered.promise;
    await Promise.resolve();
    assert.equal(settled, false, "output refusal bypassed cooperative input cleanup");
    release.resolve();
    await rejected;
    for (const side of [left, right]) assert.deepEqual(side.state, { opened: 1, next: 1, returned: 1, closed: true });
  } finally { release.resolve(); await running.catch(() => {}); await shell.dispose(); }
});

test("cmp accepts a stdin chunk beyond 32 MiB and closes its producer after the requested prefix", async () => {
  const oversized = new Uint8Array(32 * 1024 * 1024 + 1);
  let closed = false;
  const source: ByteSource = { async *[Symbol.asyncIterator]() { try { yield oversized; assert.fail("read beyond over-budget chunk"); } finally { closed = true; } } };
  const right = producer([Uint8Array.of(0)]);
  const { shell } = await fixture(nativeInputs(producer([]), right));
  const NativeUint8Array = Uint8Array;
  const nativeSlice = NativeUint8Array.prototype.slice;
  let copies = 0;
  globalThis.Uint8Array = new Proxy(NativeUint8Array, { construct(target, args) {
    if (args[0] === oversized) copies++;
    return Reflect.construct(target, args);
  } });
  NativeUint8Array.prototype.slice = function (start, end) {
    if (this === oversized) copies++;
    return nativeSlice.call(this, start, end);
  };
  try {
    const result = await shell.exec("cmp -n1 - /right", { stdin: source });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(closed, true);
    assert.ok(copies > 0);
  } finally { globalThis.Uint8Array = NativeUint8Array; NativeUint8Array.prototype.slice = nativeSlice; await shell.dispose(); }
});

test("cmp never retries a partially consumed failed native read", async () => {
  const left = producer([Uint8Array.of(1)]), right = producer([Uint8Array.of(1), Uint8Array.of(2)]);
  const read = left.read;
  left.read = async maximum => {
    if (left.state.next) throw new FsError("ENOTSUP");
    return read(maximum);
  };
  const { shell } = await fixture(nativeInputs(left, right));
  try {
    const result = await shell.exec("cmp /left /right");
    assert.equal(result.exitCode, 2);
    assert.equal(left.state.closed, true);
    assert.equal(left.state.opened, 1);
    assert.equal(right.state.returned, right.state.opened);
  } finally { await shell.dispose(); }
});

test("cmp yields during zero-byte pulls so queued cancellation runs", async () => {
  const controller = new AbortController();
  const reason = new Error("empty-chunk task-turn cancellation");
  let handle: ReturnType<typeof setImmediate> | undefined;
  let pulls = 0;
  let returns = 0;
  let turnRan = false;
  const source: ByteSource = { [Symbol.asyncIterator]() { return {
    async next() {
      if (++pulls === 1) handle = setImmediate(() => { turnRan = true; controller.abort(reason); });
      assert.ok(pulls <= 2048, "zero-byte pulls starved the queued cancellation turn");
      return { done: false, value: new Uint8Array() };
    },
    async return() { returns++; return { done: true, value: undefined }; },
  }; } };
  const right = producer([Uint8Array.of(0)]);
  const { shell } = await fixture(nativeInputs(producer([]), right));
  try {
    await assert.rejects(shell.exec("cmp - /right", { stdin: source, signal: controller.signal }), error => error === reason);
    assert.equal(turnRan, true);
    assert.ok(pulls > 0 && pulls <= 2048);
    assert.equal(returns, 1);
    assert.equal(right.state.next, 0);
  } finally { clearImmediate(handle); controller.abort(reason); await shell.dispose(); }
});

test("cmp accepts more than 32 MiB across bounded native operand reads", async () => {
  const length = 16 * 1024 * 1024 + 1;
  let bytesRead = 0, closes = 0;
  const { shell } = await fixture(core => ({
    async read(_ino, _fh, offset, maximum) {
      assert.ok(maximum <= 4096);
      const count = Math.min(maximum, Math.max(0, length - Number(offset)));
      bytesRead += count;
      return new Uint8Array(count);
    },
    async release(...args) { closes++; return core.release(...args); },
  }));
  try {
    const result = await shell.exec(`cmp -n${length} /left /right`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(bytesRead, 2 * length);
    assert.equal(closes, 2);
  } finally { await shell.dispose(); }
});

for (const options of ["-s ".repeat(4097), `-${"s".repeat(65_537)} `]) {
  test(`cmp accepts valid options beyond the old argument ${options.startsWith("-s ") ? "count" : "byte"} cap`, async () => {
    const { shell } = await fixture();
    try {
      const result = await shell.exec(`cmp ${options}/left /right`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    } finally { await shell.dispose(); }
  });
}

test("cmp accepts a finite producer with more than 65536 empty chunks", async () => {
  let closed = false;
  const source: ByteSource = { async *[Symbol.asyncIterator]() {
    try {
      for (let index = 0; index < 65_537; index++) yield new Uint8Array();
      yield Uint8Array.of(42);
    } finally { closed = true; }
  } };
  const right = producer([Uint8Array.of(42)]);
  const { shell, fs } = await fixture(nativeInputs(producer([]), right));
  try {
    const result = await cmpCommand().execute({
      command: "cmp", args: ["-", "/right"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: source,
      stdout: { async write() { assert.fail("equal inputs must not produce stdout"); } },
      stderr: { async write() { assert.fail("empty input chunks must not cause a diagnostic"); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(closed, true);
  } finally { await shell.dispose(); }
});

test("cmp skips reused chunks on unseekable native inputs while retaining the bounded comparison prefix", async () => {
  const left = producer([Uint8Array.of(1), new Uint8Array(), Uint8Array.of(2, 128), Uint8Array.of(255, 3)]);
  const right = producer([Uint8Array.of(9, 8, 7, 128, 255), Uint8Array.of(4)]);
  const { shell } = await fixture(core => ({ ...nativeInputs(left, right)(core), async fileInfo() { return { seekable: false }; } }));
  try {
    const result = await shell.exec("cmp -i2:3 -n2 /left /right");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    assert.equal(right.state.next, 2);
    for (const side of [left, right]) assert.equal(side.state.returned, 1);
  } finally { await shell.dispose(); }
});

test("cmp cancellation during ignored stdin still awaits cooperative retirement", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel ignored input");
  let pulls = 0;
  let returned = 0;
  let handle: ReturnType<typeof setImmediate> | undefined;
  const source: ByteSource = { [Symbol.asyncIterator]() { return {
    async next() {
      if (++pulls === 1) handle = setImmediate(() => controller.abort(reason));
      assert.ok(pulls <= 2048, "skip starved queued cancellation");
      return { done: false, value: Uint8Array.of(0) };
    },
    async return() { returned++; return { done: true, value: undefined }; },
  }; } };
  const { shell } = await fixture();
  try {
    await assert.rejects(shell.exec("cmp -i9223372036854775807:0 - /right", { stdin: source, signal: controller.signal }), error => error === reason);
    assert.equal(returned, 1);
  } finally { clearImmediate(handle); controller.abort(reason); await shell.dispose(); }
});

test("cmp -s retains native read failures and closes every opened handle", async () => {
  const left = producer([]), right = producer([Uint8Array.of(0)]);
  left.read = async () => { throw new FsError("EIO"); };
  const { shell } = await fixture(nativeInputs(left, right));
  try {
    const result = await shell.exec("cmp -s /left /right");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [2, "", "cmp: /left: Input/output error\n"]);
    assert.equal(left.state.returned, 1);
    assert.equal(right.state.opened, 1);
    assert.equal(right.state.next, 0);
    assert.equal(right.state.returned, 1);
  } finally { await shell.dispose(); }
});

test("cmp does not read same-name admitted files", async () => {
  let streamsOpened = 0;
  const { shell } = await fixture({ async read() { streamsOpened++; assert.fail("same-name input was read"); } });
  try {
    for (const args of ["/left /left", "-s /left /left", "-i2 /left /left", "-n0 /left /left"]) {
      const result = await shell.exec(`cmp ${args}`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    }
    assert.equal(streamsOpened, 0);
  } finally { await shell.dispose(); }
});

for (const limit of ["1", "18446744073709551615"]) test(`cmp requests bounded stdin reads for -n${limit} without retiring borrowed input`, async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/right", Uint8Array.of(1, 2));
  let position = 0;
  const requests: number[] = [];
  const output: Uint8Array[] = [];
  const context: CommandContext = {
    command: "cmp", args: [`-n${limit}`, "-", "/right"], cwd: "/", env: { LC_ALL: "C" }, fs: memory,
    signal: new AbortController().signal,
    stdin: { [Symbol.asyncIterator]() { assert.fail("cmp bypassed bounded stdin input"); } },
    stdinInput: {
      get position() { return position; },
      async read(maxBytes, signal) {
        signal.throwIfAborted();
        requests.push(maxBytes);
        assert.ok(Number.isSafeInteger(maxBytes) && maxBytes > 0 && maxBytes <= 4096);
        if (position === 2) return { done: true, value: undefined };
        const value = Uint8Array.of(1, 2).slice(position, position + maxBytes);
        position += value.length;
        return { done: false, value };
      },
    },
    stdout: { async write(bytes) { output.push(bytes); } },
    stderr: { async write(bytes) { output.push(bytes); } },
  };
  const result = await cmpCommand().execute(context);
  assert.equal(result.exitCode, 0);
  assert.equal(output.length, 0);
  assert.equal(position, limit === "1" ? 1 : 2);
  assert.equal(requests[0], limit === "1" ? 1 : 4096);
});

test("cmp closes late retained input admission before canceled execution settles", async () => {
  const controller = new AbortController();
  const entered = deferred();
  const acquisition = deferred();
  const closing = deferred();
  const retirement = deferred();
  let opened = 0;
  let closed = 0;
  const { shell } = await fixture(core => ({
    async open(...args) {
      const fh = await core.open(...args);
      opened++; entered.resolve(); await acquisition.promise; return fh;
    },
    async getattr(...args) {
      if (args[1] !== undefined) assert.fail("metadata read after cancellation");
      return core.getattr(...args);
    },
    async read() { assert.fail("content read after cancellation"); },
    async release(...args) { await core.release(...args); closed++; closing.resolve(); await retirement.promise; },
  }));
  const running = shell.exec("cmp /left /right", { signal: controller.signal });
  const rejected = assert.rejects(running, error => error === false);
  let settled = false;
  void running.then(() => { settled = true; }, () => { settled = true; });
  try {
    await entered.promise;
    controller.abort(false);
    acquisition.resolve();
    await closing.promise;
    await Promise.resolve();
    assert.equal(settled, false);
    retirement.resolve();
    await rejected;
    assert.deepEqual([opened, closed], [1, 1]);
  } finally { acquisition.resolve(); retirement.resolve(); controller.abort(false); await running.catch(() => {}); await shell.dispose(); }
});

test("cmp rejects a retained handle's oversized response and closes both admitted handles once", async () => {
  let closed = 0;
  let reads = 0;
  const { shell } = await fixture(core => ({
    async read(_ino, _fh, _position, maximum) { reads++; assert.equal(maximum, 1); return new Uint8Array(2); },
    async release(...args) { await core.release(...args); closed++; },
  }));
  try {
    const result = await shell.exec("cmp -n1 /left /right");
    assert.deepEqual([result.exitCode, result.stderr], [2, "cmp: /left: Input/output error\n"]);
    assert.deepEqual([reads, closed], [1, 2]);
  } finally { await shell.dispose(); }
});

test("cmp -s admits and closes huge unequal regular files without reading their contents", async () => {
  const size = 17 * 1024 * 1024;
  const memory = createMemoryFuseFileSystem({ maxFileBytes: size + 1, maxRetainedBytes: 40 * 1024 * 1024 });
  await writeFuseFile(memory, "/left", new Uint8Array());
  await writeFuseFile(memory, "/right", new Uint8Array());
  await setattrFusePath(memory, "/left", { size: BigInt(size) });
  await setattrFusePath(memory, "/right", { size: BigInt(size + 1) });
  let opened = 0;
  let closed = 0;
  let contentReads = 0;
  const core = memory;
  const fs = { ...core,
    async open(...args: Parameters<typeof core.open>) { const fh = await core.open(...args); opened++; return fh; },
    async read(...args: Parameters<typeof core.read>) { contentReads++; return core.read(...args); },
    async release(...args: Parameters<typeof core.release>) { closed++; return core.release(...args); },
  };
  const shell = new Shell({ fs }).use(agentCommands());
  try {
    for (const flags of ["-s", `-s -n${size + 1}`, "-s -i1:0"]) {
      const result = await shell.exec(`cmp ${flags} /left /right`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "", ""]);
    }
    assert.deepEqual([opened, closed, contentReads], [6, 6, 0]);
    await setattrFusePath(memory, "/left", {mode:0});
    const denied = await shell.exec("cmp -s /left /right");
    assert.deepEqual([denied.exitCode, denied.stdout, denied.stderr], [2, "", ""]);
    assert.deepEqual([opened, closed, contentReads], [6, 6, 0]);
  } finally { await shell.dispose(); }
});

for (const mode of ["limit boundary", "equal remaining sizes", "character metadata"] as const) {
  test(`cmp -s does not use size inequality for ${mode}`, async () => {
    let reads = 0;
    const { shell, memory } = await fixture(core => ({
      async getattr(...args) {
        const stat = await core.getattr(...args);
        return mode === "character metadata" && args[1] !== undefined ? { ...stat, type: "character" as const } : stat;
      },
      async read() { reads++; throw new FsError("EIO"); },
    }));
    await writeFuseFile(memory, "/left", new Uint8Array(2));
    await writeFuseFile(memory, "/right", new Uint8Array(3));
    try {
      const flags = mode === "limit boundary" ? "-n2" : mode === "equal remaining sizes" ? "-i1:2" : "";
      const result = await shell.exec(`cmp -s ${flags} /left /right`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [2, "", "cmp: /left: Input/output error\n"]);
      assert.equal(reads, 1);
    } finally { await shell.dispose(); }
  });
}

test("cmp -s cannot infer size inequality for stdin without metadata", async () => {
  let reads = 0, returned = 0;
  const stdin: ByteSource = { [Symbol.asyncIterator]() { return {
    async next(): Promise<IteratorResult<Uint8Array>> { reads++; throw new FsError("EIO"); },
    async return() { returned++; return { done: true, value: undefined }; },
  }; } };
  const { shell } = await fixture();
  try {
    const result = await shell.exec("cmp -s - /right", { stdin });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [2, "", "cmp: -: Input/output error\n"]);
    assert.equal(reads, 1);
    assert.equal(returned, 1);
  } finally { await shell.dispose(); }
});

for (const phase of ["stat", "read"] as const) {
  for (const reason of [undefined, false, 0, "", null]) {
    for (const mode of reason === undefined ? ["failure", "close failure"] as const : ["failure", "abort", "close failure"] as const) {
      test(`cmp direct retained ${phase} ${mode} ${String(reason)} drains work before close and preserves the primary outcome`, async () => {
        const memory = createMemoryFuseFileSystem();
        await writeFuseFile(memory, "/left", Uint8Array.of(1));
        await writeFuseFile(memory, "/right", Uint8Array.of(1));
        const core = memory;
        const leftEntry = await core.lookup(core.root, new TextEncoder().encode("left"));
        const controller = new AbortController();
        const entered = deferred();
        const releaseOperation = deferred();
        const closeEntered = deferred();
        const releaseClose = deferred();
        const events: string[] = [];
        const errors: unknown[] = [];
        let cleanup: (() => void | Promise<void>) | undefined;
        let operationFinished = false;
        let leftCloseStarted = false;
        let opened = 0;
        let closed = 0;
        const delayedOperation = async (signal: AbortSignal | undefined): Promise<void> => {
          assert.ok(signal);
          entered.resolve();
          await releaseOperation.promise;
          operationFinished = true;
          events.push("operation finished");
          if (mode === "failure") throw reason;
          signal.throwIfAborted();
        };
        const fs: FuseFileSystem = { ...core,
          async open(...args) {
            assert.ok(cleanup, "cleanup must be registered before retained acquisition");
            const fh = await core.open(...args); opened++; return fh;
          },
          async getattr(...args) {
            if (args[0] === leftEntry.ino && args[1] !== undefined && phase === "stat") await delayedOperation(args[2]?.signal);
            return core.getattr(...args);
          },
          async read(...args) {
            assert.equal(args[3], 1);
            if (args[0] === leftEntry.ino && phase === "read") await delayedOperation(args[4]?.signal);
            return core.read(...args);
          },
          async release(...args) {
            if (args[0] === leftEntry.ino) {
              leftCloseStarted = true;
              events.push("left close started");
              closeEntered.resolve();
            }
            await releaseClose.promise;
            await core.release(...args);
            closed++;
            throw mode === "close failure" ? reason : reason === false ? 0 : false;
          },
        };
        const stdout: Uint8Array[] = [];
        const stderr: Uint8Array[] = [];
        const context: CommandContext = {
          command: "cmp", args: ["-n1", "/left", "/right"], cwd: "/", env: { LC_ALL: "C" }, fs,
          signal: controller.signal, stdin: producer([]).source,
          stdout: { async write(bytes) { stdout.push(new Uint8Array(bytes)); } },
          stderr: { async write(bytes) { stderr.push(new Uint8Array(bytes)); } },
          registerCleanup(callback) { assert.equal(cleanup, undefined); cleanup = callback; },
          onInternalError(error) { errors.push(error); },
        };
        let settled = false;
        let cleanupSettled = false;
        let closing: Promise<void> | undefined;
        const running = Promise.resolve(cmpCommand().execute(context));
        const outcome = running.then(result => ({ result }), (error: unknown) => ({ error }));
        void outcome.then(() => { settled = true; });
        try {
          await entered.promise;
          if (mode === "abort") {
            controller.abort(reason);
            closing = Promise.resolve(cleanup!());
            void closing.then(() => { cleanupSettled = true; });
            await new Promise<void>(resolve => setImmediate(resolve));
            assert.equal(operationFinished, false);
            assert.equal(leftCloseStarted, false, "retained handle closed while its operation was still pending");
            assert.equal(cleanupSettled, false);
            assert.equal(settled, false);
          }
          releaseOperation.resolve();
          await closeEntered.promise;
          closing ??= Promise.resolve(cleanup!());
          await Promise.resolve();
          assert.equal(operationFinished, true);
          assert.equal(settled, false, "execution settled while retained close was pending");
          releaseClose.resolve();
          const observed = await outcome;
          await closing;
          assert.deepEqual(events, ["operation finished", "left close started"]);
          assert.equal(closed, opened);
          assert.equal(opened, phase === "stat" && mode !== "close failure" ? 1 : 2);
          assert.equal(stdout.length, 0);
          if (mode === "abort") {
            assert.ok("error" in observed);
            assert.ok(Object.is(observed.error, reason));
            assert.deepEqual(errors, []);
            assert.equal(stderr.length, 0);
          } else {
            assert.deepEqual(observed, { result: { exitCode: 2 } });
            assert.deepEqual(errors, [reason]);
            assert.equal(Buffer.concat(stderr).toString(), "cmp: internal error\n");
          }
        } finally {
          releaseOperation.resolve();
          releaseClose.resolve();
          await outcome;
          await closing;
          await cleanup?.();
          await core.forget(leftEntry.ino, 1);
        }
      });
    }
  }
}
