import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMountFuseFileSystem, FsError, createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { standardCommands } from "../../src/commands/index.js";
import { input } from "../../src/commands/internal.js";
import { collectBytes, toByteSource, type CommandContext } from "../../src/contracts/index.js";
import { Shell, ShellLimitError } from "../../src/shell/index.js";

for (const command of ["cat /big", "head /big", "tail /big", "grep x /big", "sort /big", "uniq /big", "cut -c1 /big", "cp /big /copy", "cmp /big /other", "shuf /big", "printf '%0100d' 1 | numfmt"]) {
  test(`${command} enforces the shell file input budget`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/big", new TextEncoder().encode("x".repeat(1024)));
    await writeFuseFile(fs, "/other", new TextEncoder().encode("x".repeat(1024)));
    const shell = new Shell({ fs: fs, limits: { maxInputBytes: 32 } }).use(standardCommands());
    try { await assert.rejects(shell.exec(command), error => error instanceof ShellLimitError && error.limit === "maxInputBytes"); }
    finally { await shell.dispose(); }
  });
}

test("cp counts successive retained reads and accepts the exact byte limit", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = new Uint8Array(65_537).fill(120);
  await writeFuseFile(fs, "/big", bytes);
  const shell = new Shell({ fs: fs, limits: { maxInputBytes: bytes.length } }).use(standardCommands());
  try {
    assert.equal((await shell.exec("cp /big /exact")).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/exact"), bytes);
    await assert.rejects(shell.exec("cp /big /overflow", { limits: { maxInputBytes: bytes.length - 1 } }),
      error => error instanceof ShellLimitError && error.limit === "maxInputBytes");
  } finally { await shell.dispose(); }
});

async function backend() {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/note", Buffer.from("native\n"));
  return memory;
}

function context(fs: FuseFileSystem, signal = new AbortController().signal): CommandContext {
  return {
    command: "cat", args: [], cwd: "/", env: {}, fs, signal, stdin: toByteSource(""),
    stdout: { async write() { assert.fail("input must not write stdout"); } },
    stderr: { async write() { assert.fail("input must not write stderr"); } },
  };
}

for (const readOnly of [false, true]) test(`native mounted commands and redirections share retained input: readOnly=${readOnly}`, async () => {
  const memory = await backend(), root = createMemoryFuseFileSystem();
  const fs = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/data", core: memory, readOnly }]);
  const shell = new Shell({ fs }).use(standardCommands());
  try {
    for (const [script, expected] of [
      ["cat /data/note", "native\n"], ["cat < /data/note", "native\n"],
      ['read -r value < /data/note; printf "%s" "$value"', "native"],
      ['printf "%s" "$(< /data/note)"', "native"],
    ]) {
      const result = await shell.exec(script!);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, ""); assert.equal(result.stdout, expected);
    }
    const write = await shell.exec("printf changed > /data/note");
    assert.equal(write.exitCode, readOnly ? 1 : 0, write.stderr);
    if (readOnly) assert.match(write.stderr, /read-only file system/i);
    assert.equal(Buffer.from(await readFuseFile(memory, "/note")).toString(), readOnly ? "native\n" : "changed");
  } finally { await shell.dispose(); await fs.destroy(); }
});

for (const partial of [false, true]) for (const code of ["ENOTSUP", "EIO", "EACCES", "ENOENT"] as const) {
  test(`native read ${code} ${partial ? "after" : "before"} bytes preserves errors and releases once`, async () => {
    const memory = await backend(), fs = memory, failure = new FsError(code);
    const release = fs.release.bind(fs);
    let reads = 0, releases = 0;
    fs.read = async () => { if (partial && reads++ === 0) return Uint8Array.of(65); throw failure; };
    fs.release = async (...args) => { releases++; await release(...args); };
    await assert.rejects(collectBytes(input(context(fs), "/note"), { maxBytes: 100 }), error => error === failure);
    assert.equal(releases, 1);
  });
}

