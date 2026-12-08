import assert from "node:assert/strict";
import { test } from "vitest";
import { MemoryFileSystem } from "../src/fs/memory/index.js";
import { OverlayFileSystem } from "../src/fs/overlay/index.js";
import { MountFileSystem } from "../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { ReadOnlyFileSystem } from "../src/fs/readonly/index.js";
import { readFuseFile, openFuseFile, statFusePath } from "../src/fs/fuse-runtime.js";
import { removeFusePath } from "../src/fs/fuse-path-mutations.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { FsError } from "../src/contracts/errors.js";

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (value: Uint8Array) => new TextDecoder().decode(value);

for (const layer of ["upper", "lower"] as const) for (const readiness of ["absent", "ENOTSUP", "unknown", "blocked", "ready"] as const) {
  test(`overlay retains ${layer} ${readiness} read observation`, async () => {
    const upper = new MemoryFileSystem(), lower = new MemoryFileSystem();
    const selected = layer === "upper" ? upper : lower;
    await selected.writeFile("/file", bytes("data"));
    const backing = { ...selected.fuse! };
    if (readiness === "absent") delete backing.probeRead;
    else backing.probeRead = async () => {
      if (readiness === "ENOTSUP") throw new FsError("ENOTSUP");
      return readiness;
    };
    Object.defineProperty(selected, "fuse", { value: backing });
    const fs = new OverlayFileSystem({ upper, lower }).fuse!;
    const file = await openFuseFile(fs, "/file", { flag: "r" });
    try {
      if (readiness === "absent" || readiness === "ENOTSUP") await assert.rejects(fs.probeRead!(file.ino, file.fh), { code: "ENOTSUP" });
      else assert.equal(await fs.probeRead!(file.ino, file.fh), readiness);
    } finally { await file.release(); await fs.destroy(); }
  });
}

test("overlay FUSE copies retained lower inodes for writes and preserves previously opened readers", async () => {
  const lower = new MemoryFileSystem(), upper = new MemoryFileSystem();
  await lower.mkdir("/nested");
  await lower.writeFile("/nested/file", bytes("original"));
  const overlay = new OverlayFileSystem({ lower, upper });
  const fs = overlay.fuse!;
  const reader = await openFuseFile(fs, "/nested/file", { flag: "r" });
  const writer = await openFuseFile(fs, "/nested/file", { flag: "a", access: "readwrite" });
  await fs.write!(writer.ino, writer.fh, 2n, bytes("XY"));
  assert.equal(text(await fs.read(reader.ino, reader.fh, 0n, 20)), "original");
  assert.equal(text(await fs.read(writer.ino, writer.fh, 0n, 20)), "orXYinal");
  assert.equal(text(await overlay.readFile("/nested/file")), "orXYinal");
  assert.equal(text(await lower.readFile("/nested/file")), "original");
  await reader.release(); await writer.release(); await fs.destroy();
});

test("overlay FUSE merges directories and whiteouts lower entries without mutating lower", async () => {
  const lower = new MemoryFileSystem(), upper = new MemoryFileSystem();
  await lower.writeFile("/lower", bytes("l"));
  await upper.writeFile("/upper", bytes("u"));
  const overlay = new OverlayFileSystem({ lower, upper }), fs = overlay.fuse!;
  const dh = await fs.opendir(fs.root);
  const page = await fs.readdir(fs.root, dh, 0n, 10);
  assert.deepEqual(page.entries.map(entry => text(entry.name)).sort(), ["lower", "upper"]);
  await fs.releasedir(fs.root, dh);
  await fs.unlink!(fs.root, bytes("lower"));
  await assert.rejects(readFuseFile(fs, "/lower"), { code: "ENOENT" });
  await assert.rejects(overlay.readFile("/lower"), { code: "ENOENT" });
  assert.equal(text(await lower.readFile("/lower")), "l");
  const file = await fs.create!(fs.root, bytes("lower"), { flag: "wx" });
  await fs.write!(file.ino, file.fh, 0n, bytes("new"));
  await fs.release(file.ino, file.fh); await fs.forget(file.ino, 1);
  assert.equal(text(await readFuseFile(fs, "/lower")), "new");
  await fs.destroy();
});

test("overlay copy-up reads its source even when the requested destination handle is write-only", async () => {
  const lower = new MemoryFileSystem(), upper = new MemoryFileSystem();
  await lower.writeFile("/file", bytes("before"));
  const fs = new OverlayFileSystem({ lower, upper }).fuse!;
  const created = await fs.create!(fs.root, bytes("file"), { flag: "a", access: "write" });
  await fs.append!(created.ino, created.fh, bytes("!"));
  assert.equal(text(await readFuseFile(fs, "/file")), "before!");
  await assert.rejects(fs.read(created.ino, created.fh, 0n, 1), { code: "EBADF" });
  await fs.destroy();
});

