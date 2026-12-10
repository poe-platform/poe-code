import { mkdirFusePath, openFuseFile, readFuseFile, readlinkFusePath, removeFusePath, renameFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, FsError, type FuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, commandRuntimeIdentity } from "../../../src/contracts/command.js";
import { shellValueFromBytes } from "../../../src/contracts/value.js";
import { createDdCommand, ddCommands } from "../../../src/commands/dd/index.js";
import { openDdFile, type DdFileHandle } from "safe-bash-command-dd/io";
import { Shell, ShellLimitError } from "../../../src/shell/index.js";
import { bytes, run } from "./helpers.js";

for (const operand of ["iflag=nofollow", "oflag=nofollow", "oflag=dsync", "oflag=sync", "oflag=dsync,sync"]) {
  test(`default Shell descriptor flags copy binary files: ${operand}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = bytes("abcdef\0\0gh\n");
    await writeFuseFile(fs, "/input", input);
    await writeFuseFile(fs, "/output", bytes("old output contents"));
    const shell = new Shell({ fs: fs }).use(ddCommands());
    try {
      const result = await shell.exec(`dd if=input of=output ${operand} status=none`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      assert.deepEqual(await readFuseFile(fs, "/output"), input);
    } finally { await shell.dispose(); }
  });
}

for (const direction of ["input", "output"] as const) {
  for (const target of ["/target", "/missing", "/link", "/directory", "/dev/null"]) {
    test(`nofollow refuses ${direction} symlink to ${target} before output effects`, async () => {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input", bytes("new"));
      await writeFuseFile(fs, "/output", bytes("old"));
      await writeFuseFile(fs, "/target", bytes("target"));
      await mkdirFusePath(fs, "/directory");
      await symlinkFusePath(fs, target, "/link");
      const shell = new Shell({ fs: fs }).use(ddCommands());
      try {
        const command = direction === "input"
          ? "dd if=/link of=/output iflag=nofollow status=none"
          : "dd if=/input of=/link oflag=nofollow status=none";
        const result = await shell.exec(command);
        assert.equal(result.exitCode, 1);
        assert.equal(result.stderr, "dd: failed to open '/link': Too many levels of symbolic links\n");
        assert.deepEqual(await readFuseFile(fs, "/output"), bytes("old"));
        assert.deepEqual(await readFuseFile(fs, "/target"), bytes("target"));
        assert.equal((await statFusePath(fs, "/link", {followFinal:false})).type, "symlink");
        await assert.rejects(statFusePath(fs, "/missing"), { code: "ENOENT" });
      } finally { await shell.dispose(); }
    });
  }
}

for (const flag of ["dsync", "sync", "dsync,sync"]) {
  test(`synchronized writes flush every partial write on the retained output: ${flag}`, async t => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", bytes("XYZ"));
    await writeFuseFile(fs, "/output", bytes("old"));
    const native = fs;
    const output = await native.lookup(native.root, bytes("output"));
    t.after(() => native.forget(output.ino, 1));
    const write = native.write!.bind(native), sync = native.fsync!.bind(native);
    const events: string[] = [];
    native.write = async (ino, fh, position, chunk, options) => {
      if (ino !== output.ino) return write(ino, fh, position, chunk, options);
      events.push("write");
      const count = await write(ino, fh, position, chunk.subarray(0, 1), options);
      if (events.length === 1) {
        await renameFusePath(fs, "/output", "/retained");
        await writeFuseFile(fs, "/output", bytes("replacement"));
      }
      return count;
    };
    native.fsync = async (ino, fh, dataOnly, options) => {
      assert.equal(ino, output.ino);
      events.push(dataOnly ? "data" : "all");
      await sync(ino, fh, dataOnly, options);
    };
    const shell = new Shell({ fs: fs }).use(ddCommands());
    try {
      const result = await shell.exec(`dd if=/input of=/output bs=3 oflag=${flag} status=none`);
      assert.equal(result.exitCode, 0, result.stderr);
      const sync = flag === "dsync" ? "data" : "all";
      assert.deepEqual(events, ["write", sync, "write", sync, "write", sync]);
      assert.deepEqual(await readFuseFile(fs, "/retained"), bytes("XYZ"));
      assert.deepEqual(await readFuseFile(fs, "/output"), bytes("replacement"));
    } finally { await shell.dispose(); }
  });
}

test("dd carries the current command runtime identity", () => {
  assert.equal(createDdCommand().runtimeIdentity, commandRuntimeIdentity);
});

for (const [operands, expected] of [
  [["bs=1", "count=2", "seek=2", "conv=notrunc,nocreat"], "abXYef"],
  [["bs=1", "count=2", "seek=2"], "abXY"],
  [["bs=1", "count=0", "seek=8"], "abcdef\0\0"],
  [["bs=1", "count=2", "conv=notrunc,fdatasync"], "XYcdef"],
  [["bs=1", "count=2", "conv=notrunc,fsync"], "XYcdef"],
  [["bs=1", "count=2", "oflag=append", "conv=notrunc"], "abcdefXY"],
  [["bs=1", "count=2", "oflag=append"], "XY"],
] as const) {
  test(`canonical named workflow: ${operands.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", bytes("abcdef"));
    const inode = (await statFusePath(fs, "/file")).ino;
    const result = await run(["of=/file", ...operands, "status=none"], bytes("XYZ"), { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes(expected));
    assert.equal((await statFusePath(fs, "/file")).ino, inode);
  });
}

for (const [name, operands, input, expected, records] of [
  ["notrunc", ["bs=1", "seek=2", "conv=notrunc"], "XY", "abcdefXY", 2],
  ["truncate", ["bs=1", "seek=2"], "XY", "abXY", 2],
  ["notrunc beyond EOF", ["bs=1", "seek=8", "conv=notrunc"], "XY", "abcdefXY", 2],
  ["truncate beyond EOF", ["bs=1", "seek=8"], "XY", "abcdef\0\0XY", 2],
  ["zero count notrunc", ["bs=1", "seek=8", "count=0", "conv=notrunc"], "", "abcdef", 0],
  ["zero count truncate", ["bs=1", "seek=8", "count=0"], "", "abcdef\0\0", 0],
  ["sparse leading", ["bs=2", "seek=1", "conv=notrunc,sparse"], "\0\0XY", "abcdefXY", 2],
  ["sparse trailing", ["bs=2", "seek=1", "conv=notrunc,sparse"], "XY\0\0", "abcdefXY\0\0", 2],
  ["sparse mixed", ["bs=2", "seek=1", "conv=notrunc,sparse"], "\0\0XY\0\0", "abcdefXY\0\0", 3],
  ["sparse only", ["bs=2", "seek=1", "conv=notrunc,sparse"], "\0\0\0\0", "abcdef", 2],
  ["sparse beyond EOF", ["bs=2", "seek=5", "conv=notrunc,sparse"], "\0\0", "abcdef\0\0\0\0\0\0", 1],
] as const) {
  test(`GNU 9.7 named append plus seek: ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", bytes(input));
    await writeFuseFile(fs, "/output", bytes("abcdef"));
    const native = fs;
    const append = native.append!.bind(native);
    let appends = 0;
    native.write = async () => { assert.fail("append must not become positioned overwrite"); };
    native.append = async (...args) => { appends++; return append(...args); };
    const shell = new Shell({ fs: fs }).use(ddCommands());
    try {
      const result = await shell.exec(["dd", "if=/input", "of=/output", "oflag=append", ...operands, "status=noxfer"].join(" "));
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(await readFuseFile(fs, "/output"), bytes(expected));
      assert.equal(result.stderr, `${records}+0 records in\n${records}+0 records out\n`);
      assert.ok(appends <= records);
    } finally { await shell.dispose(); }
  });
}

test("canonical nocreat refuses a missing output without creating it", async () => {
  const fs = createMemoryFuseFileSystem();
  const result = await run(["of=/absent", "conv=nocreat", "status=none"], bytes("abc"), { fs });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "dd: failed to open '/absent': No such file or directory\n");
  await assert.rejects(statFusePath(fs, "/absent"), { code: "ENOENT" });
});

for (const [initial, replacement, expected] of [
  ["a", "abcdef", "abcdef"],
  ["abcdef", "a", "a\0\0\0"],
] as const) {
  test(`sparse final extension uses retained current size: ${initial} becomes ${replacement}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/output", bytes(initial));
    const editor = await openFuseFile(fs, "/output", { access: "write", flag: "r" });
    const stdin = (async function* () {
      yield bytes("\0\0\0\0");
      await fs.setattr!(editor.ino, { size: BigInt(bytes(replacement).length) }, editor.fh);
      await fs.write!(editor.ino, editor.fh, 0n, bytes(replacement));
    })();
    try {
      const result = await run(["of=/output", "bs=4", "conv=notrunc,sparse", "status=none"], undefined, { fs, stdin });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(await readFuseFile(fs, "/output"), bytes(expected));
    } finally { await editor.release(); }
  });
}