test("native input is acquired lazily and an unused iterator opens nothing", async () => {
  const memory = await backend(), fs = memory, open = fs.open.bind(fs);
  let opens = 0;
  fs.open = async (...args) => { opens++; return open(...args); };
  const source = input(context(fs), "/note");
  assert.equal(opens, 0);
  await source[Symbol.asyncIterator]().return?.();
  assert.equal(opens, 0);
  assert.equal(Buffer.from(await collectBytes(input(context(fs), "/note"), { maxBytes: 7 })).toString(), "native\n");
  assert.equal(opens, 1);
});

test("native input snapshots reused read buffers and advances bigint offsets", async () => {
  const memory = await backend(), fs = memory, slab = Uint8Array.of(65), positions: bigint[] = [];
  fs.read = async (_ino, _fh, offset, size, options) => {
    positions.push(offset); assert.equal(size, 65536); assert.ok(options?.signal);
    if (offset === 2n) return new Uint8Array();
    slab[0] = 65 + Number(offset); return slab;
  };
  const iterator = input(context(fs), "/note")[Symbol.asyncIterator]();
  const first = await iterator.next(), second = await iterator.next();
  assert.deepEqual(first.value, Uint8Array.of(65)); assert.deepEqual(second.value, Uint8Array.of(66));
  assert.equal((await iterator.next()).done, true); assert.deepEqual(positions, [0n, 1n, 2n]);
});

test("early native input close drains release and never pulls another chunk", async () => {
  const memory = await backend(), fs = memory, release = fs.release.bind(fs);
  let reads = 0, releases = 0, finish!: () => void, entered!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; }), gate = new Promise<void>(resolve => { finish = resolve; });
  fs.read = async () => { reads++; return Uint8Array.of(65); };
  fs.release = async (...args) => { releases++; entered(); await gate; await release(...args); };
  const iterator = input(context(fs), "/note")[Symbol.asyncIterator]();
  assert.deepEqual((await iterator.next()).value, Uint8Array.of(65));
  let settled = false;
  const closing = iterator.return!().then(() => { settled = true; });
  await ready; assert.equal(settled, false); finish(); await closing;
  assert.equal(reads, 1); assert.equal(releases, 1);
});

for (const reason of [false, 0, "", null, new FsError("ENOTSUP")]) {
  test(`native input cancellation preserves ${String(reason)} while cleanup drains admitted reads`, async () => {
    const memory = await backend(), fs = memory, release = fs.release.bind(fs), controller = new AbortController();
    let releases = 0, entered!: () => void, finish!: () => void, settled = false;
    const ready = new Promise<void>(resolve => { entered = resolve; }), gate = new Promise<void>(resolve => { finish = resolve; });
    fs.read = async (_ino, _fh, _offset, _size, options) => { entered(); await gate; options?.signal?.throwIfAborted(); return Uint8Array.of(65); };
    fs.release = async (...args) => { releases++; await release(...args); };
    const cleanups: (() => void | Promise<void>)[] = [];
    const owner = { ...context(fs, controller.signal), registerCleanup(cleanup: () => void | Promise<void>) { cleanups.push(cleanup); } };
    const reading = collectBytes(input(owner, "/note"), { maxBytes: 100 });
    const rejected = assert.rejects(reading, error => Object.is(error, reason)).then(() => { settled = true; });
    await ready; controller.abort(reason); await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, true); assert.equal(releases, 0); finish(); await rejected;
    await Promise.all(cleanups.map(cleanup => cleanup())); assert.equal(releases, 1);
  });
}