test("overlay FUSE writes remain attached after file replacement and parent rename", async () => {
  const lower = new MemoryFileSystem(), upper = new MemoryFileSystem();
  await lower.mkdir("/dir"); await lower.writeFile("/dir/file", bytes("old"));
  const overlay = new OverlayFileSystem({ lower, upper }), fs = overlay.fuse!;
  const parent = await fs.lookup(fs.root, bytes("dir"));
  const file = await fs.create!(parent.ino, bytes("file"), { flag: "a", access: "readwrite" });
  await fs.rename!(fs.root, bytes("dir"), fs.root, bytes("moved"));
  await fs.mkdir!(fs.root, bytes("dir"), 0o755);
  await fs.unlink!(parent.ino, bytes("file"));
  const replacement = await fs.create!(parent.ino, bytes("file"), { flag: "wx" });
  await fs.write!(file.ino, file.fh, 0n, bytes("held"));
  assert.equal(text(await fs.read(file.ino, file.fh, 0n, 10)), "held");
  assert.equal(text(await readFuseFile(fs, "/moved/file")), "");
  await fs.release(replacement.ino, replacement.fh);
  await fs.destroy();
});

test("overlay publication compares lower revisions at commit and preserves retained readers", async () => {
  const lower = new MemoryFileSystem(), upper = new MemoryFileSystem();
  await lower.writeFile("/file", bytes("old"));
  const fs = new OverlayFileSystem({ lower, upper }).fuse!;
  const before = await fs.lookup(fs.root, bytes("file"));
  const reader = await fs.open(before.ino);
  await assert.rejects(fs.publish!(fs.root, bytes("file"), (async function* () {
    yield bytes("replacement");
    await lower.writeFile("/file", bytes("raced"));
  })(), { expected: before.attr.revision! }), { code: "EAGAIN" });
  await assert.rejects(upper.readFile("/file"), { code: "ENOENT" });
  const current = await fs.lookup(fs.root, bytes("file"));
  const published = await fs.publish!(fs.root, bytes("file"), (async function* () { yield bytes("new"); })(), { expected: current.attr.revision! });
  assert.equal(text(await readFuseFile(fs, "/file")), "new");
  assert.equal(text(await fs.read(before.ino, reader, 0n, 20)), "raced");
  assert.notEqual(published.ino, before.ino);
  await fs.destroy();
});

test("overlay copy-up from a readonly lower preserves metadata and allows upper writes", async () => {
  const storage = new MemoryFileSystem(), upper = new MemoryFileSystem();
  await storage.mkdir("/dir"); await storage.writeFile("/dir/file", bytes("old"));
  await storage.utimes("/dir/file", 123, 456);
  await storage.utimes("/dir", 234, 567);
  const fs = new OverlayFileSystem({ lower: new ReadOnlyFileSystem(storage), upper }).fuse!;
  const entry = await fs.lookup(fs.root, bytes("dir"));
  const file = await fs.lookup(entry.ino, bytes("file"));
  const reader = await fs.open(file.ino);
  const writer = await fs.open(file.ino, { access: "write" });
  assert.equal((await fs.getattr(file.ino)).mtimeNs, 456_000_000n);
  await fs.setattr!(file.ino, { mode: 0o600 }, reader);
  assert.equal((await storage.stat("/dir/file")).mode & 0o777, 0o666);
  await fs.write!(file.ino, writer, 0n, bytes("new"));
  assert.equal(text(await storage.readFile("/dir/file")), "old");
  await fs.destroy();
});

test("overlay publishes conditionally over a readonly lower and validates ancestor bindings at commit", async () => {
  const storage = new MemoryFileSystem(), upper = new MemoryFileSystem();
  await storage.mkdir("/dir"); await storage.writeFile("/dir/file", bytes("old"));
  const fs = new OverlayFileSystem({ lower: new ReadOnlyFileSystem(storage), upper }).fuse!;
  const dir = await fs.lookup(fs.root, bytes("dir")), file = await fs.lookup(dir.ino, bytes("file"));
  await assert.rejects(fs.publish!(dir.ino, bytes("file"), (async function* () {
    yield bytes("new");
    await storage.rename("/dir", "/old"); await storage.mkdir("/dir");
  })(), { expected: file.attr.revision!, ancestors: [{ parent: fs.root, name: bytes("dir"), ino: dir.ino }] }), { code: "EAGAIN" });
  await fs.destroy();
  const next = new OverlayFileSystem({ lower: new ReadOnlyFileSystem(storage), upper: new MemoryFileSystem() }).fuse!;
  const old = await next.lookup(next.root, bytes("old")), target = await next.lookup(old.ino, bytes("file"));
  await next.publish!(old.ino, bytes("file"), (async function* () { yield bytes("done"); })(), { expected: target.attr.revision! });
  assert.equal(text(await readFuseFile(next, "/old/file")), "done");
  await next.destroy();
});