test("canonical logical seek refuses a closed DD handle", async () => {
  let output: DdFileHandle | undefined;
  const result = await run(["of=/output", "count=0", "status=none"], undefined, {}, {
    async openFile(context, request) {
      const handle = await openDdFile(context, request);
      if (request.direction === "output") output = handle;
      return handle;
    },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(output?.seek);
  await assert.rejects(output.seek(1n, {}), { code: "EBADF" });
});

test("a positioned DD handle reports its own cursor rather than the retained descriptor's unchanged cursor", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", bytes("abcdef"));
  const positions: bigint[] = [];
  let input: DdFileHandle | undefined;
  const result = await run(["if=/input", "count=0", "status=none"], undefined, { fs }, {
    async openFile(context, request) {
      const handle = await openDdFile(context, request);
      if (request.direction === "input") {
        input = handle;
        positions.push(await handle.getPosition!({}));
        await handle.read!(2, {});
        positions.push(await handle.getPosition!({}));
        await handle.seek!(4n, {});
        positions.push(await handle.getPosition!({}));
      }
      return handle;
    },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(positions, [0n, 2n, 4n]);
  await assert.rejects(input!.getPosition!({}), { code: "EBADF" });
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

test("real Shell cancellation drains late canonical acquisition and preserves the root reason", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", bytes("abc"));
  const opened = deferred(), releaseOpen = deferred(), closing = deferred(), releaseClose = deferred();
  const native = fs;
  const create = native.create!.bind(native), release = native.release.bind(native);
  let output: unknown;
  let closed = 0, writes = 0;
  native.create = async (...args) => {
    const entry = await create(...args);
    output = entry.ino;
    opened.resolve();
    await releaseOpen.promise;
    return entry;
  };
  native.write = async () => { writes++; return 1; };
  native.release = async (ino, fh) => {
    if (ino !== output) return release(ino, fh);
    closed++; closing.resolve(); await releaseClose.promise; await release(ino, fh); throw new FsError("EIO");
  };
  const controller = new AbortController();
  const shell = new Shell({ fs: fs }).use(ddCommands());
  let settled = false;
  const operation = shell.exec("dd if=/input of=/output conv=notrunc status=none", { signal: controller.signal });
  const rejected = assert.rejects(operation, reason => reason === false);
  void operation.then(() => { settled = true; }, () => { settled = true; });
  try {
    await opened.promise;
    controller.abort(false);
    await Promise.resolve();
    assert.equal(settled, false);
    releaseOpen.resolve();
    await closing.promise;
    assert.equal(settled, false);
    releaseClose.resolve();
    await rejected;
    assert.equal(closed, 1);
    assert.equal(writes, 0);
  } finally { releaseOpen.resolve(); releaseClose.resolve(); await shell.dispose(); }
});

test("real Shell cancellation drains admitted partial writes without retry or premature close", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", bytes("abc"));
  const entered = deferred(), releaseWrite = deferred();
  const native = fs;
  const write = native.write!.bind(native), release = native.release.bind(native);
  let closed = 0, writes = 0;
  let borrowed: Uint8Array | undefined, output: unknown;
  native.write = async (ino, fh, position, chunk, options) => {
    writes++; borrowed = chunk; output = ino;
    await write(ino, fh, position, chunk.subarray(0, 1), options);
    entered.resolve();
    await releaseWrite.promise;
    return 1;
  };
  native.release = async (ino, fh) => { if (ino === output) closed++; await release(ino, fh); };
  const controller = new AbortController();
  const shell = new Shell({ fs: fs, limits: { maxOutputBytes: 3 } }).use(ddCommands());
  let settled = false;
  const operation = shell.exec("dd if=/input of=/output bs=3 status=none", { signal: controller.signal });
  const rejected = assert.rejects(operation, reason => reason === 0);
  void operation.then(() => { settled = true; }, () => { settled = true; });
  try {
    await entered.promise;
    controller.abort(0);
    await Promise.resolve();
    assert.equal(closed, 0);
    assert.equal(settled, false);
    assert.deepEqual(borrowed, bytes("abc"));
    releaseWrite.resolve();
    await rejected;
    assert.equal(writes, 1);
    assert.equal(closed, 1);
    assert.deepEqual(await readFuseFile(fs, "/output"), bytes("a"));
  } finally { releaseWrite.resolve(); await shell.dispose(); }
});

test("named input skip retains the opened inode when output acquisition renames and replaces it", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", bytes("abcdef"));
  const native = { ...fs };
  const open = native.open.bind(native), create = native.create!.bind(native);
  const acquisitions: string[] = [];
  native.open = async (...args) => { acquisitions.push("/input"); return open(...args); };
  native.create = async (...args) => {
    acquisitions.push("/output");
    await renameFusePath(fs, "/input", "/old");
    await writeFuseFile(fs, "/input", bytes("xxxxxx"));
    await removeFusePath(fs, "/old");
    return create(...args);
  };
  const result = await run(["if=/input", "of=/output", "bs=2", "skip=1", "status=none"], undefined, { fs: native });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(acquisitions, ["/input", "/output"]);
  assert.deepEqual(await readFuseFile(fs, "/output"), bytes("cdef"));
});

test("real Shell keeps output writes and sync on the retained inode after pathname replacement", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", bytes("XYZ"));
  await writeFuseFile(fs, "/output", bytes("abcdef"));
  const native = { ...fs };
  const output = await native.lookup(native.root, bytes("output"));
    t.after(() => native.forget(output.ino, 1));
  const open = native.open.bind(native), write = native.write!.bind(native), sync = native.fsync!.bind(native);
  const acquisitions: string[] = [];
  const positions: bigint[] = [];
  const synchronized: boolean[] = [];
  native.open = async (ino, options) => { acquisitions.push(ino === output.ino ? "/output" : "/input"); return open(ino, options); };
  native.write = async (ino, fh, position, chunk, options) => {
    positions.push(position);
    const count = await write(ino, fh, position, chunk, options);
    if (positions.length === 1) {
      await renameFusePath(fs, "/output", "/retained");
      await writeFuseFile(fs, "/output", bytes("replacement"));
    }
    return count;
  };
  native.fsync = async (ino, fh, dataOnly, options) => {
    assert.equal(ino, output.ino);
    synchronized.push(dataOnly);
    await sync(ino, fh, dataOnly, options);
  };
  const shell = new Shell({ fs: native }).use(ddCommands());
  try {
    const result = await shell.exec("dd if=/input of=/output bs=1 seek=2 conv=nocreat,notrunc,fdatasync,fsync status=noxfer");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "3+0 records in\n3+0 records out\n");
    assert.deepEqual(acquisitions, ["/input", "/output"]);
    assert.deepEqual(positions, [2n, 3n, 4n]);
    assert.deepEqual(synchronized, [true, false]);
    assert.deepEqual(await readFuseFile(fs, "/retained"), bytes("abXYZf"));
    assert.deepEqual(await readFuseFile(fs, "/output"), bytes("replacement"));
  } finally { await shell.dispose(); }
});

