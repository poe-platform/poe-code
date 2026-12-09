import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";

const bytes = (value: string) => new TextEncoder().encode(value);

for (const fails of [false, true]) test(`mount defers reentrant forget and drains cleanup failure=${fails}`, async () => {
  const backing = createMemoryFuseFileSystem();
  const original = await backing.symlink!(backing.root, bytes("link"), bytes("target"));
  await backing.forget(original.ino, 1);
  const core = createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }]);
  const entry = await core.lookup(core.root, bytes("link"));
  await backing.unlink!(backing.root, bytes("link"));
  const readlink = backing.readlink.bind(backing), forget = backing.forget.bind(backing);
  const failure = new Error("deferred forget failed");
  let forgets = 0, settled = false;
  backing.forget = async (...args) => {
    forgets++;
    await forget(...args);
    if (fails) throw failure;
  };
  backing.readlink = async (...args) => {
    await core.forget(entry.ino, 1);
    assert.equal(forgets, 0);
    return readlink(...args);
  };
  const operation = core.readlink(entry.ino).then(value => { settled = true; return value; });
  // Observe the dependency cycle without waiting for a test timeout.
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(settled, true);
  assert.deepEqual(await operation, bytes("target"));
  await assert.rejects(core.getattr(entry.ino), { code: "EBADF" });
  if (fails) await assert.rejects(core.destroy(), error => error === failure);
  else await core.destroy();
  assert.equal(forgets, 1);
  await backing.destroy();
});

for (const kind of ["file", "directory"] as const) for (const fails of [false, true]) test(`mount defers reentrant ${kind} close and drains failure=${fails}`, async () => {
  const backing = createMemoryFuseFileSystem();
  const seed = kind === "file"
    ? await backing.create!(backing.root, bytes("entry"), { flag: "wx", access: "readwrite" })
    : await backing.mkdir!(backing.root, bytes("entry"), 0o755);
  if ("fh" in seed) { await backing.write!(seed.ino, seed.fh, 0n, bytes("content")); await backing.release(seed.ino, seed.fh); }
  await backing.forget(seed.ino, 1);
  const core = createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }]);
  const entry = await core.lookup(core.root, bytes("entry"));
  const failure = new Error("close failed");
  let closes = 0, settled = false;
  if (kind === "file") {
    const fh = await core.open(entry.ino);
    await core.forget(entry.ino, 1);
    await backing.unlink!(backing.root, bytes("entry"));
    const read = backing.read.bind(backing), release = backing.release.bind(backing);
    backing.release = async (...args) => { closes++; await release(...args); if (fails) throw failure; };
    backing.read = async (...args) => {
      await core.release(entry.ino, fh);
      assert.equal(closes, 0);
      await assert.rejects(core.read(entry.ino, fh, 0n, 1), { code: "EBADF" });
      await assert.rejects(core.getattr(entry.ino), { code: "EBADF" });
      return read(...args);
    };
    const operation = core.read(entry.ino, fh, 0n, 7).then(value => { settled = true; return value; });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(settled, true);
    assert.deepEqual(await operation, bytes("content"));
  } else {
    const dh = await core.opendir(entry.ino);
    await core.forget(entry.ino, 1);
    await backing.rmdir!(backing.root, bytes("entry"));
    const readdir = backing.readdir.bind(backing), releasedir = backing.releasedir.bind(backing);
    backing.releasedir = async (...args) => { closes++; await releasedir(...args); if (fails) throw failure; };
    backing.readdir = async (...args) => {
      await core.releasedir(entry.ino, dh);
      assert.equal(closes, 0);
      await assert.rejects(core.readdir(entry.ino, dh, 0n, 1), { code: "EBADF" });
      await assert.rejects(core.getattr(entry.ino), { code: "EBADF" });
      return readdir(...args);
    };
    const operation = core.readdir(entry.ino, dh, 0n, 1).then(value => { settled = true; return value; });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(settled, true);
    assert.deepEqual(await operation, { entries: [], eof: true });
  }
  if (fails) await assert.rejects(core.destroy(), error => error === failure);
  else await core.destroy();
  assert.equal(closes, 1);
  await backing.destroy();
});

for (const kind of ["file", "directory"] as const) test(`pending inode operation does not accumulate unrelated ${kind} handles`, async () => {
  const backing = createMemoryFuseFileSystem();
  const seed = kind === "file" ? await backing.create!(backing.root, bytes("entry"), { flag: "wx", access: "readwrite" }) : await backing.mkdir!(backing.root, bytes("entry"), 0o755);
  if ("fh" in seed) await backing.release(seed.ino, seed.fh);
  await backing.forget(seed.ino, 1);
  const core = createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }]);
  const entry = await core.lookup(core.root, bytes("entry"));
  const getattr = backing.getattr.bind(backing), release = backing.release.bind(backing), releasedir = backing.releasedir.bind(backing);
  let closes = 0, settled = false;
  backing.release = async (...args) => { closes++; return release(...args); };
  backing.releasedir = async (...args) => { closes++; return releasedir(...args); };
  backing.getattr = async (...args) => {
    for (let index = 0; index < 32; index++) {
      if (kind === "file") { const fh = await core.open(entry.ino); await core.release(entry.ino, fh); }
      else { const dh = await core.opendir(entry.ino); await core.releasedir(entry.ino, dh); }
      assert.equal(closes, index + 1);
    }
    return getattr(...args);
  };
  const operation = core.getattr(entry.ino).then(value => { settled = true; return value; });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(settled, true);
  await operation;
  await core.forget(entry.ino, 1); await core.destroy(); await backing.destroy();
});

