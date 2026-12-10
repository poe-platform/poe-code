import { mkdirFusePath, readFuseDirectory, readFuseFile, resolveFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { Shell } from "../../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { FsError, type ByteSource } from "../../../src/contracts/index.js";

import { csplitCommands } from "../../../src/commands/csplit/index.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/input", Buffer.from("aa\nbb\ncc\n"));
  await writeFuseFile(fs, "/work/xx00", Buffer.from("previous first"));
  await writeFuseFile(fs, "/work/xx01", Buffer.from("previous second"));
  await writeFuseFile(fs, "/work/xx99", Buffer.from("foreign"));
  return fs;
}

for (const phase of ["input next", "second output append"] as const) {
  for (const reason of [false, 0, "", null, "dispose"] as const) test(`actual Shell drains ${phase} before settling ${JSON.stringify(reason)}`, async () => {
    const fs = await fixture();
    const gate = deferred(), admitted = deferred(), finished = deferred();
    const controller = new AbortController();
    let operationSignal: AbortSignal | undefined;
    let completed = false, settled = false, disposed = false;
    let releases = 0;
    const core = fs;
    const target = await resolveFusePath(core, phase === "input next" ? "/work/input" : "/work/xx01");
    const release = core.release;
    core.release = async (...args) => { if (args[0] === target.ino) releases++; return release(...args); };
    if (phase === "input next") {
      const read = core.read;
      core.read = async (...args) => {
        operationSignal = args[4]?.signal;
        admitted.resolve();
        try { await gate.promise; operationSignal?.throwIfAborted(); return await read(...args); }
        finally { completed = true; finished.resolve(); }
      };
    } else {
      const write = core.write!;
      core.write = async (...args) => {
        if (args[0] !== target.ino) return write(...args);
        operationSignal = args[4]?.signal;
        admitted.resolve();
        try { await gate.promise; operationSignal?.throwIfAborted(); return await write(...args); }
        finally { completed = true; finished.resolve(); }
      };
    }
    const shell = new Shell({ fs: fs, cwd: "/work" }).use(csplitCommands());
    const execution = shell.exec("csplit input 2", { signal: controller.signal });
    void execution.then(() => { settled = true; }, () => { settled = true; });
    let disposal: Promise<void> | undefined;
    try {
      await Promise.race([admitted.promise, execution.then(() => assert.fail("operation was not admitted"))]);
      if (reason === "dispose") {
        disposal = shell.dispose();
        void disposal.then(() => { disposed = true; }, () => { disposed = true; });
      } else controller.abort(reason);
      for (let turn = 0; turn < 12; turn++) await setImmediate();
      assert.equal(operationSignal?.aborted, true);
      assert.deepEqual({ completed, settled, disposed }, { completed: false, settled: false, disposed: false });
      gate.resolve();
      await assert.rejects(execution, error => Object.is(error, reason === "dispose" ? operationSignal?.reason : reason));
      assert.equal(completed, true);
      assert.equal(releases, 1);
      if (disposal) await disposal;
      else assert.equal((await shell.exec(":")).exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/work/input"), Uint8Array.from(Buffer.from("aa\nbb\ncc\n")));
      assert.deepEqual(await readFuseFile(fs, "/work/xx99"), Uint8Array.from(Buffer.from("foreign")));
      const expected = phase === "input next" ? ["input", "xx01", "xx99"] : ["input", "xx99"];
      assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => Buffer.from(entry.name).toString()).sort(), expected);
    } finally {
      gate.resolve();
      await execution.catch(() => {});
      if (completed) await finished.promise;
      await target.forget();
      await shell.dispose();
    }
  });
}

for (const keep of [false, true]) test(`atomic second append refusal after first publication, keep=${keep}`, async () => {
  const fs = await fixture();
  const core = fs, write = core.write!;
  const second = await resolveFusePath(core, "/work/xx01");
  core.write = async (...args) => {
    if (args[0] !== second.ino) return write(...args);
    throw new FsError("ENOSPC");
  };
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(csplitCommands());
  try {
    const result = await shell.exec(`csplit ${keep ? "-k " : ""}input 2`);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "3\n");
    assert.deepEqual(await readFuseFile(fs, "/work/input"), Uint8Array.from(Buffer.from("aa\nbb\ncc\n")));
    assert.deepEqual(await readFuseFile(fs, "/work/xx99"), Uint8Array.from(Buffer.from("foreign")));
    if (keep) {
      assert.deepEqual(await readFuseFile(fs, "/work/xx00"), Uint8Array.from(Buffer.from("aa\n")));
      assert.deepEqual(await readFuseFile(fs, "/work/xx01"), new Uint8Array());
    } else assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => Buffer.from(entry.name).toString()).sort(), ["input", "xx99"]);
  } finally { await second.forget(); await shell.dispose(); }
});