test("overlay publication rejects identity preservation before acquiring the source and supports conditional symlinks", async () => {
  const fs = new OverlayFileSystem({ lower: new MemoryFileSystem(), upper: new MemoryFileSystem() }).fuse!;
  let started = false;
  await assert.rejects(fs.publish!(fs.root, bytes("file"), (async function* () { started = true; yield bytes("no"); })(), { expected: null, preserveIdentity: true }), { code: "ENOTSUP" });
  assert.equal(started, false);
  const first = await fs.publishSymlink!(fs.root, bytes("link"), bytes("one"), { expected: null });
  await fs.publishSymlink!(fs.root, bytes("link"), bytes("two"), { expected: first.attr.revision! });
  assert.equal(text(await fs.readlink(first.ino)), "one");
  const current = await fs.lookup(fs.root, bytes("link"));
  assert.equal(text(await fs.readlink(current.ino)), "two");
  await fs.destroy();
});

test("overlay creation cleanup owns its directory beyond the borrowed view lifetime", async () => {
  const lower = new MemoryFileSystem(), upper = new MemoryFileSystem();
  const overlay = new OverlayFileSystem({ lower, upper }), fs = overlay.fuse!;
  const dir = await fs.mkdir!(fs.root, bytes("scratch"), 0o700, { ownCleanup: true });
  assert.ok(dir.cleanup);
  const file = await fs.create!(dir.ino, bytes("file"), { flag: "wx" });
  await fs.write!(file.ino, file.fh, 0n, bytes("temporary"));
  await fs.checkTreeCleanup!(dir.cleanup, dir.ino);
  await fs.destroy();
  await dir.cleanup.remove();
  await dir.cleanup.remove();
  await assert.rejects(upper.stat("/scratch"), { code: "ENOENT" });
  await assert.rejects(overlay.stat("/scratch"), { code: "ENOENT" });
});

test("overlay cleanup follows retained parents but refuses replacement directories", async () => {
  const upper = new MemoryFileSystem(), fs = new OverlayFileSystem({ lower: new MemoryFileSystem(), upper }).fuse!;
  const parent = await fs.mkdir!(fs.root, bytes("parent"), 0o700);
  const dir = await fs.mkdir!(parent.ino, bytes("scratch"), 0o700, { ownCleanup: true });
  await fs.rename!(fs.root, bytes("parent"), fs.root, bytes("moved"));
  await dir.cleanup!.remove();
  await assert.rejects(upper.stat("/moved/scratch"), { code: "ENOENT" });
  const next = await fs.mkdir!(parent.ino, bytes("scratch"), 0o700, { ownCleanup: true });
  await fs.rename!(parent.ino, bytes("scratch"), parent.ino, bytes("old"));
  await fs.mkdir!(parent.ino, bytes("scratch"), 0o700);
  await assert.rejects(next.cleanup!.remove(), { code: "EAGAIN" });
  assert.equal((await upper.stat("/moved/scratch")).type, "directory");
  await fs.destroy();
});

test("overlay revisions stay stable and upper in-place publication updates retained readers", async () => {
  const upper = new MemoryFileSystem(); await upper.writeFile("/file", bytes("old"));
  const fs = new OverlayFileSystem({ lower: new MemoryFileSystem(), upper }).fuse!;
  const file = await fs.lookup(fs.root, bytes("file")), reader = await fs.open(file.ino);
  assert.equal((await fs.getattr(file.ino)).revision, file.attr.revision);
  const next = await fs.publish!(fs.root, bytes("file"), (async function* () { yield bytes("new"); })(), { expected: file.attr.revision!, preserveIdentity: true });
  assert.equal(next.ino, file.ino);
  assert.equal(text(await fs.read(file.ino, reader, 0n, 3)), "new");
  assert.equal((await fs.getattr(file.ino)).revision, next.attr.revision);
  await fs.destroy();
});

for (const layer of ["upper", "lower"] as const) for (const routed of [false, true]) for (const scoped of [false, true]) {
  test(`overlay ${layer} revision survives forgotten lookup (routed=${routed}, scoped=${scoped})`, async () => {
    const memory = new MemoryFileSystem();
    await memory.writeFile("/file", bytes("old"));
    const selected = routed ? new MountFileSystem({ root: memory }) : memory;
    if (scoped) Object.defineProperty(selected, "fuse", { value: scopeFuseFileSystem(selected.fuse!, () => {}, new AbortController().signal) });
    const fs = new OverlayFileSystem({ upper: layer === "upper" ? selected : new MemoryFileSystem(),
      lower: layer === "lower" ? selected : new MemoryFileSystem() }).fuse!;
    try {
      const first = await statFusePath(fs, "/file");
      const next = await openFuseFile(fs, "/file", { flag: "r" });
      assert.equal(next.attr.revision, first.revision);
      await next.release();
      await memory.writeFile("/file", bytes("new"));
      const changed = await statFusePath(fs, "/file");
      assert.notEqual(changed.revision, first.revision);
      await memory.rename("/file", "/old");
      await memory.writeFile("/file", bytes("new"));
      assert.notEqual((await statFusePath(fs, "/file")).revision, changed.revision);
    } finally { await fs.destroy(); await selected.fuse!.destroy(); }
  });
}