test("canonical successful partial prefixes are reported when a later write fails", async () => {
  const fs = createMemoryFuseFileSystem();
  const native = fs, write = native.write!.bind(native);
  let writes = 0;
  native.write = async (ino, fh, position, chunk, options) => {
    if (++writes === 2) throw new FsError("ENOSPC");
    return write(ino, fh, position, chunk.subarray(0, 1), options);
  };
  const result = await run(["of=/output", "bs=3"], bytes("abc"), { fs }, { now: () => 0 });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "dd: error writing '/output': No space left on device\n1+0 records in\n0+0 records out\n1 byte copied, 0 s, Infinity B/s\n");
  assert.equal(writes, 2);
  assert.deepEqual(await readFuseFile(fs, "/output"), bytes("a"));
});

test("real Shell sparse blocks cannot bypass the shared output budget", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new Uint8Array(3));
  await writeFuseFile(fs, "/output", bytes("old"));
  const shell = new Shell({ fs: fs, limits: { maxOutputBytes: 2 } }).use(ddCommands());
  try {
    await assert.rejects(shell.exec("dd if=/input of=/output bs=3 conv=sparse,notrunc status=none"), error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
    assert.deepEqual(await readFuseFile(fs, "/output"), bytes("old"));
  } finally { await shell.dispose(); }
});

