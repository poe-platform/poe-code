import { readFuseDirectory, readFuseFile, setattrFusePath, renameFusePath, statFusePath, writeFuseFile, type FuseEntry, type FuseRevision } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { FsError, createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { collectBytes, toByteSource, type CommandContext, type FuseFileSystem, type InvocationCleanup } from "safe-bash-contracts";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { openZipSource, publishZip, spoolZipSource, ZipScope } from "./zip/safety.js";
import { ZipLog } from "./zip/log.js";
import { resolveZipVolumes } from "./zip/volumes.js";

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

function reissuedRevisions(backing: FuseFileSystem): FuseFileSystem {
  const receipts = new WeakMap<FuseRevision, FuseRevision>();
  const attributes = new Map<FuseEntry["ino"], FuseEntry["attr"]>();
  const expose = (ino: FuseEntry["ino"], attr: FuseEntry["attr"]): FuseEntry["attr"] => {
    const stable = attributes.get(ino) ?? attr;
    attributes.set(ino, stable);
    const revision = Object.freeze({}) as FuseRevision;
    assert.ok(attr.revision);
    receipts.set(revision, attr.revision);
    // A changed receipt must be rejected even when every visible stat field stays equal.
    return { ...stable, revision };
  };
  return { ...backing,
    async lookup(...args) {
      const entry = await backing.lookup(...args);
      return { ...entry, attr: expose(entry.ino, entry.attr) };
    },
    async getattr(ino, fh, options) {
      const attr = await backing.getattr(ino, fh, options?.expected
        ? { ...options, expected: receipts.get(options.expected) ?? options.expected } : options);
      return expose(ino, attr);
    },
    async setattr(ino, changes, fh, options) {
      const attr = await backing.setattr!(ino, changes, fh, options?.expected
        ? { ...options, expected: receipts.get(options.expected) ?? options.expected } : options);
      return expose(ino, attr);
    },
  };
}

for (const mode of ["range", "spool"] as const) test(`ZIP ${mode} checks each read once against the original revision`, async () => {
  const backing = createMemoryFuseFileSystem(), fs = reissuedRevisions(backing);
  const bytes = Uint8Array.of(1, 2, 3);
  await writeFuseFile(backing, "/a", bytes);
  const scope = new ZipScope(context(fs), settings({}));
  try {
    const input = mode === "range" ? await openZipSource(scope, "/a")
      : await spoolZipSource(scope, "/", toByteSource(bytes), 3);
    try {
      const events: string[] = [];
      const read = fs.read, getattr = fs.getattr;
      fs.read = async (...args) => { events.push("read"); return read(...args); };
      fs.getattr = async (...args) => {
        events.push("validate");
        assert.equal(args[2]?.expected, input.stat.attr.revision);
        return getattr(...args);
      };
      assert.deepEqual(await input.source.read(0, 3), bytes);
      assert.deepEqual(events, ["read", "validate"]);
      // Change bytes before the next read, with all exposed stat fields frozen.
      const writer = await backing.open(input.stat.ino, { access: "write" });
      try { await backing.write!(input.stat.ino, writer, 0n, Uint8Array.of(9)); }
      finally { await backing.release(input.stat.ino, writer); }
      await assert.rejects(input.source.read(0, 3), /changed/);
    } finally { await input.close(); }
  } finally { await scope.close(); await backing.destroy(); }
});

for (const mode of ["range", "stream", "spool"] as const) test(`ZIP ${mode} validates reissued receipts on retained handles`, async () => {
  const backing = createMemoryFuseFileSystem(), fs = reissuedRevisions(backing);
  const bytes = Uint8Array.of(1, 2, 3);
  await writeFuseFile(backing, "/a", bytes);
  let mutate = false;
  const read = fs.read;
  fs.read = async (ino, fh, ...args) => {
    const bytes = await read(ino, fh, ...args);
    if (mutate) {
      mutate = false;
      const writer = await backing.open(ino, { access: "write" });
      try { await backing.write!(ino, writer, 0n, Uint8Array.of(9)); }
      finally { await backing.release(ino, writer); }
    }
    return bytes;
  };
  const scope = new ZipScope(context(fs), settings({}));
  try {
    const input = mode === "range" ? await openZipSource(scope, "/a")
      : mode === "spool" ? await spoolZipSource(scope, "/", toByteSource(bytes), 3) : undefined;
    const original = input ? undefined : (await scope.stat("/a"))!;
    const consume = () => input ? input.source.read(0, 3) : collectBytes(scope.input("/a", false, original), {});
    fs.lookup = async () => { throw new Error("retained reads must not resolve a pathname"); };
    assert.deepEqual(await consume(), bytes);
    mutate = true;
    await assert.rejects(consume(), /changed/);
    await input?.close();
  } finally { await scope.close(); await backing.destroy(); }
});

for (const append of [false, true]) for (const mutation of [false, true]) test(`ZIP log ${append ? "append" : "truncate"} checks its original receipt, mutation=${mutation}`, async () => {
  const backing = createMemoryFuseFileSystem(), fs = reissuedRevisions(backing);
  await writeFuseFile(backing, "/log", Buffer.from("old"));
  const ctx = context(fs), scope = new ZipScope(ctx, settings({}));
  const log = new ZipLog(scope, true);
  try {
    await log.open("/log", append, []);
    await log.sink(ctx.stdout).write(Buffer.from("new"));
    if (mutation) {
      await writeFuseFile(backing, "/log", Buffer.from("competitor"));
      await assert.rejects(log.start(), /log path is unavailable or unsafe/);
      assert.equal(Buffer.from(await readFuseFile(backing, "/log")).toString(), "competitor");
    } else {
      await log.start();
      assert.equal(Buffer.from(await readFuseFile(backing, "/log")).toString(), append ? "oldnew" : "new");
    }
  } finally { await scope.close(); await backing.destroy(); }
});

for (const mutation of [false, true]) test(`ZIP volume receipts survive reissue and reject hidden metadata races, mutation=${mutation}`, async () => {
  const backing = createMemoryFuseFileSystem(), fs = reissuedRevisions(backing);
  const final = new Uint8Array(22), header = new DataView(final.buffer);
  header.setUint32(0, 0x06054b50, true); header.setUint16(4, 1, true);
  await writeFuseFile(backing, "/last.zip", final);
  await writeFuseFile(backing, "/first", Uint8Array.of(1, 2, 3));
  const read = fs.read;
  let changed = false;
  fs.read = async (ino, fh, ...args) => {
    const bytes = await read(ino, fh, ...args);
    if (mutation && !changed) {
      changed = true;
      await writeFuseFile(backing, "/first", Uint8Array.of(9, 2, 3));
    }
    return bytes;
  };
  const scope = new ZipScope(context(fs), settings({}));
  try {
    const resolved = resolveZipVolumes(scope, "/last.zip", final, { volume: async () => "/first" });
    if (mutation) await assert.rejects(resolved, /input volume changed/);
    else assert.deepEqual([...(await resolved).bytes], [1, 2, 3, ...final]);
  } finally { await scope.close(); await backing.destroy(); }
});

for (const mode of ["range", "stream", "spool"] as const) test(`ZIP ${mode} preserves cancellation reasons from guarded getters`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const bytes = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/a", bytes);
  const scope = new ZipScope({ ...context(fs), signal: controller.signal }, settings({}));
  try {
    const input = mode === "range" ? await openZipSource(scope, "/a")
      : mode === "spool" ? await spoolZipSource(scope, "/", toByteSource(bytes), 3) : undefined;
    const original = input ? undefined : (await scope.stat("/a"))!;
    const reason = new FsError("EAGAIN");
    fs.getattr = () => { controller.abort(reason); throw reason; };
    await assert.rejects(
      () => input ? input.source.read(0, 3) : collectBytes(scope.input("/a", false, original), {}),
      error => error === reason,
    );
    await input?.close();
  } finally { await scope.close(); await fs.destroy(); }
});