test("overlay receipt changes when an identical upper file replaces the lower view", async () => {
  const upper = new MemoryFileSystem(), lower = new MemoryFileSystem();
  await lower.writeFile("/file", bytes("same"));
  const fs = new OverlayFileSystem({ upper, lower }).fuse!;
  try {
    const previous = (await statFusePath(fs, "/file")).revision;
    await upper.writeFile("/file", bytes("same"));
    assert.notEqual((await statFusePath(fs, "/file")).revision, previous);
    await assert.rejects(fs.publish!(fs.root, bytes("file"), (async function* () { yield new Uint8Array(); })(), { expected: previous! }), { code: "EAGAIN" });
    assert.equal(text(await readFuseFile(fs, "/file")), "same");
  } finally { await fs.destroy(); }
});

for (const mutation of ["create", "publish"] as const) test(`overlay ${mutation} receipt survives forgetting before observation`, async () => {
  const fs = new OverlayFileSystem({ upper: new MemoryFileSystem(), lower: new MemoryFileSystem() }).fuse!;
  try {
    const file = mutation === "create" ? await fs.create!(fs.root, bytes("file"), { flag: "wx" }) : undefined;
    if (file) await fs.release(file.ino, file.fh);
    const created = file ?? await fs.publish!(fs.root, bytes("file"), (async function* () { yield bytes("old"); })(), { expected: null });
    await fs.forget(created.ino, 1);
    assert.equal((await statFusePath(fs, "/file")).revision, created.attr.revision);
    const next = await fs.publish!(fs.root, bytes("file"), (async function* () { yield bytes("new"); })(), { expected: created.attr.revision! });
    await fs.forget(next.ino, 1);
    assert.equal(text(await readFuseFile(fs, "/file")), "new");
  } finally { await fs.destroy(); }
});


test("overlay refuses stale guarded create before copy-up", async () => {
  const lower = new MemoryFileSystem(), upper = new MemoryFileSystem();
  await lower.writeFile("/file", bytes("original"));
  const fs = new OverlayFileSystem({ lower, upper }).fuse!;
  await assert.rejects(fs.create!(fs.root, bytes("file"), { flag: "w", expected: null }), { code: "EEXIST" });
  assert.deepEqual(await upper.readdir("/"), []);
  assert.equal(text(await readFuseFile(fs, "/file")), "original");
  await fs.destroy();
});

test("overlay removal accepts a retained revision after its lookup is forgotten", async () => {
  const lower = new MemoryFileSystem(); await lower.writeFile("/file", bytes("old"));
  const fs = new OverlayFileSystem({ lower, upper: new MemoryFileSystem() }).fuse!;
  const observed = await statFusePath(fs, "/file");
  await removeFusePath(fs, "/file", { expected: observed.revision! });
  await assert.rejects(readFuseFile(fs, "/file"), { code: "ENOENT" });
  assert.equal(text(await lower.readFile("/file")), "old");
  await fs.destroy();
});

test("overlay publication cleanup retains authority after forgetting its entry", async () => {
  const lower = new MemoryFileSystem(); await lower.writeFile("/file", bytes("old"));
  const fs = new OverlayFileSystem({ lower, upper: new MemoryFileSystem() }).fuse!;
  const original = await fs.lookup(fs.root, bytes("file"));
  const published = await fs.publish!(fs.root, bytes("file"), (async function* () { yield bytes("new"); })(),
    { expected: original.attr.revision!, ownCleanup: true });
  await fs.forget(original.ino, 1); await fs.forget(published.ino, 1);
  await published.cleanup!.remove();
  await assert.rejects(readFuseFile(fs, "/file"), { code: "ENOENT" });
  assert.equal(text(await lower.readFile("/file")), "old");
  await fs.destroy();
});

test("overlay publication permits producer scratch operations without releasing destination guards", async () => {
  const fs = new OverlayFileSystem({ lower: new MemoryFileSystem(), upper: new MemoryFileSystem() }).fuse!;
  const published = await fs.publish!(fs.root, bytes("file"), (async function* () {
    const scratch = await fs.createAnonymous!(fs.root, 0o600);
    await fs.write!(scratch.ino, scratch.fh, 0n, bytes("new"));
    yield await fs.read(scratch.ino, scratch.fh, 0n, 3);
    await fs.release(scratch.ino, scratch.fh); await fs.forget(scratch.ino, 1);
  })(), { expected: null });
  assert.equal(text(await readFuseFile(fs, "/file")), "new");
  await fs.forget(published.ino, 1); await fs.destroy();
}, 1000);