test("sparse notrunc retains existing nonzero contents and counts the accepted zero blocks", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new Uint8Array(3));
  await writeFuseFile(fs, "/output", bytes("old"));
  const shell = new Shell({ fs: fs, limits: { maxOutputBytes: 3 } }).use(ddCommands());
  try {
    const result = await shell.exec("dd if=/input of=/output bs=3 conv=sparse,notrunc status=none");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/output"), bytes("old"));
  } finally { await shell.dispose(); }
});

test("zero-progress canonical writes fail once without inflating records or byte statistics", async () => {
  const fs = createMemoryFuseFileSystem();
  let writes = 0;
  fs.write = async () => { writes++; return 0; };
  const result = await run(["of=/output", "bs=2", "status=noxfer"], bytes("ab"), { fs });
  assert.equal(result.exitCode, 1);
  assert.equal(writes, 1);
  assert.equal(result.stderr, "dd: error writing '/output': No space left on device\n1+0 records in\n0+0 records out\n");
});

test("raw invalid UTF-8 paths are refused rather than selecting a lossy replacement filename", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/�", bytes("untouched"));
  const argumentsValue = createCommandArguments([shellValueFromBytes(Uint8Array.of(111, 102, 61, 47, 255)), "status=none"]);
  const result = await run(argumentsValue.args, bytes("bad"), { fs, argumentValues: argumentsValue });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(await readFuseFile(fs, "/�"), bytes("untouched"));
});

