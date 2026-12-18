import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { run } from "./test-helpers.js";

for (const options of [
  { limits: { maxFileBytes: 0 } },
  { maxFileBytes: 0, limits: { maxFileBytes: 1 } },
  { maxFileBytes: 1, limits: { maxFileBytes: 0 } },
]) test(`compare rejects known oversized files before reading: ${JSON.stringify(options)}`, async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/source", Uint8Array.of(42), { mode: 0o755 });
  await writeFuseFile(fs, "/target", Uint8Array.of(42), { mode: 0o755 });
  const before = await statFusePath(fs, "/target");
  const forbidden = t.mock.fn(() => { throw new Error("must reject before opening, reading or mutating"); });
  const host = { ...fs, open: forbidden, openSnapshot: forbidden, openReadRange: forbidden,
    readChild: forbidden, read: forbidden, create: forbidden, write: forbidden, unlink: forbidden, rename: forbidden, setattr: forbidden };
  const result = await run(["-Cb", "source", "target"], host, options);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /File too large/);
  assert.equal(forbidden.mock.callCount(), 0);
  assert.deepEqual(await statFusePath(fs, "/target"), before);
  assert.deepEqual(await readFuseFile(fs, "/target"), Uint8Array.of(42));
});

for (const growing of ["source", "target"] as const) {
  for (const seekable of [false, true]) test(`compare bounds ${growing} growth before cloning (seekable: ${seekable})`, async t => {
    const fs = createMemoryFuseFileSystem();
    const contents = Uint8Array.of(1, 2, 3);
    await writeFuseFile(fs, "/source", contents, { mode: 0o755 });
    await writeFuseFile(fs, "/target", contents, { mode: 0o755 });
    const source = await statFusePath(fs, "/source"), target = await statFusePath(fs, "/target");
    const growingIno = growing === "source" ? source.ino : target.ino;
    const overflow = Uint8Array.of(3);
    let overflowClones = 0;
    t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
      construct(constructor, args) {
        if (args[0] === overflow) overflowClones++;
        return Reflect.construct(constructor, args);
      },
    }));
    const open = t.mock.method(fs, "open"), release = t.mock.method(fs, "release");
    const mutate = t.mock.fn(() => { throw new Error("comparison must not mutate the destination"); });
    const reads: { offset: bigint; size: number }[] = [];
    const host = { ...fs,
      async lookup(...args: Parameters<typeof fs.lookup>) {
        const entry = await fs.lookup(...args);
        return { ...entry, attr: { ...entry.attr, size: 0n } };
      },
      async getattr(...args: Parameters<typeof fs.getattr>) {
        return { ...await fs.getattr(...args), size: 0n, preferredIoBlockSize: 8388608n };
      },
      async fileInfo() { return { seekable }; },
      async read(...[ino, handle, offset, size]: Parameters<typeof fs.read>) {
        reads.push({ offset, size });
        if (offset === 0n) return contents.subarray(0, 2);
        return (await fs.getattr(ino, handle)).ino === growingIno ? overflow : new Uint8Array();
      },
      create: mutate, write: mutate, unlink: mutate, rename: mutate, setattr: mutate,
    };
    delete host.readChild;
    delete host.openReadRange;
    delete host.openSnapshot;
    const result = await run(["-Cb", "source", "target"], host, { limits: { maxFileBytes: 2 } });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /File too large/);
    assert.equal(overflowClones, 0);
    assert.deepEqual(reads.map(({ offset, size }) => [offset, size]),
      growing === "source" ? [[0n, 3], [0n, 3], [2n, 1]] : [[0n, 3], [0n, 3], [2n, 1], [2n, 1]]);
    assert.equal(open.mock.callCount(), 2);
    assert.equal(release.mock.callCount(), 2);
    for (const call of open.mock.calls) {
      const handle = await call.result;
      assert.equal(release.mock.calls.filter(released => released.arguments[1] === handle).length, 1);
    }
    assert.equal(mutate.mock.callCount(), 0);
    assert.deepEqual(await statFusePath(fs, "/target"), target);
    assert.deepEqual(await readFuseFile(fs, "/target"), contents);
  });
}

for (const limit of [0, 3, Infinity]) test(`compare accepts uneven chunks within limit ${limit}`, async t => {
  const fs = createMemoryFuseFileSystem();
  const contents = limit === 0 ? new Uint8Array() : Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/source", contents, { mode: 0o755 });
  await writeFuseFile(fs, "/target", contents, { mode: 0o755 });
  const source = await statFusePath(fs, "/source"), target = await statFusePath(fs, "/target");
  const open = t.mock.method(fs, "open"), release = t.mock.method(fs, "release");
  const host = { ...fs, async read(...args: Parameters<typeof fs.read>) {
    return (await fs.read(...args)).subarray(0, (await fs.getattr(args[0], args[1])).ino === source.ino ? 1 : 2);
  } };
  delete host.readChild;
  delete host.openReadRange;
  delete host.openSnapshot;
  assert.deepEqual(await run(["-Cb", "source", "target"], host,
    limit === Infinity ? {} : { limits: { maxFileBytes: limit } }), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(open.mock.callCount(), 2);
  assert.equal(release.mock.callCount(), 2);
  assert.equal((await statFusePath(fs, "/target")).ino, target.ino);
});