for (const reason of [undefined, null, false, 0, "", NaN, new FsError("ENOTSUP")]) {
  for (const source of ["native", "buffered stdin", "streaming stdin"] as const) {
    test(`pre-aborted ${source} preserves ${String(reason)} without acquiring input`, async () => {
      const memory = await backend(), fs = memory, controller = new AbortController();
      fs.lookup = async () => assert.fail("pre-aborted lookup");
      fs.open = async () => assert.fail("pre-aborted open"); fs.read = async () => assert.fail("pre-aborted read");
      const owner = { ...context(fs, controller.signal), stdin: source === "streaming stdin"
        ? { [Symbol.asyncIterator]() { assert.fail("pre-aborted iterator acquisition"); } } : toByteSource("unread") };
      controller.abort(reason);
      await assert.rejects(collectBytes(input(owner, source === "native" ? "/note" : "-"), { maxBytes: 100 }),
        error => Object.is(error, controller.signal.reason));
    });
  }
}

test("native mounted acquisition failure preserves the guest path and provider cause", async () => {
  const memory = await backend(), root = createMemoryFuseFileSystem(), failure = new FsError("EACCES", { syscall: "open" });
  memory.open = async () => { throw failure; };
  const fs = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/data", core: memory, readOnly: false }]);
  try {
    await assert.rejects(collectBytes(input(context(fs), "/data/note"), { maxBytes: 100 }), error =>
      error instanceof FsError && error.code === failure.code && error.syscall === failure.syscall &&
      error.path === "/data/note" && error.cause === failure);
  } finally { await fs.destroy(); }
});

for (const reason of [null, false, 0, ""]) test(`native input retires a late acquired handle after cancellation ${String(reason)}`, async () => {
  const memory = await backend(), fs = memory, open = fs.open.bind(fs), release = fs.release.bind(fs);
  const controller = new AbortController(), cleanups: (() => void | Promise<void>)[] = [];
  let entered!: () => void, finish!: () => void, releases = 0;
  const acquired = new Promise<void>(resolve => { entered = resolve; }), gate = new Promise<void>(resolve => { finish = resolve; });
  fs.open = async (...args) => { const handle = await open(...args); entered(); await gate; return handle; };
  fs.read = async () => assert.fail("cancelled acquisition must not dispatch a read");
  fs.release = async (...args) => { releases++; await release(...args); throw new Error("secondary cleanup failure"); };
  const owner = { ...context(fs, controller.signal), registerCleanup(cleanup: () => void | Promise<void>) { cleanups.push(cleanup); } };
  const reading = assert.rejects(collectBytes(input(owner, "/note"), { maxBytes: 100 }), error => Object.is(error, reason));
  try {
    await acquired;
    controller.abort(reason);
  } finally { finish(); }
  await reading;
  await Promise.all(cleanups.map(cleanup => cleanup()));
  assert.equal(releases, 1);
});

for (const size of [65_537, 65_538]) test(`native redirected input has an independent byte bound: ${size}`, async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/large", new Uint8Array(size));
  const shell = new Shell({ fs: fs, limits: { maxInputBytes: 65_537, maxOutputBytes: 65_536 } }).use(standardCommands());
  try {
    const result = await shell.exec("wc -c < /large");
    if (size === 65_537) {
      assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stdout.trim(), "65537");
      await assert.rejects(shell.exec("cat < /large"), error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
    } else { assert.equal(result.exitCode, 1); assert.match(result.stderr, /EFBIG|file too large/i); }
  } finally { await shell.dispose(); }
});

test("native input rejects oversized returned chunks", async () => {
  const memory = await backend(), fs = memory;
  fs.read = async () => new Uint8Array(65537);
  await assert.rejects(collectBytes(input(context(fs), "/note"), { maxBytes: 100000 }), { code: "EIO" });
});

test("native redirected input preserves execution-specific limits", async () => {
  const fs = await backend(); const shell = new Shell({ fs: fs, limits: { maxInputBytes: 1 } }).use(standardCommands());
  try {
    const result = await shell.exec("wc -c < /note", { limits: { maxInputBytes: 7 } });
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stdout.trim(), "7");
    assert.equal((await shell.exec("wc -c < /note")).exitCode, 1);
  } finally { await shell.dispose(); }
});