for (const sourceLayer of ["upper", "lower"] as const) for (const backupLayer of ["upper", "lower", "missing"] as const)
test(`overlay publication backs up ${sourceLayer} source over ${backupLayer} destination`, async () => {
  const lower = new MemoryFileSystem(), upper = new MemoryFileSystem();
  await (sourceLayer === "upper" ? upper : lower).writeFile("/file", bytes("old"));
  if (backupLayer !== "missing") await (backupLayer === "upper" ? upper : lower).writeFile("/backup", bytes("prior"));
  const fs = new OverlayFileSystem({ lower, upper }).fuse!;
  const original = await fs.lookup(fs.root, bytes("file"));
  const backup = backupLayer === "missing" ? undefined : await fs.lookup(fs.root, bytes("backup"));
  await fs.publish!(fs.root, bytes("file"), (async function* () { yield bytes("new"); })(),
    { expected: original.attr.revision!, backup: { parent: fs.root, name: bytes("backup"), expected: backup?.attr.revision ?? null } });
  assert.equal(text(await readFuseFile(fs, "/file")), "new");
  assert.equal(text(await readFuseFile(fs, "/backup")), "old");
  if (sourceLayer === "lower") assert.equal(text(await lower.readFile("/file")), "old");
  if (backupLayer === "lower") assert.equal(text(await lower.readFile("/backup")), "prior");
  await fs.destroy();
});

for (const sourceLayer of ["upper", "lower"] as const) test(`overlay backup snapshots ${sourceLayer} bytes independently of retained writers`, async () => {
  const lower = new MemoryFileSystem(), upper = new MemoryFileSystem();
  const backing = sourceLayer === "upper" ? upper : lower;
  await backing.writeFile("/file", bytes("old"));
  await upper.writeFile("/backup", bytes("prior"));
  const fs = new OverlayFileSystem({ lower, upper }).fuse!;
  const original = await fs.lookup(fs.root, bytes("file"));
  const reader = await fs.open(original.ino);
  const backingWriter = await openFuseFile(backing.fuse!, "/file", { flag: "a", access: "readwrite" });
  const previousBackup = await fs.lookup(fs.root, bytes("backup"));
  const backupWriter = await fs.open(previousBackup.ino, { access: "readwrite" });
  try {
    const published = await fs.publish!(fs.root, bytes("file"), (async function* () { yield bytes("new"); })(),
      { expected: original.attr.revision!, backup: { parent: fs.root, name: bytes("backup"), expected: previousBackup.attr.revision! } });
    const backup = await fs.lookup(fs.root, bytes("backup"));
    assert.notEqual(backup.ino, original.ino);
    assert.notEqual(backup.ino, previousBackup.ino);
    assert.equal((await fs.getattr(original.ino)).nlink, 0n);
    await backing.fuse!.write!(backingWriter.ino, backingWriter.fh, 0n, bytes("edit"));
    await fs.write!(previousBackup.ino, backupWriter, 0n, bytes("other"));
    assert.equal(text(await fs.read(original.ino, reader, 0n, 8)), "edit");
    assert.equal(text(await readFuseFile(fs, "/backup")), "old");
    assert.equal(text(await readFuseFile(fs, "/file")), "new");
    await fs.forget(backup.ino, 1); await fs.forget(published.ino, 1);
  } finally { await backingWriter.release(); await fs.destroy(); }
});

for (const sourceLayer of ["upper", "lower"] as const) test(`overlay retains writable ${sourceLayer} handles on a detached replacement inode`, async () => {
  const lower = new MemoryFileSystem(), upper = new MemoryFileSystem();
  await (sourceLayer === "upper" ? upper : lower).writeFile("/file", bytes("old"));
  const fs = new OverlayFileSystem({ lower, upper }).fuse!;
  const original = await fs.lookup(fs.root, bytes("file"));
  const writer = await fs.open(original.ino, { access: "readwrite" });
  try {
    const expected = (await fs.getattr(original.ino, writer)).revision!;
    await fs.publish!(fs.root, bytes("file"), (async function* () { yield bytes("new"); })(),
      { expected, backup: { parent: fs.root, name: bytes("backup"), expected: null } });
    assert.equal((await fs.getattr(original.ino, writer)).nlink, 0n);
    await fs.write!(original.ino, writer, 0n, bytes("edit"));
    assert.equal(text(await fs.read(original.ino, writer, 0n, 8)), "edit");
    assert.equal(text(await readFuseFile(fs, "/backup")), "old");
    assert.equal(text(await readFuseFile(fs, "/file")), "new");
  } finally { await fs.destroy(); }
});