test("pending publication closes parent handles without accumulating them", async () => {
  const backing = createMemoryFuseFileSystem();
  const parent = await backing.mkdir!(backing.root, bytes("parent"), 0o755);
  await backing.forget(parent.ino, 1);
  const core = createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }]);
  const entry = await core.lookup(core.root, bytes("parent"));
  const publish = backing.publish!.bind(backing), releasedir = backing.releasedir.bind(backing);
  let closes = 0, settled = false;
  backing.releasedir = async (...args) => { closes++; return releasedir(...args); };
  backing.publish = async (...args) => {
    for (let index = 0; index < 32; index++) {
      const dh = await core.opendir(entry.ino); await core.releasedir(entry.ino, dh);
      assert.equal(closes, index + 1);
    }
    return publish(...args);
  };
  const operation = core.publish!(entry.ino, bytes("target"), (async function* () { yield bytes("published"); })(), { expected: null })
    .then(value => { settled = true; return value; });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(settled, true);
  const result = await operation;
  await core.forget(result.ino, 1); await core.forget(entry.ino, 1);
  await core.destroy(); await backing.destroy();
});

test("pending read does not retain other handles to the same inode", async () => {
  const backing = createMemoryFuseFileSystem();
  const seed = await backing.create!(backing.root, bytes("entry"), { flag: "wx" });
  await backing.write!(seed.ino, seed.fh, 0n, bytes("content"));
  await backing.release(seed.ino, seed.fh); await backing.forget(seed.ino, 1);
  const core = createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }]);
  const entry = await core.lookup(core.root, bytes("entry")), fh = await core.open(entry.ino);
  const read = backing.read.bind(backing), release = backing.release.bind(backing);
  let closes = 0, settled = false;
  backing.release = async (...args) => { closes++; return release(...args); };
  backing.read = async (...args) => {
    for (let index = 0; index < 32; index++) {
      const other = await core.open(entry.ino); await core.release(entry.ino, other);
      assert.equal(closes, index + 1);
    }
    return read(...args);
  };
  const operation = core.read(entry.ino, fh, 0n, 7).then(value => { settled = true; return value; });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(settled, true); assert.deepEqual(await operation, bytes("content"));
  await core.release(entry.ino, fh); await core.forget(entry.ino, 1);
  await core.destroy(); await backing.destroy();
});

for (const kind of ["file", "directory"] as const) test(`inode-only operation retains last ${kind} handle after public close`, async () => {
  const backing = createMemoryFuseFileSystem();
  const seed = kind === "file" ? await backing.create!(backing.root, bytes("entry"), { flag: "wx" }) : await backing.mkdir!(backing.root, bytes("entry"), 0o755);
  if ("fh" in seed) await backing.release(seed.ino, seed.fh);
  await backing.forget(seed.ino, 1);
  const core = createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }]);
  const entry = await core.lookup(core.root, bytes("entry"));
  const fh = kind === "file" ? await core.open(entry.ino) : undefined;
  const dh = kind === "directory" ? await core.opendir(entry.ino) : undefined;
  await core.forget(entry.ino, 1);
  if (kind === "file") await backing.unlink!(backing.root, bytes("entry"));
  else await backing.rmdir!(backing.root, bytes("entry"));
  const getattr = backing.getattr.bind(backing);
  backing.getattr = async (...args) => {
    if (fh) await core.release(entry.ino, fh);
    if (dh) await core.releasedir(entry.ino, dh);
    await assert.rejects(core.getattr(entry.ino), { code: "EBADF" });
    return getattr(...args);
  };
  let settled = false;
  const operation = core.getattr(entry.ino).then(value => { settled = true; return value; });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(settled, true); assert.equal((await operation).type, kind);
  await core.destroy(); await backing.destroy();
});

for (const mountPath of ["/", "/nested"]) for (const fails of [false, true]) test(`reentrant root file close releases backing handle at ${mountPath}, failure=${fails}`, async () => {
  const backing = createMemoryFuseFileSystem();
  const outer = createMemoryFuseFileSystem();
  const core = createMountFuseFileSystem([
    { path: "/", core: mountPath === "/" ? backing : outer, readOnly: false },
    ...(mountPath === "/" ? [] : [{ path: mountPath, core: backing, readOnly: false }]),
  ]);
  const entry = mountPath === "/" ? undefined : await core.lookup(core.root, bytes("nested"));
  const ino = entry?.ino ?? core.root;
  const fh = await core.open(ino);
  const getattr = backing.getattr.bind(backing), release = backing.release.bind(backing);
  const failure = new Error("root close failed");
  let closes = 0;
  backing.release = async (...args) => { closes++; await release(...args); if (fails) throw failure; };
  backing.getattr = async (...args) => {
    await core.release(ino, fh);
    await assert.rejects(core.read(ino, fh, 0n, 1), { code: "EBADF" });
    return getattr(...args);
  };
  if (fails) await assert.rejects(core.getattr(ino), error => error === failure);
  else await core.getattr(ino);
  if (entry) await core.forget(ino, 1);
  await core.destroy();
  assert.equal(closes, 1);
  await backing.destroy(); await outer.destroy();
});
