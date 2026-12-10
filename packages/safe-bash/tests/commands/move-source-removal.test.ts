import { linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, removeFusePath, renameFusePath, setattrFusePath, statFusePath, symlinkFusePath, resolveFusePath, type FuseRemoveOptions, type FuseRevision, type FuseStat, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../src/fs/mount/index.js";
import { FsError } from "../../src/contracts/index.js";

import { filesystemCommands } from "../../src/commands/filesystem.js";
import { createDeviceFuseFileSystem, scopeFuseFileSystem } from "@poe-code/safe-fs/core";
import { MoveBudget, moveAcrossDevices } from "../../src/commands/move.js";
import { run } from "./helpers.js";

test("native conditional path removal remains Promise<void> through public filesystem types", async () => {
  const memory = createMemoryFuseFileSystem();
  for (const fs of [memory, createMountFuseFileSystem([{path:'/',core:memory,readOnly:false}]), createDeviceFuseFileSystem(memory), scopeFuseFileSystem(memory, () => {}, new AbortController().signal)] as const) {
    await writeFuseFile(fs, "/entry", Uint8Array.of(1));
    const entry = await resolveFusePath(fs, "/entry", { followFinal: false });
    try {
      const options: FuseRemoveOptions = { expected: entry.attr.revision! };
      const done: Promise<void> = removeFusePath(fs, "/entry", options);
      assert.equal(await done, undefined);
    } finally { await entry.forget(); }
  }
});

test("source removal receipts remain valid when the wall clock moves backwards", async context => {
  context.mock.method(Date, "now", () => 1000);
  const source = createMemoryFuseFileSystem(), destination = createMemoryFuseFileSystem();
  await mkdirFusePath(source, "/tree");
  await writeFuseFile(source, "/tree/a", Buffer.from("payload"));
  await linkFusePath(source, "/tree/a", "/tree/b");
  const core = source, unlink = core.unlink!.bind(core);
  core.unlink = async (...args) => {
    context.mock.method(Date, "now", () => 500);
    return unlink(...args);
  };
  const fs = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/source",core:source,readOnly:false},{path:"/destination",core:destination,readOnly:false}]);
  const result = await run("mv", ["/source/tree", "/destination/tree"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  await assert.rejects(statFusePath(source, "/tree", {followFinal:false}), { code: "ENOENT" });
  assert.equal(Buffer.from(await readFuseFile(destination, "/tree/a")).toString(), "payload");
  assert.equal(Buffer.from(await readFuseFile(destination, "/tree/b")).toString(), "payload");
});

for (const stale of [false, true]) test(`cross-device hardlink removal validates opaque acknowledged receipts: stale=${stale}`, async () => {
  const source = createMemoryFuseFileSystem(), destination = createMemoryFuseFileSystem();
  await mkdirFusePath(source, "/tree");
  await writeFuseFile(source, "/tree/a", Buffer.from("payload"));
  await linkFusePath(source, "/tree/a", "/tree/b");
  const revisions = new WeakMap<FuseRevision, FuseRevision>();
  const rebox = (attr: FuseStat, original = attr.revision): FuseStat => {
    if (!original || attr.type === "directory") return attr;
    const revision = {} as FuseRevision;
    revisions.set(revision, original);
    return { ...attr, revision };
  };
  const lookup = source.lookup.bind(source), getattr = source.getattr.bind(source), unlink = source.unlink!.bind(source);
  const checkEntries = source.checkEntries!.bind(source);
  let acknowledged: FuseRevision | undefined, removals = 0;
  source.lookup = async (...args) => {
    const entry = await lookup(...args);
    return { ...entry, attr: rebox(entry.attr) };
  };
  source.getattr = async (ino, fh, options) => {
    const expected = options?.expected;
    return rebox(await getattr(ino, fh, { ...options, ...(expected ? { expected: revisions.get(expected) ?? expected } : {}) }));
  };
  source.checkEntries = options => checkEntries({ ...options, ...(options.entries ? {
    entries: options.entries.map(entry => ({ ...entry, expected: entry.expected ? revisions.get(entry.expected) ?? entry.expected : null })),
  } : {}) });
  source.unlink = async (parent, name, options) => {
    if (acknowledged) assert.equal(options?.expected, acknowledged);
    const expected = options?.expected;
    const receipt = await unlink(parent, name, { ...options, ...(expected ? { expected: revisions.get(expected) ?? expected } : {}) });
    removals++;
    if (!receipt) return receipt;
    const entry = rebox(receipt.entry, stale && expected ? revisions.get(expected) ?? expected : receipt.entry.revision);
    acknowledged = entry.revision;
    return { ...receipt, entry };
  };
  const fs = createMountFuseFileSystem([{ path: "/", core: createMemoryFuseFileSystem(), readOnly: false },
    { path: "/source", core: source, readOnly: false }, { path: "/destination", core: destination, readOnly: false }]);
  const result = await run("mv", ["/source/tree", "/destination/tree"], { fs });
  assert.equal(result.exitCode, stale ? 1 : 0, result.stderr);
  assert.equal(removals, stale ? 1 : 2);
  assert.equal(Buffer.from(await readFuseFile(destination, "/tree/a")).toString(), "payload");
  assert.equal(Buffer.from(await readFuseFile(destination, "/tree/b")).toString(), "payload");
  if (stale) assert.equal(Buffer.from(await readFuseFile(source, "/tree/a")).toString(), "payload");
  else await assert.rejects(statFusePath(source, "/tree"), { code: "ENOENT" });
});

for (const nested of [false, true]) for (const external of [false, true]) for (const count of [2, 3]) {
  test(`cross-device directory mv removes shared source links, nested=${nested}, external=${external}, count=${count}`, async () => {
    const source = createMemoryFuseFileSystem(), destination = createMemoryFuseFileSystem();
    await mkdirFusePath(source, "/tree/left", { recursive: true });
    await mkdirFusePath(source, "/tree/right", { recursive: true });
    const first = nested ? "/tree/left/a" : "/tree/a", second = nested ? "/tree/right/b" : "/tree/b";
    await writeFuseFile(source, first, Buffer.from("payload"));
    await linkFusePath(source, first, second);
    const third = nested ? "/tree/right/c" : "/tree/c";
    if (count === 3) await linkFusePath(source, first, third);
    if (external) await linkFusePath(source, first, "/held");
    const fs = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/source",core:source,readOnly:false},{path:"/destination",core:destination,readOnly:false}]);
    const shell = new Shell({ fs: fs }).register(filesystemCommands().find(command => command.name === "mv")!);
    try {
      const result = await shell.exec("mv /source/tree /destination/tree");
      assert.equal(result.exitCode, 0, result.stderr);
      await assert.rejects(statFusePath(source, "/tree", {followFinal:false}), { code: "ENOENT" });
      assert.equal(Buffer.from(await readFuseFile(destination, first)).toString(), "payload");
      assert.equal(Buffer.from(await readFuseFile(destination, second)).toString(), "payload");
      if (count === 3) assert.equal(Buffer.from(await readFuseFile(destination, third)).toString(), "payload");
      if (external) {
        assert.equal(Buffer.from(await readFuseFile(source, "/held")).toString(), "payload");
        assert.equal((await statFusePath(source, "/held", {followFinal:false})).nlink, 1n);
      }
    } finally { await shell.dispose(); }
  });
}

for (const change of ["contents", "link", "unlink", "path", "parent", "missing-receipt", "wrong-receipt", "time-receipt", "owner-receipt", "cancel"] as const) {
  test(`cross-device directory mv preserves remaining source after ${change} between sibling unlinks`, async context => {
    if (change === "contents") context.mock.method(Date, "now", () => 1234);
    const source = createMemoryFuseFileSystem(), destination = createMemoryFuseFileSystem();
    await mkdirFusePath(source, "/tree/left", { recursive: true });
    await mkdirFusePath(source, "/tree/right", { recursive: true });
    await writeFuseFile(source, "/tree/left/a", Buffer.from("payload"));
    await linkFusePath(source, "/tree/left/a", "/tree/right/b");
    await linkFusePath(source, "/tree/left/a", "/outside");
    const before = await statFusePath(source, "/tree/left/a", {followFinal:false});
    const caller = new AbortController(), reason = new Error("stop after committed unlink");
    let intercepted = 0;
    const core = source, unlink = core.unlink!.bind(core);
    core.unlink = async (...args) => {
      const receipt = await unlink(...args);
      if (new TextDecoder().decode(args[1]) !== "b") return receipt;
      intercepted++;
        if (change === "contents") {
          await writeFuseFile(source, "/tree/left/a", Buffer.from("changed"));
          await setattrFusePath(source, "/tree/left/a", { atimeNs: before.atimeNs!, mtimeNs: before.mtimeNs! });
        } else if (change === "link") await linkFusePath(source, "/tree/left/a", "/extra");
        else if (change === "unlink") await removeFusePath(source, "/outside");
        else if (change === "path") {
          await renameFusePath(source, "/tree/left/a", "/held");
          await writeFuseFile(source, "/tree/left/a", Buffer.from("changed"));
        } else if (change === "parent") {
          await renameFusePath(source, "/tree/left", "/held");
          await mkdirFusePath(source, "/tree/left");
          await writeFuseFile(source, "/tree/left/a", Buffer.from("changed"));
        } else if (change === "missing-receipt") return undefined;
        else if (change === "wrong-receipt") {
          assert.ok(before.nlink !== undefined);
          return { ...receipt!, entry: { ...receipt!.entry, nlink: BigInt(before.nlink) } };
        }
        else if (change === "time-receipt" || change === "owner-receipt") {
          assert.ok(receipt);
          return { ...receipt, entry: { ...receipt.entry, ...(change === "time-receipt" ? { ctimeNs: NaN as unknown as bigint } : { uid: 1 }) } };
        }
        else caller.abort(reason);
      return receipt;
    };
    const fs = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/source",core:source,readOnly:false},{path:"/destination",core:destination,readOnly:false}]);
    const shell = new Shell({ fs: fs }).register(filesystemCommands().find(command => command.name === "mv")!);
    try {
      const execution = shell.exec("mv /source/tree /destination/tree", { signal: caller.signal });
      if (change === "cancel") await assert.rejects(execution, error => error === reason);
      else {
        const result = await execution;
        assert.equal(result.exitCode, 1);
        assert.match(result.stderr, change.endsWith("receipt") ? /EIO/u : /EAGAIN|EBUSY/u);
      }
      assert.equal(intercepted, 1);
      assert.equal(Buffer.from(await readFuseFile(source, "/tree/left/a")).toString(), ["contents", "path", "parent"].includes(change) ? "changed" : "payload");
      assert.equal(Buffer.from(await readFuseFile(destination, "/tree/left/a")).toString(), "payload");
      assert.equal(Buffer.from(await readFuseFile(destination, "/tree/right/b")).toString(), "payload");
      if (change === "path" || change === "parent") assert.equal(Buffer.from(await readFuseFile(source, change === "path" ? "/held" : "/held/a")).toString(), "payload");
    } finally { await shell.dispose(); }
  });
}

for (const missing of ["unlink", "revision"] as const) test(`directory mv refuses missing ${missing} authority before copying`, async () => {
  const source = createMemoryFuseFileSystem(), destination = createMemoryFuseFileSystem();
  await mkdirFusePath(source, "/tree");
  await writeFuseFile(source, "/tree/a", Buffer.from("payload"));
  await linkFusePath(source, "/tree/a", "/tree/b");
  const fs = createMountFuseFileSystem([{path:'/',core:source,readOnly:false},{path:"/destination",core:destination,readOnly:false}]);
  const core = fs;
  if (missing === "unlink") delete core.unlink;
  else {
    const lookup = core.lookup.bind(core);
    core.lookup = async (...args) => {
      const entry = await lookup(...args);
      const attr = { ...entry.attr };
      delete attr.revision;
      return { ...entry, attr };
    };
  }
  const refused = await run("mv", ["/tree", "/destination/tree"], { fs });
  assert.equal(refused.exitCode, 1);
  assert.match(refused.stderr, /ENOTSUP/u);
  assert.deepEqual(await readFuseDirectory(destination, "/"), []);
  assert.deepEqual((await readFuseDirectory(source, "/tree")).map(entry => Buffer.from(entry.name).toString()), ["a", "b"]);
});

for (const direct of [false, true]) test(`cross-device mv never deletes through a swapped source parent, direct=${direct}`, async () => {
  const root = createMemoryFuseFileSystem(), destination = createMemoryFuseFileSystem();
  await mkdirFusePath(root, "/work/sub", { recursive: true });
  await mkdirFusePath(root, "/private");
  await writeFuseFile(root, "/work/sub/a", Buffer.from("ordinary"));
  await writeFuseFile(root, "/private/a", Buffer.from("topsecret"));
  const fs = createMountFuseFileSystem([{path:'/',core:root,readOnly:false},{path:"/dest",core:destination,readOnly:false}]);
  const core = fs, unlink = core.unlink!.bind(core);
  let intercepted = false;
  core.unlink = async (...args) => {
    intercepted = true;
    await renameFusePath(root, "/work/sub", "/work/held");
    await symlinkFusePath(root, "/private", "/work/sub");
    try { return await unlink(...args); }
    finally { await removeFusePath(root, "/work/sub"); await renameFusePath(root, "/work/held", "/work/sub"); }
  };
  const result = direct
    ? await run("move-direct", [], { fs, commands: [{ name: "move-direct", description: "Exercise cross-device move", async execute(context) {
      try { await moveAcrossDevices(context, "/work/sub/a", "/dest/a", false, new MoveBudget(context.signal)); return { exitCode: 0 }; }
      catch { return { exitCode: 1 }; }
    } }] })
    : await run("mv", ["/work/sub/a", "/dest/a"], { fs });
  assert.equal(Buffer.from(await readFuseFile(root, "/private/a")).toString(), "topsecret");
  assert.equal(Buffer.from(await readFuseFile(destination, "/a")).toString(), "ordinary");
  assert.equal(intercepted, true);
  assert.equal(result.exitCode, 1);
  assert.equal(Buffer.from(await readFuseFile(root, "/work/sub/a")).toString(), "ordinary");
});

for (const removal of ["absent", "refused"] as const) test(`cross-device mv preserves its source when removal is ${removal}`, async () => {
  const root = createMemoryFuseFileSystem(), destination = createMemoryFuseFileSystem();
  await writeFuseFile(root, "/source", Buffer.from("original"));
  const fs = createMountFuseFileSystem([{path:'/',core:root,readOnly:false},{path:"/dest",core:destination,readOnly:false}]), core = fs;
  if (removal === "absent") delete core.unlink;
  else core.unlink = async () => { throw new FsError("ENOTSUP"); };
  const result = await run("mv", ["/source", "/dest/a"], { fs });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /ENOTSUP/u);
  assert.equal(Buffer.from(await readFuseFile(root, "/source")).toString(), "original");
  if (removal === "absent") assert.deepEqual(await readFuseDirectory(destination, "/"), []);
  else assert.equal(Buffer.from(await readFuseFile(destination, "/a")).toString(), "original");
});