for (const changed of ["file", "backup"] as const) test(`overlay backup publication rejects ${changed} changed by its producer and retires copy-up`, async () => {
  const lower = new MemoryFileSystem(), upper = new MemoryFileSystem();
  await lower.writeFile("/file", bytes("old")); await lower.writeFile("/backup", bytes("prior"));
  const fs = new OverlayFileSystem({ lower, upper }).fuse!;
  const original = await fs.lookup(fs.root, bytes("file")), backup = await fs.lookup(fs.root, bytes("backup"));
  await assert.rejects(fs.publish!(fs.root, bytes("file"), (async function* () {
    await lower.writeFile('/' + changed, bytes("outsider")); yield bytes("new");
  })(), { expected: original.attr.revision!, backup: { parent: fs.root, name: bytes("backup"), expected: backup.attr.revision! } }), { code: "EAGAIN" });
  assert.deepEqual(await upper.readdir("/"), []);
  assert.equal(text(await readFuseFile(fs, "/file")), changed === "file" ? "outsider" : "old");
  assert.equal(text(await readFuseFile(fs, "/backup")), changed === "backup" ? "outsider" : "prior");
  await fs.destroy();
});

for (const sourceLayer of ["upper", "lower"] as const) for (const changed of ["file", "backup"] as const)
test(`overlay backup compares retained ${sourceLayer} ${changed} writes before its atomic commit`, async () => {
  const lower = new MemoryFileSystem(), upper = new MemoryFileSystem();
  const backing = sourceLayer === "upper" ? upper : lower;
  await backing.writeFile("/file", bytes("old")); await backing.writeFile("/backup", bytes("prior"));
  const writer = await openFuseFile(backing.fuse!, "/" + changed, { flag: "a", access: "readwrite" });
  const fs = new OverlayFileSystem({ lower, upper }).fuse!;
  const original = await fs.lookup(fs.root, bytes("file")), backup = await fs.lookup(fs.root, bytes("backup"));
  try {
    await assert.rejects(fs.publish!(fs.root, bytes("file"), (async function* () {
      yield bytes("new");
      await backing.fuse!.write!(writer.ino, writer.fh, 0n, bytes("outsider"));
    })(), { expected: original.attr.revision!, backup: { parent: fs.root, name: bytes("backup"), expected: backup.attr.revision! } }), { code: "EAGAIN" });
    assert.equal(text(await readFuseFile(fs, "/file")), changed === "file" ? "outsider" : "old");
    assert.equal(text(await readFuseFile(fs, "/backup")), changed === "backup" ? "outsider" : "prior");
    if (sourceLayer === "lower") assert.deepEqual(await upper.readdir("/"), []);
  } finally { await writer.release(); await fs.destroy(); }
});

for (const missing of ["inspection", "backup"] as const) test(`overlay refuses unsupported ${missing} before backup publication consumes its producer`, async () => {
  const lower = new MemoryFileSystem(), upper = new MemoryFileSystem();
  await lower.writeFile("/file", bytes("old")); await lower.writeFile("/backup", bytes("prior"));
  if (missing === "inspection") Object.defineProperty(lower, "fuse", { value: { ...lower.fuse! } });
  else {
    const core = upper.fuse!, publish = core.publish!;
    core.publish = (parent, name, source, options) => {
      if (options.backup) throw new FsError("ENOTSUP");
      return publish(parent, name, source, options);
    };
  }
  const fs = new OverlayFileSystem({ lower, upper }).fuse!;
  const original = await fs.lookup(fs.root, bytes("file")), backup = await fs.lookup(fs.root, bytes("backup"));
  let consumed = false;
  try {
    await assert.rejects(fs.publish!(fs.root, bytes("file"), (async function* () { consumed = true; yield bytes("new"); })(),
      { expected: original.attr.revision!, backup: { parent: fs.root, name: bytes("backup"), expected: backup.attr.revision! } }), { code: "ENOTSUP" });
    assert.equal(consumed, false);
    assert.equal(text(await readFuseFile(fs, "/file")), "old");
    assert.equal(text(await readFuseFile(fs, "/backup")), "prior");
    assert.deepEqual(await upper.readdir("/"), []);
  } finally { await fs.destroy(); }
});

test("overlay owned create follows its writes and refuses a replacement during cleanup", async () => {
  const upper = new MemoryFileSystem(), fs = new OverlayFileSystem({ lower: new MemoryFileSystem(), upper }).fuse!;
  const created = await fs.create!(fs.root, bytes("file"), { flag: "wx", expected: null, ownCleanup: true });
  await fs.write!(created.ino, created.fh, 0n, bytes("owned"));
  await fs.release(created.ino, created.fh); await fs.forget(created.ino, 1);
  await upper.unlink("/file"); await upper.writeFile("/file", bytes("outsider"));
  await assert.rejects(created.cleanup!.remove(), { code: "EAGAIN" });
  assert.equal(text(await readFuseFile(fs, "/file")), "outsider");
  await fs.destroy();
});