test("cleanup failure for the first output does not abandon later owned cleanup", async () => {
  const fs = await fixture();
  const failures: unknown[] = [];
  const core = fs, create = core.create!, write = core.write!;
  const second = await resolveFusePath(core, "/work/xx01");
  const primary = new FsError("ENOSPC");
  const cleanup = new Error("first output cleanup failed");
  core.write = async (...args) => {
    if (args[0] !== second.ino) return write(...args);
    throw primary;
  };
  core.create = async (...args) => {
    const file = await create(...args);
    if (Buffer.from(args[1]).toString() !== "xx00") return file;
    return { ...file, cleanup: { ...file.cleanup!, async remove() { throw cleanup; } } };
  };
  const shell = new Shell({ fs: fs, cwd: "/work", onInternalError(error) { failures.push(error); } }).use(csplitCommands());
  try {
    await assert.rejects(shell.exec("csplit input 2"), error => error === cleanup);
    const aggregate = failures.find(error => error instanceof AggregateError);
    assert.ok(aggregate instanceof AggregateError);
    assert.ok(aggregate.errors.includes(primary));
    assert.ok(aggregate.errors.includes(cleanup));
    assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => Buffer.from(entry.name).toString()).sort(), ["input", "xx00", "xx99"]);
    assert.deepEqual(await readFuseFile(fs, "/work/xx00"), Uint8Array.from(Buffer.from("aa\n")));
  } finally { await second.forget(); await shell.dispose(); }
});

test("input symlink backing identity is excluded before truncating the output", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/xx00", Buffer.from("aa\nbb\n"));
  await symlinkFusePath(fs, "xx00", "/work/input");
  let writes = 0;
  const create = fs.create!;
  fs.create = async (...args) => { writes++; return create(...args); };
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(csplitCommands());
  try {
    assert.equal((await shell.exec("csplit input 2")).exitCode, 1);
    assert.equal(writes, 0);
    assert.deepEqual(await readFuseFile(fs, "/work/xx00"), Uint8Array.from(Buffer.from("aa\nbb\n")));
    assert.equal((await statFusePath(fs, "/work/input", {followFinal:false})).type, "symlink");
  } finally { await shell.dispose(); }
});

for (const source of ["xx00", "./xx00", "source-link"]) test(`source/output alias ${source} is protected even if display inode metadata is forged`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/xx00", Buffer.from("aa\nbb\n"));
  if (source === "source-link") await symlinkFusePath(fs, "xx00", "/work/source-link");
  const create = fs.create!, lookup = fs.lookup;
  let writes = 0;
  fs.lookup = async (...args) => {
    const entry = await lookup(...args);
    return { ...entry, attr: { ...entry.attr, ino: 1n } };
  };
  fs.create = async (...args) => { writes++; return create(...args); };
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(csplitCommands());
  try {
    assert.equal((await shell.exec(`csplit ${source} 2`)).exitCode, 1);
    assert.equal(writes, 0);
    assert.deepEqual(await readFuseFile(fs, "/work/xx00"), Uint8Array.from(Buffer.from("aa\nbb\n")));
  } finally { await shell.dispose(); }
});

test("actual Shell raw bytes and borrowed stdin chunks retain their original ownership", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const borrowed = Uint8Array.of(255, 10);
  const input: ByteSource = { async *[Symbol.asyncIterator]() {
    yield borrowed;
    borrowed[0] = 65;
    yield borrowed;
    borrowed.fill(0);
  } };
  const shell = new Shell({ fs: fs, cwd: "/work", env: { LC_ALL: "C" } }).use(csplitCommands());
  try {
    const result = await shell.exec("csplit - $'/\\xff/'", { stdin: input });
    assert.deepEqual({ stdout: result.stdout, stderr: result.stderr, status: result.exitCode }, { stdout: "0\n4\n", stderr: "", status: 0 });
    assert.deepEqual(await readFuseFile(fs, "/work/xx01"), Uint8Array.of(255, 10, 65, 10));
    assert.equal((await readFuseFile(fs, "/work/xx00")).length, 0);
  } finally { await shell.dispose(); }
});

for (const keep of [false, true]) test(`native preexisting output bytes and modes after a later range failure, keep=${keep}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/input", Buffer.from("aa\nbb\ncc\n"), { mode: 0o664 });
  await writeFuseFile(fs, "/work/xx00", Buffer.from("old-first"), { mode: 0o604 });
  await writeFuseFile(fs, "/work/xx01", Buffer.from("old-second"), { mode: 0o640 });
  await writeFuseFile(fs, "/work/xx02", Buffer.from("foreign-next"), { mode: 0o600 });
  const shell = new Shell({ fs: fs, cwd: "/work", env: { LC_ALL: "C" } }).use(csplitCommands());
  try {
    const result = await shell.exec(`csplit ${keep ? "-k " : ""}-- input 2 99`);
    assert.deepEqual({ stdout: result.stdout, stderr: result.stderr, status: result.exitCode }, {
      stdout: "3\n6\n", stderr: "csplit: '99': line number out of range\n", status: 1,
    });
    const files: Record<string, { bytes: string; mode: number }> = {};
    for (const entry of await readFuseDirectory(fs, "/work")) files[Buffer.from(entry.name).toString()] = {
      bytes: Buffer.from(await readFuseFile(fs, `/work/${Buffer.from(entry.name).toString()}`)).toString("base64"),
      mode: (await statFusePath(fs, `/work/${Buffer.from(entry.name).toString()}`)).mode! & 0o777,
    };
    assert.deepEqual(files, {
      input: { bytes: "YWEKYmIKY2MK", mode: 0o664 },
      ...(keep ? { xx00: { bytes: "YWEK", mode: 0o604 }, xx01: { bytes: "YmIKY2MK", mode: 0o640 } } : {}),
      xx02: { bytes: "Zm9yZWlnbi1uZXh0", mode: 0o600 },
    });
  } finally { await shell.dispose(); }
});