function partialFilesystem(count: (size: number) => number) {
  const fs = createMemoryFuseFileSystem();
  const native = { ...fs }, write = native.write!.bind(native), release = native.release.bind(native);
  const requests: number[] = [];
  let closed = 0;
  native.write = async (ino, fh, position, chunk, options) => {
    requests.push(chunk.length);
    const accepted = count(chunk.length);
    if (Number.isSafeInteger(accepted) && accepted > 0 && accepted <= chunk.length) await write(ino, fh, position, chunk.subarray(0, accepted), options);
    return accepted;
  };
  native.release = async (...args) => { closed++; await release(...args); };
  return { fs: native, backing: fs, requests, closed: () => closed };
}

test("real Shell shares stdout and named descriptor output admission", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", bytes("abc"));
  const shell = new Shell({ fs: fs, limits: { maxOutputBytes: 4 } }).use(ddCommands());
  try {
    const result = await shell.exec("dd if=/input bs=1 count=1 status=none; dd if=/input of=/output bs=3 conv=notrunc status=none");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "a");
    assert.deepEqual(await readFuseFile(fs, "/output"), bytes("abc"));
    await assert.rejects(shell.exec("dd if=/input bs=1 count=2 status=none; dd if=/input of=/output bs=3 conv=notrunc status=none"), error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
  } finally { await shell.dispose(); }
});

test("real Shell partial retries charge accepted bytes without charging the request twice", async () => {
  const fixture = partialFilesystem(() => 1);
  await writeFuseFile(fixture.backing, "/input", bytes("abc"));
  const shell = new Shell({ fs: fixture.fs, limits: { maxOutputBytes: 3 } }).use(ddCommands());
  try {
    const result = await shell.exec("dd if=/input of=/output bs=3 status=none");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(fixture.requests, [3, 2, 1]);
    assert.deepEqual(await readFuseFile(fixture.backing, "/output"), bytes("abc"));
  } finally { await shell.dispose(); }
  assert.equal(fixture.closed(), 2);
});

