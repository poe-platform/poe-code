import { readFuseDirectory, readFuseFile, setattrFusePath, renameFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { FsError, createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { collectBytes, toByteSource, type CommandContext, type FuseFileSystem, type InvocationCleanup } from "safe-bash-contracts";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { openZipSource, publishZip, ZipScope } from "./zip/safety.js";

function context(fs: FuseFileSystem): CommandContext {
  return { command: "zip", args: [], cwd: "/", env: {}, fs, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} }, signal: new AbortController().signal };
}

for (const mutation of ["growth", "shrink", "mtime", "rename"] as const) {
  for (const range of [false, true]) test(`ZIP retained ${range ? "range" : "stream"} rejects source ${mutation}`, async () => {
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/a", Uint8Array.of(1, 2, 3));
    const fs = backing;
    let changed = false;
    const view: FuseFileSystem = { ...fs, async read(...args) {
      const bytes = await fs.read(...args);
      if (!changed) {
        changed = true;
        if (mutation === "growth") await writeFuseFile(backing, "/a", new Uint8Array(4));
        else if (mutation === "shrink") await writeFuseFile(backing, "/a", new Uint8Array(2));
        else if (mutation === "mtime") await setattrFusePath(backing, "/a", { atimeNs: 0n, mtimeNs: 1000000000n });
        else { await renameFusePath(backing, "/a", "/moved"); await writeFuseFile(backing, "/a", Uint8Array.of(9)); }
      }
      return bytes;
    } };
    const scope = new ZipScope(context(view), settings({}));
    try {
      if (range) {
        const input = await openZipSource(scope, "/a");
        try { await assert.rejects(input.source.read(0, 3), /archive changed/); }
        finally { await input.close(); }
      } else await assert.rejects(collectBytes(scope.input("/a", false, (await scope.stat("/a"))!), {}), /source changed/);
    } finally { await scope.close(); }
  });
}