test("overlay lower identity-preserving publication retains its token and upper readers acquired by the producer", async () => {
  const lower = new MemoryFileSystem(); await lower.writeFile("/file", bytes("old"));
  const fs = new OverlayFileSystem({ lower, upper: new MemoryFileSystem() }).fuse!;
  const original = await fs.lookup(fs.root, bytes("file"));
  assert.equal(original.attr.preserveIdentityPublication, true);
  let reader: Awaited<ReturnType<typeof fs.open>> | undefined;
  const published = await fs.publish!(fs.root, bytes("file"), (async function* () {
    reader = await fs.open(original.ino); yield bytes("new");
  })(), { expected: original.attr.revision!, preserveIdentity: true });
  assert.equal(published.ino, original.ino);
  assert.equal(text(await fs.read(original.ino, reader!, 0n, 3)), "new");
  assert.equal(text(await lower.readFile("/file")), "old");
  await fs.destroy();
});

for (const blocker of ["reader", "hardlink"] as const) test(`overlay refuses lower identity preservation with a retained ${blocker}`, async () => {
  const lower = new MemoryFileSystem(), upper = new MemoryFileSystem(); await lower.writeFile("/file", bytes("old"));
  if (blocker === "hardlink") await lower.link("/file", "/alias");
  const fs = new OverlayFileSystem({ lower, upper }).fuse!;
  const original = await fs.lookup(fs.root, bytes("file"));
  if (blocker === "reader") await fs.open(original.ino);
  assert.equal((await fs.getattr(original.ino)).preserveIdentityPublication, false);
  let consumed = false;
  await assert.rejects(fs.publish!(fs.root, bytes("file"), (async function* () { consumed = true; yield bytes("new"); })(),
    { expected: original.attr.revision!, preserveIdentity: true }), { code: "ENOTSUP" });
  assert.equal(consumed, false); assert.deepEqual(await upper.readdir("/"), []);
  await fs.destroy();
});

test("overlay failed backup copy-up preserves an upper replacement made by the producer", async () => {
  const lower = new MemoryFileSystem(), upper = new MemoryFileSystem(); await lower.writeFile("/file", bytes("old"));
  const fs = new OverlayFileSystem({ lower, upper }).fuse!, original = await fs.lookup(fs.root, bytes("file"));
  const failure = new Error("producer failed");
  await assert.rejects(fs.publish!(fs.root, bytes("file"), (async function* () {
    yield bytes("uncommitted");
    await upper.unlink("/file"); await upper.writeFile("/file", bytes("outsider")); throw failure;
  })(), { expected: original.attr.revision!, backup: { parent: fs.root, name: bytes("backup"), expected: null } }), error => error === failure);
  assert.equal(text(await readFuseFile(fs, "/file")), "outsider");
  await assert.rejects(readFuseFile(fs, "/backup"), { code: "ENOENT" });
  await fs.destroy();
});

test("overlay reader acquisition waits for an identity-preserving copy-up before opening", async () => {
  const lower = new MemoryFileSystem(), upper = new MemoryFileSystem(); await lower.writeFile("/file", bytes("old"));
  const upperCore = upper.fuse!, publish = upperCore.publish!.bind(upperCore);
  let copied!: () => void, resume!: () => void;
  const entered = new Promise<void>(resolve => { copied = resolve; }), gate = new Promise<void>(resolve => { resume = resolve; });
  upperCore.publish = async (...args) => {
    const result = await publish(...args);
    if (args[3].ownCleanup) { copied(); await gate; }
    return result;
  };
  const fs = new OverlayFileSystem({ lower, upper }).fuse!, original = await fs.lookup(fs.root, bytes("file"));
  let reader: ReturnType<typeof fs.open> | undefined = undefined;
  const writing = fs.publish!(fs.root, bytes("file"), (async function* () { await reader; yield bytes("new"); })(),
    { expected: original.attr.revision!, preserveIdentity: true });
  await entered;
  reader = fs.open(original.ino);
  resume(); await writing;
  assert.equal(text(await fs.read(original.ino, await reader, 0n, 3)), "new");
  await fs.destroy();
}, 1000);

for (const changed of ["file", "backup"] as const) test(`overlay publication cannot resurrect a lower ${changed} removed by its producer`, async () => {
  const lower = new MemoryFileSystem(), upper = new MemoryFileSystem();
  await lower.writeFile("/file", bytes("old"));
  await lower.writeFile("/backup", bytes("prior"));
  const fs = new OverlayFileSystem({ lower, upper }).fuse!;
  const original = await fs.lookup(fs.root, bytes("file")), backup = await fs.lookup(fs.root, bytes("backup"));
  try {
    await assert.rejects(fs.publish!(fs.root, bytes("file"), (async function* () {
      await fs.unlink!(fs.root, bytes(changed));
      yield bytes("new");
    })(), { expected: original.attr.revision!, ...(changed === "backup" ? {
      backup: { parent: fs.root, name: bytes("backup"), expected: backup.attr.revision! },
    } : {}) }), { code: "EAGAIN" });
    await assert.rejects(readFuseFile(fs, "/" + changed), { code: "ENOENT" });
    assert.equal(text(await readFuseFile(fs, changed === "file" ? "/backup" : "/file")), changed === "file" ? "prior" : "old");
    assert.deepEqual(await upper.readdir("/"), []);
    assert.equal(text(await lower.readFile("/file")), "old");
    assert.equal(text(await lower.readFile("/backup")), "prior");
  } finally { await fs.destroy(); }
});