for (const invalid of [NaN, -1, 4]) {
  test(`real Shell retains full admission for invalid count ${invalid}`, async () => {
    const fixture = partialFilesystem(() => invalid);
    await writeFuseFile(fixture.backing, "/input", bytes("abc"));
    const shell = new Shell({ fs: fixture.fs, limits: { maxOutputBytes: 3 } }).use(ddCommands());
    try {
      await assert.rejects(shell.exec("dd if=/input of=/output bs=3 status=none"), error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
      assert.deepEqual(fixture.requests, [3]);
      assert.deepEqual(await readFuseFile(fixture.backing, "/output"), new Uint8Array());
    } finally { await shell.dispose(); }
  });
}

test("canonical provider refusal has no read-modify-replace fallback", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", bytes("original"));
  const fs: FuseFileSystem = new Proxy(backing, { get(target, key) {
    if (key === "open") return async () => { throw new FsError("EIO"); };
    const value: unknown = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  for (const operands of [["conv=notrunc"], ["conv=nocreat"], ["seek=1"], ["conv=fsync"], ["conv=fdatasync"], ["oflag=append"]]) {
    const result = await run(["of=/file", ...operands, "status=none"], bytes("x"), { fs });
    assert.equal(result.exitCode, 1, operands.join(" "));
    assert.deepEqual(await readFuseFile(backing, "/file"), bytes("original"));
  }
});


for (const flag of ["dsync", "sync"]) {
  test(`synchronized output stops after a failed flush and closes once: ${flag}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const native = fs, write = native.write!.bind(native), release = native.release.bind(native);
    let writes = 0, closes = 0;
    native.write = async (...args) => { writes++; return write(...args); };
    native.fsync = async () => { throw new FsError("EIO"); };
    native.release = async (...args) => { closes++; await release(...args); };
    const result = await run(["of=/output", `oflag=${flag}`, "bs=1", "status=none"], bytes("XYZ"), { fs });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, "dd: error writing '/output': Input/output error\n");
    assert.equal(writes, 1);
    assert.equal(closes, 1);
    assert.deepEqual(await readFuseFile(fs, "/output"), bytes("X"));
  });
}

for (const operand of ["iflag=nofollow", "oflag=nofollow", "oflag=dsync", "oflag=sync"]) {
  test(`native providers refuse unsupported acquisition without output effects: ${operand}`, async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/input", bytes("new"));
    await writeFuseFile(memory, "/output", bytes("old"));
    const fs = new Proxy(memory, { get(target, property) {
      if (property === "open") return async () => { throw new FsError("ENOTSUP"); };
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const result = await run(["if=/input", "of=/output", operand, "status=none"], undefined, { fs });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /Operation not supported/);
    assert.deepEqual(await readFuseFile(memory, "/output"), bytes("old"));
  });
}

test("nofollow still rejects a symlink installed immediately before descriptor acquisition", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", bytes("original"));
  await writeFuseFile(fs, "/target", bytes("target"));
  await writeFuseFile(fs, "/output", bytes("old"));
  const native = fs, lookup = native.lookup.bind(native);
  let replaced = false;
  native.lookup = async (parent, name, options) => {
    if (!replaced && new TextDecoder().decode(name) === "input") {
      replaced = true;
      await removeFusePath(fs, "/input");
      await symlinkFusePath(fs, "/target", "/input");
    }
    return lookup(parent, name, options);
  };
  const result = await run(["if=/input", "of=/output", "iflag=nofollow", "status=none"], undefined, { fs });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "dd: failed to open '/input': Too many levels of symbolic links\n");
  assert.deepEqual(await readFuseFile(fs, "/output"), bytes("old"));
});


test("nofollow plus exclusive creation preserves EEXIST for self-loop symlinks through Shell umask", async () => {
  const fs = createMemoryFuseFileSystem();
  await symlinkFusePath(fs, "/link", "/link");
  const shell = new Shell({ fs: fs }).use(ddCommands());
  try {
    const result = await shell.exec("dd of=/link oflag=nofollow conv=excl count=0 status=none");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, "dd: failed to open '/link': File exists\n");
    assert.equal(await readlinkFusePath(fs, "/link"), "/link");
  } finally { await shell.dispose(); }
});