for (const failure of ["source", "race", "limit"] as const) test(`ZIP atomic publication preserves destination on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const scope = new ZipScope(context(fs), settings({ limits: { maxArchiveBytes: 3 } }));
  const source = (async function* () {
    yield new Uint8Array(failure === "limit" ? 4 : 2);
    if (failure === "source") throw new Error("source changed");
    if (failure === "race") await writeFuseFile(fs, "/out.zip", Uint8Array.of(42));
  })();
  try {
    await assert.rejects(publishZip(scope, { output: "/out.zip", parent: "/", parentName: "/", parentStat: (await scope.stat("/"))!, existing: undefined, source }));
    if (failure === "race") assert.deepEqual(await readFuseFile(fs, "/out.zip"), Uint8Array.of(42));
    else await assert.rejects(statFusePath(fs, "/out.zip"), { code: "ENOENT" });
  } finally { await scope.close(); }
});

test("ZIP retained archive bounds range reads independently of whole-file memory limits", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/a", new Uint8Array(1024).fill(1));
  const scope = new ZipScope(context(backing), settings({ limits: { maxBufferedFileBytes: 1, maxInputMemoryBytes: 512, chunkSize: 512 } }));
  try {
    const input = await openZipSource(scope, "/a");
    assert.deepEqual(await input.source.read(0, 1024), new Uint8Array(512).fill(1));
    for (const [offset, length] of [[-1, 1], [0, -1], [1025, 0], [0, 1025], [0.5, 1], [0, Infinity]]) {
      await assert.rejects(input.source.read(offset!, length!), /invalid archive range/);
    }
    await input.close();
    await assert.rejects(input.source.read(0, 1), /closed/);
  } finally { await scope.close(); }
});

for (const capability of ["nonseekable", "absent", "unsupported"] as const) test(`ZIP spools ${capability} retained input to EOF without trusting its size`, async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/a", Uint8Array.of(1, 2, 3));
  const fs = backing;
  const original = await fs.lookup(fs.root, new TextEncoder().encode("a"));
  let position = 0n, opened = 0, released = 0;
  const view: FuseFileSystem = { ...fs,
    fileInfo: async () => {
      if (capability === "unsupported") throw new FsError("ENOTSUP");
      return { seekable: false };
    },
    async getattr(ino, fh, options) {
      const attr = await fs.getattr(ino, fh, options);
      return ino === original.ino ? { ...attr, size: 0n } : attr;
    },
    async open(ino, options) { if (ino === original.ino) opened++; return fs.open(ino, options); },
    async read(ino, fh, offset, maximum, options) {
      if (ino === original.ino) {
        assert.equal(offset, position);
        const bytes = await fs.read(ino, fh, offset, maximum, options);
        position += BigInt(bytes.length);
        return bytes;
      }
      return fs.read(ino, fh, offset, maximum, options);
    },
    async release(ino, fh) { if (ino === original.ino) released++; await fs.release(ino, fh); },
  };
  if (capability === "absent") delete view.fileInfo;
  const scope = new ZipScope(context(view), settings({ limits: { maxInputMemoryBytes: 512 } }));
  try {
    const input = await openZipSource(scope, "/a");
    try {
      assert.equal(input.source.size, 3);
      assert.deepEqual(await input.source.read(1, 2), Uint8Array.of(2, 3));
      assert.deepEqual(await input.source.read(0, 1), Uint8Array.of(1));
      assert.equal(input.stat.ino, original.ino);
    } finally { await input.close(); }
    assert.equal(opened, 1);
    assert.equal(released, 1);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => ({name: new TextDecoder().decode(entry.name), type: entry.type})), [{ name: "a", type: "file" }]);
  } finally { await scope.close(); await fs.forget(original.ino, 1); await fs.destroy(); }
});

test("ZIP seekable range admission counts the returned backing allocation", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/a", Uint8Array.of(1));
  const fs = backing;
  const view: FuseFileSystem = { ...fs, async read() { return new Uint8Array(513).subarray(0, 1); } };
  const scope = new ZipScope(context(view), settings({ limits: { maxInputMemoryBytes: 512 } }));
  try {
    const input = await openZipSource(scope, "/a");
    try { await assert.rejects(input.source.read(0, 1), /memory budget/); }
    finally { await input.close(); }
  } finally { await scope.close(); await fs.destroy(); }
});

for (const end of ["abort", "cleanup"] as const) test(`ZIP streaming input drains its admitted native read before ${end} releases handles`, async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/a", Uint8Array.of(1));
  const fs = backing;
  const controller = new AbortController();
  const cleanups: InvocationCleanup[] = [];
  let enter!: () => void, resume!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const held = new Promise<void>(resolve => { resume = resolve; });
  let reading = false, released = 0, settled = false;
  const view: FuseFileSystem = { ...fs,
    async fileInfo() { return { seekable: false }; },
    async read(...args) {
      reading = true;
      enter();
      await held;
      try { return await fs.read(...args); } finally { reading = false; }
    },
    async release(...args) {
      assert.equal(reading, false);
      released++;
      await fs.release(...args);
    },
  };
  const scope = new ZipScope({ ...context(view), signal: controller.signal,
    registerCleanup(cleanup) { cleanups.push(cleanup); },
  }, settings({}));
  const pending = openZipSource(scope, "/a").then(value => { settled = true; return value; }, error => { settled = true; return error; });
  await entered;
  let closing: Promise<unknown> | undefined;
  try {
    if (end === "abort") controller.abort(false);
    else closing = Promise.all(cleanups.map(cleanup => cleanup()));
    await setImmediate();
    assert.equal(settled, false);
    assert.equal(released, 0);
  } finally { resume(); }
  const result = await pending;
  if (end === "abort") assert.equal(result, false);
  else assert.ok(result instanceof Error);
  await closing;
  await Promise.all(cleanups.map(cleanup => cleanup()));
  assert.equal(released, 2);
  await fs.destroy();
});