test("overlay publication preserves a concurrent lower removal while its producer is suspended", async () => {
  const lower = new MemoryFileSystem(), upper = new MemoryFileSystem();
  await lower.writeFile("/file", bytes("old"));
  const fs = new OverlayFileSystem({ lower, upper }).fuse!, original = await fs.lookup(fs.root, bytes("file"));
  let enter!: () => void, resume!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; }), held = new Promise<void>(resolve => { resume = resolve; });
  const publishing = fs.publish!(fs.root, bytes("file"), (async function* () {
    enter(); await held; yield bytes("new");
  })(), { expected: original.attr.revision! });
  const rejected = assert.rejects(publishing, { code: "EAGAIN" });
  await entered;
  try { await fs.unlink!(fs.root, bytes("file")); } finally { resume(); }
  try {
    await rejected;
    await assert.rejects(readFuseFile(fs, "/file"), { code: "ENOENT" });
    assert.deepEqual(await upper.readdir("/"), []);
  } finally { await fs.destroy(); }
}, 1000);

for (const changed of ["file", "backup", "missing"] as const) for (const visibility of ["hidden", "opaque"] as const)
test(`overlay publication rejects ${visibility} ${changed} target at commit`, async () => {
  const lower = new MemoryFileSystem(), upper = new MemoryFileSystem();
  await lower.mkdir("/dir");
  await lower.writeFile("/dir/file", bytes("old"));
  await lower.writeFile("/dir/backup", bytes("prior"));
  const state = { whiteouts: new Set<string>(), opaque: new Set<string>(), hidden: new Set<string>(), maxBufferBytes: Infinity,
    mutate: async <T>(_options: unknown, action: () => Promise<T>): Promise<T> => action(),
  };
  const fs = createOverlayFuseFileSystem(upper.fuse!, lower.fuse!, state);
  const parent = await fs.lookup(fs.root, bytes("dir"));
  const original = await fs.lookup(parent.ino, bytes("file")), backup = await fs.lookup(parent.ino, bytes("backup"));
  try {
    await assert.rejects(fs.publish!(parent.ino, bytes(changed === "missing" ? "missing" : "file"), (async function* () {
      state[visibility].add(visibility === "opaque" ? "/dir" : "/dir/" + changed);
      yield bytes("new");
    })(), { expected: changed === "missing" ? null : original.attr.revision!, ...(changed === "backup" ? {
      backup: { parent: parent.ino, name: bytes("backup"), expected: backup.attr.revision! },
    } : {}) }), { code: "EAGAIN" });
    assert.deepEqual(await upper.readdir("/dir"), []);
    assert.equal(text(await lower.readFile("/dir/file")), "old");
    assert.equal(text(await lower.readFile("/dir/backup")), "prior");
  } finally { await fs.destroy(); }
});

for (const writeOperation of ["write", "append"] as const) for (const existing of [false, true]) {
  test(`overlay refuses missing ${writeOperation} before copy-up or creation, existing ${existing}`, async () => {
    const lower = new MemoryFileSystem(), upper = new MemoryFileSystem();
    if (existing) await lower.writeFile("/file", bytes("original"));
    const native = { ...upper.fuse! };
    delete native[writeOperation];
    Object.defineProperty(upper, "fuse", { value: native });
    const fs = new OverlayFileSystem({ lower, upper }).fuse!;
    try {
      await assert.rejects(openFuseFile(fs, "/file", { flag: writeOperation === "append" ? "a" : "w", writeOperation }), { code: "ENOTSUP" });
      await assert.rejects(upper.stat("/file"), { code: "ENOENT" });
      if (existing) assert.equal(text(await lower.readFile("/file")), "original");
      else await assert.rejects(lower.stat("/file"), { code: "ENOENT" });
    } finally { await fs.destroy(); }
  });
}

test("overlay refuses invalid requested payload operations before copy-up", async () => {
  const lower = new MemoryFileSystem(), upper = new MemoryFileSystem();
  await lower.writeFile("/file", bytes("original"));
  const fs = new OverlayFileSystem({ lower, upper }).fuse!;
  const entry = await fs.lookup(fs.root, bytes("file"));
  try {
    await assert.rejects(async () => fs.open(entry.ino, { access: "write", writeOperation: "destroy" as never }), { code: "EINVAL" });
    await assert.rejects(async () => fs.create!(fs.root, bytes("new"), { flag: "w", writeOperation: "destroy" as never }), { code: "EINVAL" });
    await assert.rejects(upper.stat("/file"), { code: "ENOENT" });
    await assert.rejects(upper.stat("/new"), { code: "ENOENT" });
    assert.equal(text(await lower.readFile("/file")), "original");
  } finally { await fs.forget(entry.ino, 1); await fs.destroy(); }
});
