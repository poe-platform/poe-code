import { execFileSync } from "node:child_process";
import { userInfo } from "node:os";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, writeFile, mkdir, rename, unlink, symlink, link, readdir, chmod, open, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { openRealFuseFileSystem } from "../../src/node/index.ts";
import { readFuseFile } from "../../src/fs/fuse-runtime.ts";
import { removeFusePath } from "../../src/fs/fuse-path-mutations.ts";

const bytes = value => new TextEncoder().encode(value);
const fdDirectory = process.platform === "darwin" ? "/dev/fd" : "/proc/self/fd";

test("native device discovery walks host components once and observes replaced aliases", async context => {
  const f = await fixture(context), outside = await fixture(context);
  await mkdir(join(f.root, "a/b/c/d/e"), { recursive: true });
  await writeFile(join(f.root, "a/b/c/d/e/file"), "content");
  await writeFile(join(outside.root, "secret"), "secret");
  await symlink("a/b/c/d/e", join(f.root, "alias"));
  const core = await f.open();
  const { createDeviceFuseFileSystem } = await import("../../src/fs/devices/fuse.ts");
  const { statFusePath, realpathFusePath } = await import("../../src/fs/fuse-runtime.ts");
  const lookup = core.lookup;
  let lookups = 0;
  core.lookup = (...args) => { lookups++; return lookup(...args); };
  const view = createDeviceFuseFileSystem(core);
  try {
    assert.equal((await statFusePath(view, "/a/b/c/d/e/file")).type, "file");
    assert.equal(lookups, 6);
    assert.equal(await realpathFusePath(view, "/alias/file"), "/a/b/c/d/e/file");
    await rename(join(f.root, "a"), join(f.root, "old"));
    await symlink(outside.root, join(f.root, "a"));
    // Absolute symlinks are interpreted inside the retained native root.
    await assert.rejects(readFuseFile(view, "/a/secret"), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(view, "/old/b/c/d/e/file"), bytes("content"));
  } finally { await view.destroy(); }
});

test("native device discovery rejects path limits and cancellation before further host lookup", async context => {
  const f = await fixture(context);
  await mkdir(join(f.root, "a/b/c"), { recursive: true });
  const core = await f.open();
  const { createDeviceFuseFileSystem } = await import("../../src/fs/devices/fuse.ts");
  const { statFusePath } = await import("../../src/fs/fuse-runtime.ts");
  const lookup = core.lookup, controller = new AbortController();
  let lookups = 0;
  core.lookup = async (...args) => { lookups++; const entry = await lookup(...args); controller.abort(false); return entry; };
  const view = createDeviceFuseFileSystem(core);
  try {
    await assert.rejects(statFusePath(view, "/a/b/c", { pathLimits: { maxPathComponents: 2 } }), { code: "ENAMETOOLONG" });
    assert.equal(lookups, 0);
    await assert.rejects(statFusePath(view, "/a/b/c", { signal: controller.signal }), error => error === false);
    assert.equal(lookups, 1);
  } finally { await view.destroy(); }
});

test("native scoped host storage snapshots writable roots and refuses unsupported ancestor guards", async context => {
  const f = await fixture(context);
  await mkdir(join(f.root, "allowed"));
  await mkdir(join(f.root, "outside"));
  const core = await f.open();
  const { resolveFusePath } = await import("../../src/fs/fuse-runtime.ts");
  const { scopeFuseFileSystem } = await import("../../src/fs/fuse-scoped.ts");
  const { mkdirFusePath } = await import("../../src/fs/fuse-path-mutations.ts");
  const allowed = await resolveFusePath(core, "/allowed");
  const ancestors = allowed.ancestors.map(binding => ({ ...binding, name: binding.name.slice() }));
  const roots = [{ ino: allowed.ino, ancestors }];
  const view = scopeFuseFileSystem(core, () => {}, new AbortController().signal, { writableRoots: roots });
  try {
    roots[0] = { ino: core.root, ancestors: [] };
    ancestors[0].name.fill(0);
    ancestors.length = 0;
    await assert.rejects(mkdirFusePath(view, "/outside/escaped"), { code: "EACCES" });
    roots.length = 0;
    await assert.rejects(mkdirFusePath(view, "/allowed/guarded"), { code: "ENOTSUP" });
    assert.deepEqual(await readdir(join(f.root, "outside")), []);
    assert.deepEqual(await readdir(join(f.root, "allowed")), []);
  } finally { await view.destroy(); await allowed.forget(); }
});

test("native handle operations refuse unsupported atomic ancestry guards before effects", async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "original");
  const core = await f.open();
  const entry = await core.lookup(core.root, bytes("file"));
  const fh = await core.open(entry.ino, { access: "readwrite" });
  const controls = { ancestors: [{ parent: core.root, name: bytes("file"), ino: entry.ino }] };
  try {
    await assert.rejects(core.open(entry.ino, { access: "write", ...controls }), { code: "ENOTSUP" });
    await assert.rejects(core.write(entry.ino, fh, 0n, bytes("new"), controls), { code: "ENOTSUP" });
    await assert.rejects(core.append(entry.ino, fh, bytes("new"), controls), { code: "ENOTSUP" });
    assert.deepEqual(await readFuseFile(core, "/file"), bytes("original"));
  } finally { await core.release(entry.ino, fh); await core.forget(entry.ino, 1); }
});

test("native guarded removal refuses unsupported atomic comparison before mutation", async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "unchanged");
  await mkdir(join(f.root, "directory"));
  const core = await f.open();
  await assert.rejects(core.unlink(core.root, bytes("file"), { expected: {} }), { code: "ENOTSUP" });
  await assert.rejects(core.unlink(core.root, bytes("file"), { returnReceipt: true }), { code: "ENOTSUP" });
  await assert.rejects(core.rmdir(core.root, bytes("directory"), { expected: {} }), { code: "ENOTSUP" });
  await assert.rejects(core.rmdir(core.root, bytes("directory"), { returnReceipt: true }), { code: "ENOTSUP" });
  assert.deepEqual(await readFuseFile(core, "/file"), bytes("unchanged"));
  assert.equal((await stat(join(f.root, "directory"))).isDirectory(), true);
  await core.unlink(core.root, bytes("file"));
  await core.rmdir(core.root, bytes("directory"));
  assert.deepEqual(await readdir(f.root), []);
});

test("native path helpers remove ordinary files and directory trees", async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "old");
  await mkdir(join(f.root, "tree/nested"), { recursive: true });
  await writeFile(join(f.root, "tree/nested/file"), "old");
  const core = await f.open();
  await removeFusePath(core, "/file");
  await removeFusePath(core, "/tree", { recursive: true });
  assert.deepEqual(await readdir(f.root), []);
});

for (const composed of [false, true]) for (const nested of [false, true]) for (const mode of [0o755, 0o555]) {
  test(`native bridge cp populates directory mode ${mode.toString(8)}, composed=${composed}, nested=${nested}`, async context => {
    const f = await fixture(context), native = await f.open();
    const { createNodeFsBridge } = await import('../../src/node/filesystem.ts');
    const { createQuotaFuseFileSystem } = await import('../../src/fs/quota/fuse.ts');
    const { scopeFuseFileSystem } = await import('../../src/fs/fuse-scoped.ts');
    const quota = createQuotaFuseFileSystem(native, { maxBytes: 4096 });
    const scoped = scopeFuseFileSystem(quota, () => {}, new AbortController().signal, { creationMask: 0o077 });
    const bridge = createNodeFsBridge(composed ? scoped : native);
    const directory = nested ? '/source/nested' : '/source';
    try {
      await bridge.mkdir(directory, { recursive: true });
      await bridge.chmod('/source', 0o755);
      await bridge.writeFile(`${directory}/file`, 'payload');
      await bridge.chmod(`${directory}/file`, 0o444);
      await bridge.chmod(directory, mode);
      await bridge.cp('/source', '/parent/destination', { recursive: true });
      for (const root of ['/source', '/parent/destination']) {
        const copied = nested ? `${root}/nested` : root;
        assert.equal(await bridge.readFile(`${copied}/file`, 'utf8'), 'payload');
        assert.equal((await bridge.stat(`${copied}/file`)).mode & 0o7777, 0o444);
        assert.equal((await bridge.stat(copied)).mode & 0o7777, mode);
        assert.equal((await bridge.stat(root)).mode & 0o7777, nested ? 0o755 : mode);
      }
    } finally {
      for (const root of ['/source', '/parent/destination']) {
        await chmod(join(f.root, root), 0o755).catch(error => { if (error.code !== 'ENOENT') throw error; });
        if (nested) await chmod(join(f.root, root, 'nested'), 0o755).catch(error => { if (error.code !== 'ENOENT') throw error; });
      }
      await scoped.destroy();
      await quota.destroy();
    }
  });
}

for (const composed of [false, true]) for (const recursive of [false, true]) {
  test(`native bridge cp preserves old hardlinks and handles, composed=${composed}, recursive=${recursive}`, async context => {
    const f = await fixture(context), native = await f.open();
    const { createNodeFsBridge } = await import("../../src/node/filesystem.ts");
    const { createMountFuseFileSystem } = await import("../../src/fs/mount/fuse.ts");
    const { createQuotaFuseFileSystem } = await import("../../src/fs/quota/fuse.ts");
    const { scopeFuseFileSystem } = await import("../../src/fs/fuse-scoped.ts");
    const { openFuseFile } = await import("../../src/fs/fuse-runtime.ts");
    const mounted = createMountFuseFileSystem([{ path: "/", core: native, readOnly: false }]);
    const quota = createQuotaFuseFileSystem(mounted, { maxBytes: 4096 });
    const scoped = scopeFuseFileSystem(quota, () => {}, new AbortController().signal);
    const core = composed ? scoped : native, bridge = createNodeFsBridge(core);
    context.after(async () => { await scoped.destroy(); await quota.destroy(); await mounted.destroy(); });
    await bridge.mkdir('/source');
    await bridge.mkdir('/destination');
    await bridge.writeFile('/source/file', 'new');
    await bridge.writeFile('/destination/file', 'old');
    await link(join(f.root, 'destination/file'), join(f.root, 'alias'));
    await link(join(f.root, 'destination/file'), join(f.root, 'other-alias'));
    const reader = await openFuseFile(core, '/destination/file', { flag: 'r' });
    try {
      const before = await bridge.stat('/alias');
      assert.equal(before.nlink, 3);
      const source = recursive ? '/source' : '/source/file';
      const destination = recursive ? '/destination' : '/destination/file';
      await bridge.cp(source, destination, { recursive, force: false });
      await assert.rejects(bridge.cp(source, destination, { recursive, force: false, errorOnExist: true }), { code: 'EEXIST' });
      assert.equal(await bridge.readFile('/destination/file', 'utf8'), 'old');
      assert.equal(await bridge.readFile('/alias', 'utf8'), 'old');
      assert.equal((await core.getattr(reader.ino, reader.fh)).nlink, 3n);
      await link(join(f.root, 'source/file'), join(f.root, 'source-alias'));
      for (const force of [false, true]) for (const target of ['/source/file', '/source-alias']) {
        await assert.rejects(bridge.cp('/source/file', target, { force }), { code: 'EINVAL' });
      }
      assert.equal(await bridge.readFile('/source-alias', 'utf8'), 'new');
      assert.equal((await bridge.stat('/source/file')).nlink, 2);
      await bridge.cp(source, destination, { recursive });
      assert.equal(await bridge.readFile('/destination/file', 'utf8'), 'new');
      assert.equal(await bridge.readFile('/alias', 'utf8'), 'old');
      assert.deepEqual(await core.read(reader.ino, reader.fh, 0n, 10), bytes('old'));
      assert.equal((await core.getattr(reader.ino, reader.fh)).nlink, 2n);
      assert.equal((await bridge.stat('/alias')).nlink, 2);
      assert.equal((await bridge.stat('/alias')).ino, before.ino);
      assert.equal((await bridge.stat('/destination/file')).nlink, 1);
      assert.notEqual((await bridge.stat('/destination/file')).ino, before.ino);
      await bridge.copyFile('/source/file', '/alias');
      assert.equal(await bridge.readFile('/other-alias', 'utf8'), 'new');
      assert.deepEqual(await core.read(reader.ino, reader.fh, 0n, 10), bytes('new'));
      assert.equal((await core.getattr(reader.ino, reader.fh)).nlink, 2n);
      assert.equal((await bridge.stat('/alias')).ino, before.ino);
    } finally { await reader.release(); }
  });
}

test('native bridge cp creates in the retained parent after its pathname is replaced', async context => {
  const f = await fixture(context), core = await f.open();
  const { createNodeFsBridge } = await import('../../src/node/filesystem.ts');
  const seed = createNodeFsBridge(core);
  await seed.mkdir('/directory');
  await seed.writeFile('/source', 'new');
  await seed.writeFile('/directory/file', 'old');
  const bridge = createNodeFsBridge({ ...core, async unlink(parent, name, options) {
    assert.equal(options?.expected, undefined);
    await core.unlink(parent, name, options);
    await seed.rename('/directory', '/retained');
    await seed.mkdir('/directory');
    await seed.writeFile('/directory/file', 'unrelated');
  } });
  await bridge.cp('/source', '/directory/file');
  assert.equal(await seed.readFile('/retained/file', 'utf8'), 'new');
  assert.equal(await seed.readFile('/directory/file', 'utf8'), 'unrelated');
});

test("native Shell removes ordinary files and directories without requiring conditional mutation", async context => {
  const f = await fixture(context);
  const { Shell } = await import("../../../safe-bash/src/shell/shell.ts");
  const { filesystemCommands } = await import("../../../safe-bash/src/commands/filesystem.ts");
  const shell = new Shell({ fs: await f.open() });
  for (const command of filesystemCommands()) shell.commands.register(command);
  context.after(() => shell.dispose());
  for (const command of ["rm file", "rm -f file", "rm -r file", "rm -r folder", "rm -rf folder", "rm -ri folder", "rm -d empty"]) {
    await writeFile(join(f.root, "file"), "old");
    await mkdir(join(f.root, "folder"), { recursive: true });
    await writeFile(join(f.root, "folder/child"), "old");
    await mkdir(join(f.root, "empty"), { recursive: true });
    const result = await shell.exec(command, { stdin: "y\ny\ny\n" });
    assert.equal(result.exitCode, 0, `${command}: ${result.stderr}`);
    await assert.rejects(stat(join(f.root, command.split(" ").at(-1))), { code: "ENOENT" });
  }
});

test("native Shell searches CDPATH through retained host directories", async context => {
  const f = await fixture(context);
  await mkdir(join(f.root, "work"));
  await mkdir(join(f.root, "one/target"), { recursive: true });
  const { Shell } = await import("../../../safe-bash/src/shell/shell.ts");
  const { basicCommands } = await import("../../../safe-bash/src/commands/basic.ts");
  const shell = new Shell({ fs: await f.open(), cwd: "/work" });
  for (const command of basicCommands()) shell.commands.register(command);
  context.after(() => shell.dispose());
  const result = await shell.exec("CDPATH=/absent:/one; cd target; pwd");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "/one/target\n/one/target\n");
  assert.equal(result.stderr, "");
});

test("native Shell bounds read requests for huge head and cmp limits and streamed redirection", async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "inside\n");
  await writeFile(join(f.root, "equal"), "inside\n");
  const core = await f.open(), requests = [], read = core.read;
  core.read = (...args) => { requests.push(args[3]); return read(...args); };
  const { Shell } = await import("../../../safe-bash/src/shell/shell.ts");
  const { createStandardCommandsWithGrep } = await import("../../../safe-bash/src/commands/standard.ts");
  const shell = new Shell({ fs: core });
  for (const command of createStandardCommandsWithGrep({}, [])) shell.commands.register(command);
  context.after(() => shell.dispose());
  for (const [command, maximum, output] of [
    ["head -c 9007199254740991 /file", 65536, "inside\n"],
    ["cmp -n 9007199254740991 /file /equal", 4096, ""],
    ["cat /file > /target", 65536, ""],
  ]) {
    requests.length = 0;
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, output);
    assert.ok(requests.length > 0);
    assert.ok(requests.every(size => size <= maximum));
  }
  assert.deepEqual(await readFuseFile(core, "/target"), bytes("inside\n"));
});

test("native Shell refuses ZIP exact revision reads and unsupported conditional publication", async context => {
  const f = await fixture(context);
  const { settings } = await import("../../../safe-bash-io-engine/src/commands/archive/internal.ts");
  const { makeZipEntry, writeZipArchive } = await import("../../../safe-bash-zip-engine/src/zip-format.ts");
  const signal = new AbortController().signal, limits = settings({});
  const entry = await makeZipEntry("file", bytes("inside\n"), {
    modified: new Date(1_700_000_000_000), mode: 0o100640, directory: false, symlink: false,
  }, limits, signal);
  const archive = await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal);
  await writeFile(join(f.root, "archive.zip"), archive);
  await writeFile(join(f.root, "file"), "original\n");
  await mkdir(join(f.root, "out"));
  const core = await f.open();
  const { Shell } = await import("../../../safe-bash/src/shell/shell.ts");
  const { archiveCommands } = await import("../../../safe-bash/src/commands/archive/index.ts");
  const shell = new Shell({ fs: core }).use(archiveCommands());
  context.after(() => shell.dispose());
  const read = await shell.exec("unzip -p /archive.zip file");
  assert.equal(read.exitCode, 2);
  assert.equal(read.stdout, "");
  assert.equal(read.stderr, "unzip: ENOTSUP: native filesystem cannot compare exact revisions\n");
  assert.deepEqual((await readdir(f.root)).sort(), ["archive.zip", "file", "out"]);
  assert.deepEqual(await readdir(join(f.root, "out")), []);
  assert.deepEqual(await readFuseFile(core, "/archive.zip"), archive);
  assert.deepEqual(await readFuseFile(core, "/file"), bytes("original\n"));
  for (const command of ["zip /new.zip /file", "zip /archive.zip /file", "unzip /archive.zip -d /out"]) {
    const result = await shell.exec(command);
    assert.notEqual(result.exitCode, 0, command);
    assert.match(result.stderr, /ENOTSUP|not supported|unavailable|requires atomic (?:inode|file) publication/i);
    assert.deepEqual((await readdir(f.root)).sort(), ["archive.zip", "file", "out"]);
    assert.deepEqual(await readdir(join(f.root, "out")), []);
    assert.deepEqual(await readFuseFile(core, "/archive.zip"), archive);
    assert.deepEqual(await readFuseFile(core, "/file"), bytes("original\n"));
  }
  const { createMemoryFuseFileSystem } = await import("../../src/fs/memory/index.ts");
  const { writeFuseFile } = await import("../../src/runtime-core.ts");
  const memory = createMemoryFuseFileSystem();
  const memoryShell = new Shell({ fs: memory }).use(archiveCommands());
  context.after(() => memoryShell.dispose());
  await writeFuseFile(memory, "/archive.zip", archive);
  const memoryRead = await memoryShell.exec("unzip -p /archive.zip file");
  assert.equal(memoryRead.exitCode, 0, memoryRead.stderr);
  assert.equal(memoryRead.stdout, "inside\n");
  assert.equal(memoryRead.stderr, "");
});

test("native Shell tar reads archives and refuses extraction before filesystem effects", async context => {
  const f = await fixture(context);
  const { archive, member } = await import("../../../safe-bash/tests/commands/archive/helpers.ts");
  const contents = archive(member("nested/", new Uint8Array(), "5"), member("nested/file", bytes("payload")));
  await writeFile(join(f.root, "archive.tar"), contents);
  await mkdir(join(f.root, "out"));
  const core = await f.open();
  const { Shell } = await import("../../../safe-bash/src/shell/shell.ts");
  const { createTarCommand } = await import("../../../safe-bash-command-tar/src/index.ts");
  const shell = new Shell({ fs: core });
  shell.commands.register(createTarCommand());
  context.after(() => shell.dispose());
  const read = await shell.exec("tar -xOf /archive.tar nested/file");
  assert.equal(read.exitCode, 0, read.stderr);
  assert.equal(read.stdout, "payload");
  const extracted = await shell.exec("tar -xf /archive.tar -C /out");
  assert.equal(extracted.exitCode, 2);
  assert.match(extracted.stderr, /atomic.*publication|ENOTSUP/);
  assert.deepEqual(await readdir(join(f.root, "out")), []);
  assert.deepEqual(Buffer.from(await readFuseFile(core, "/archive.tar")), contents);
});

test("native Shell curl streams output inside its root and cannot follow host escape links", async context => {
  const f = await fixture(context), outside = await fixture(context);
  await writeFile(join(outside.root, "secret"), "untouched");
  await symlink(outside.root, join(f.root, "escape"));
  const core = await f.open();
  const { Shell } = await import("../../../safe-bash/src/shell/shell.ts");
  const { networkCommands } = await import("../../../safe-bash/src/commands/network/index.ts");
  let disposed = 0, chunks = 0;
  const shell = new Shell({ fs: core }).use(networkCommands({
    authorize: () => true,
    transport: async () => ({ status: 200, statusText: "OK", headers: [],
      body: (async function* () { chunks++; yield bytes("streamed "); chunks++; yield bytes("payload"); })(),
      async dispose() { disposed++; },
    }),
  }));
  context.after(() => shell.dispose());
  const result = await shell.exec("curl -s -o /output https://example.test/file");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(chunks, 2);
  assert.equal(disposed, 1);
  assert.deepEqual(await readFuseFile(core, "/output"), bytes("streamed payload"));
  const escaped = await shell.exec("curl -s -o /escape/secret https://example.test/file");
  assert.notEqual(escaped.exitCode, 0);
  assert.deepEqual(await readFuseFile(await outside.open(), "/secret"), bytes("untouched"));
  assert.deepEqual((await readdir(f.root)).sort(), ["escape", "output"]);
});

async function fixture(context) {
  const root = await mkdtemp(join(process.cwd(), ".fuse-real-test-"));
  let core;
  context.after(async () => { try { await core?.destroy(); } finally { await rm(root, { recursive: true, force: true }); } });
  return { root, async open() { return core = await openRealFuseFileSystem(root); } };
}

test("native anonymous scratch remains private and survives retained parent replacement", async context => {
  const f = await fixture(context);
  await mkdir(join(f.root, "scratch"));
  const core = await f.open();
  const parent = await core.lookup(core.root, bytes("scratch"));
  assert.equal(parent.attr.anonymousFiles, process.platform === "linux" ? undefined : false);
  if (process.platform !== "linux") {
    await assert.rejects(core.createAnonymous(parent.ino, 0o600), { code: "ENOTSUP" });
    return;
  }
  await rename(join(f.root, "scratch"), join(f.root, "old"));
  await mkdir(join(f.root, "scratch"));
  const before = (await readdir(fdDirectory)).length;
  const file = await core.createAnonymous(parent.ino, 0o600);
  assert.equal(file.attr.nlink, 0n);
  assert.equal(file.attr.mode & 0o777, 0o600);
  await core.write(file.ino, file.fh, 0n, bytes("private"));
  assert.deepEqual(await readdir(join(f.root, "scratch")), []);
  assert.deepEqual(await readdir(join(f.root, "old")), []);
  await core.forget(file.ino, 1);
  assert.deepEqual(await core.read(file.ino, file.fh, 0n, 20), bytes("private"));
  await core.release(file.ino, file.fh);
  await assert.rejects(core.getattr(file.ino), { code: "EBADF" });
  assert.equal((await readdir(fdDirectory)).length, before);
});

test("native directory identity survives an ancestor replacement", async context => {
  const f = await fixture(context);
  await mkdir(join(f.root, "parent"));
  await writeFile(join(f.root, "parent/file"), "original");
  const core = await f.open();
  const parent = await core.lookup(core.root, bytes("parent"));
  await rename(join(f.root, "parent"), join(f.root, "old"));
  await mkdir(join(f.root, "parent"));
  await writeFile(join(f.root, "parent/file"), "replacement");
  const file = await core.lookup(parent.ino, bytes("file"));
  const fh = await core.open(file.ino);
  await core.forget(parent.ino, 1);
  await core.forget(file.ino, 1);
  assert.deepEqual(await core.read(file.ino, fh, 0n, 100), bytes("original"));
  await core.release(file.ino, fh);
});

test("native lookup pins files and symlinks across replacement and unlink", async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "original");
  await link(join(f.root, "file"), join(f.root, "alias"));
  await symlink("file", join(f.root, "pointer"));
  const core = await f.open();
  const file = await core.lookup(core.root, bytes("file"));
  const alias = await core.lookup(core.root, bytes("alias"));
  assert.equal(file.ino, alias.ino);
  const pointer = await core.lookup(core.root, bytes("pointer"));
  await unlink(join(f.root, "file"));
  await unlink(join(f.root, "alias"));
  await writeFile(join(f.root, "file"), "replacement");
  await unlink(join(f.root, "pointer"));
  await symlink("replacement", join(f.root, "pointer"));
  assert.deepEqual(await core.readlink(pointer.ino), bytes("file"));
  await assert.rejects(core.open(pointer.ino), { code: "ELOOP" });
  const fh = await core.open(file.ino);
  assert.deepEqual(await core.read(file.ino, fh, 0n, 100), bytes("original"));
  assert.equal((await core.getattr(file.ino, fh)).nlink, 0n);
  await core.forget(file.ino, 2);
  await core.forget(pointer.ino, 1);
  await core.release(file.ino, fh);
  await core.release(file.ino, fh);
  await assert.rejects(core.read(file.ino, fh, 0n, 1), { code: "EBADF" });
  assert.deepEqual(await readFuseFile(core, "/file"), bytes("replacement"));
});

test("native lookup owns raw names and rejects stale or foreign authority", async context => {
  const f = await fixture(context);
  const name = process.platform === "darwin" ? Buffer.from("owned") : Buffer.from([0xff, 0x61]);
  await writeFile(Buffer.concat([Buffer.from(f.root + "/"), name]), "raw");
  const core = await f.open();
  const acquired = core.lookup(core.root, name);
  name.fill(120);
  const entry = await acquired;
  const fh = await core.open(entry.ino);
  assert.deepEqual(await core.read(entry.ino, fh, 0n, 3), bytes("raw"));
  for (const input of [new Uint8Array(), bytes("."), bytes(".."), bytes("a/b"), Uint8Array.of(0)])
    await assert.rejects(core.lookup(core.root, input), { code: "EINVAL" });
  await assert.rejects(core.getattr({}), { code: "EBADF" });
  await assert.rejects(core.read(entry.ino, {}, 0n, 1), { code: "EBADF" });
  await assert.rejects(core.read(entry.ino, fh, -1n, 1), { code: "EINVAL" });
  await core.release(entry.ino, fh);
  await core.forget(entry.ino, 1);
  await assert.rejects(core.getattr(entry.ino), { code: "EBADF" });
});

test("closing repeated native roots drains all retained descriptors", async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "native");
  const initial = (await readdir(fdDirectory)).length;
  for (let index = 0; index < 30; index++) {
    const core = await openRealFuseFileSystem(f.root);
    const entry = await core.lookup(core.root, bytes("file"));
    await core.open(entry.ino);
    const close = core.destroy();
    assert.equal(core.destroy(), close);
    await close;
    await assert.rejects(core.getattr(core.root), { code: "EBADF" });
  }
  assert.equal((await readdir(fdDirectory)).length, initial);
});

for (const operation of ["realRoot", "realLookup", "realOpen"]) {
  test(`native cancellation after ${operation} acquisition closes the late descriptor`, async context => {
    const f = await fixture(context);
    await writeFile(join(f.root, "file"), "native");
    const { loadBinding } = await import("../../dist/native/fs-seek/loader.mjs");
    const binding = await loadBinding();
    const core = operation === "realRoot" ? undefined : await f.open();
    const entry = operation === "realOpen" ? await core.lookup(core.root, bytes("file")) : undefined;
    const original = binding[operation];
    const controller = new AbortController();
    binding[operation] = async (...args) => { const value = await original(...args); controller.abort(false); return value; };
    context.after(() => { binding[operation] = original; });
    const before = (await readdir(fdDirectory)).length;
    const work = operation === "realRoot" ? openRealFuseFileSystem(f.root, { signal: controller.signal })
      : operation === "realLookup" ? core.lookup(core.root, bytes("file"), { signal: controller.signal })
      : core.open(entry.ino, { signal: controller.signal });
    await assert.rejects(work, error => error === false);
    assert.equal((await readdir(fdDirectory)).length, before);
    if (entry) await core.forget(entry.ino, 1);
  });
}

test("native reads reuse owned bytes and remain independent after descriptor cleanup", async context => {
  const f = await fixture(context), content = Buffer.alloc(65536, 97);
  await writeFile(join(f.root, "file"), content);
  const core = await f.open(), entry = await core.lookup(core.root, bytes("file"));
  const fh = await core.open(entry.ino);
  const { loadBinding } = await import("../../dist/native/fs-seek/loader.mjs");
  const binding = await loadBinding(), original = binding.realRead;
  let native;
  context.mock.method(binding, "realRead", async (...args) => {
    const result = await original(...args);
    native = result.bytes;
    return result;
  });
  let first;
  for (let index = 0; index < 64; index++) {
    const result = await core.read(entry.ino, fh, 0n, content.length);
    assert.equal(Object.getPrototypeOf(result), Uint8Array.prototype);
    assert.ok(result.buffer === native.buffer, "read must reuse the native result's owned storage");
    assert.equal(result.byteOffset, native.byteOffset);
    assert.equal(result.byteLength, content.length);
    assert.equal(result[0], 97);
    assert.equal(result.at(-1), 97);
    first ??= result;
    result[0] = 23;
  }
  assert.deepEqual(await core.read(entry.ino, fh, 65533n, 65536), bytes("aaa"));
  assert.deepEqual(await core.read(entry.ino, fh, 65536n, 65536), new Uint8Array());
  assert.deepEqual(await core.read(entry.ino, fh, 0n, 0), new Uint8Array());
  await core.release(entry.ino, fh);
  await core.forget(entry.ino, 1);
  assert.deepEqual(await readFuseFile(core, "/file"), new Uint8Array(content));
  await core.destroy();
  assert.equal(first[0], 23);
  assert.equal(first.at(-1), 97);
});

test("native destroy drains an admitted read before retiring its descriptor", async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "native");
  const core = await f.open();
  const entry = await core.lookup(core.root, bytes("file"));
  const fh = await core.open(entry.ino);
  const { loadBinding } = await import("../../dist/native/fs-seek/loader.mjs");
  const binding = await loadBinding(), original = binding.realRead;
  let proceed;
  const gate = new Promise(resolve => { proceed = resolve; });
  binding.realRead = async (...args) => { await gate; return original(...args); };
  context.after(() => { binding.realRead = original; });
  const reading = core.read(entry.ino, fh, 0n, 6);
  let settled = false;
  const destroying = core.destroy();
  void destroying.then(() => { settled = true; });
  await assert.rejects(core.lookup(core.root, bytes("file")), { code: "EBADF" });
  await assert.rejects(core.forget(entry.ino, 1), { code: "EBADF" });
  await assert.rejects(core.release(entry.ino, fh), { code: "EBADF" });
  assert.equal(settled, false);
  proceed();
  assert.deepEqual(await reading, bytes("native"));
  await destroying;
  assert.equal(core.destroy(), destroying);
});

test("native permissions are checked at open and released handles cannot close reused descriptors", async context => {
  const { chmod } = await import("node:fs/promises");
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "native");
  const core = await f.open();
  const entry = await core.lookup(core.root, bytes("file"));
  await chmod(join(f.root, "file"), 0);
  if (process.getuid() !== 0) {
    await assert.rejects(core.access(entry.ino, 4), { code: "EACCES" });
    await assert.rejects(core.open(entry.ino), { code: "EACCES" });
  }
  await chmod(join(f.root, "file"), 0o600);
  await core.access(entry.ino, 4);
  const first = await core.open(entry.ino);
  await core.release(entry.ino, first);
  const second = await core.open(entry.ino);
  await core.release(entry.ino, first);
  assert.deepEqual(await core.read(entry.ino, second, 0n, 6), bytes("native"));
  assert.deepEqual(await core.read(entry.ino, second, 9007199254740993n, 1), new Uint8Array());
  await core.release(entry.ino, second);
  await core.forget(entry.ino, 1);
});

test("aborted lookup of its own parent does not wait for itself", { timeout: 1000 }, async context => {
  const f = await fixture(context);
  const core = await f.open();
  const { loadBinding } = await import("../../dist/native/fs-seek/loader.mjs");
  const binding = await loadBinding(), original = binding.realLookup;
  const controller = new AbortController();
  binding.realLookup = async () => {
    const result = await binding.realRoot(bytes(f.root));
    controller.abort(false);
    return result;
  };
  context.after(() => { binding.realLookup = original; });
  await assert.rejects(core.lookup(core.root, bytes("self"), { signal: controller.signal }), error => error === false);
  await core.destroy();
});

test("native destroy attempts all descriptors and reports its first cleanup failure", async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "native");
  const core = await openRealFuseFileSystem(f.root);
  const entry = await core.lookup(core.root, bytes("file"));
  await core.open(entry.ino);
  const { loadBinding } = await import("../../dist/native/fs-seek/loader.mjs");
  const binding = await loadBinding(), original = binding.realClose;
  let closes = 0;
  binding.realClose = async fd => {
    const result = await original(fd);
    assert.equal(result.errno, 0);
    return { errno: ++closes === 1 ? 5 : 1 };
  };
  context.after(() => { binding.realClose = original; });
  const closing = core.destroy();
  await assert.rejects(closing, { code: "EIO" });
  assert.equal(closes, 3);
  assert.equal(core.destroy(), closing);
});

test("shared names are validated only after their private snapshot", async context => {
  const f = await fixture(context);
  await mkdir(join(f.root, "..a"));
  const core = await f.open();
  const expected = await core.lookup(core.root, bytes("..a"));
  const { loadBinding } = await import("../../dist/native/fs-seek/loader.mjs");
  const binding = await loadBinding(), rawRoot = await binding.realRoot(bytes(f.root));
  const rawExpected = await binding.realLookup(rawRoot.fd, bytes("..a"));
  await binding.realClose(rawExpected.fd);
  const shared = new SharedArrayBuffer(3), name = new Uint8Array(shared);
  name.set(bytes("..a"));
  const control = new SharedArrayBuffer(4), flags = new Int32Array(control);
  const worker = new Worker("const {parentPort,workerData}=require('node:worker_threads'); const name=new Uint8Array(workerData.name); const flags=new Int32Array(workerData.control); parentPort.postMessage('ready'); while(!Atomics.load(flags,0)){Atomics.store(name,2,47);Atomics.store(name,2,97);}", {
    eval: true, workerData: { name: shared, control },
  });
  try {
    await new Promise((resolve, reject) => {worker.once("message", resolve); worker.once("error", reject);});
    for (let index = 0; index < 2000; index++) {
      let entry;
      try { entry = await binding.realLookup(rawRoot.fd, name); }
      catch (error) { assert.ok(error instanceof RangeError); continue; }
      assert.equal(entry.errno, 0);
      try {
        assert.equal(entry.stat.dev, rawExpected.stat.dev);
        assert.equal(entry.stat.ino, rawExpected.stat.ino);
      } finally { await binding.realClose(entry.fd); }
    }
    for (let index = 0; index < 2000; index++) {
      let entry;
      try { entry = await core.lookup(core.root, name); }
      catch (error) { assert.equal(error.code, "EINVAL"); continue; }
      try { assert.equal(entry.ino, expected.ino); }
      finally { await core.forget(entry.ino, 1); }
    }
  } finally {
    Atomics.store(flags, 0, 1);
    await worker.terminate();
    await binding.realClose(rawRoot.fd);
    await core.forget(expected.ino, 1);
  }
});

test("native lookup can retain an immutable symlink target without reopening its entry", async context => {
  const f = await fixture(context);
  await symlink("captured-target", join(f.root, "pointer"));
  const { loadBinding } = await import("../../dist/native/fs-seek/loader.mjs");
  const binding = await loadBinding(), lookup = binding.realLookup, readlink = binding.realReadlink;
  binding.realLookup = async (...args) => {
    const result = await lookup(...args);
    if (!result.errno && (result.stat.mode & 0o170000) === 0o120000)
      return { ...result, bytes: (await readlink(result.fd)).bytes };
    return result;
  };
  binding.realReadlink = async () => { throw new Error("a captured target must not be reacquired"); };
  context.after(() => { binding.realLookup = lookup; binding.realReadlink = readlink; });
  const core = await f.open();
  const entry = await core.lookup(core.root, bytes("pointer"));
  await unlink(join(f.root, "pointer"));
  assert.deepEqual(await core.readlink(entry.ino), bytes("captured-target"));
  await core.forget(entry.ino, 1);
});


test("Darwin open rechecks deny-read ACLs against the held vnode", { skip: process.platform !== "darwin" }, async context => {
  const f = await fixture(context);
  const path = join(f.root, "file");
  await writeFile(path, "native");
  const core = await f.open();
  const entry = await core.lookup(core.root, bytes("file"));
  execFileSync("/bin/chmod", ["+a", `user:${userInfo().username} deny read`, path]);
  try {
    await assert.rejects(core.access(entry.ino, 4), { code: "EACCES" });
    await assert.rejects(core.open(entry.ino), { code: "EACCES" });
  } finally { execFileSync("/bin/chmod", ["-N", path]); }
  await core.forget(entry.ino, 1);
});

test("Darwin lookup requires file access and retains search-only directory authority", { skip: process.platform !== "darwin" }, async context => {
  const f = await fixture(context);
  const file = join(f.root, "file"), directory = join(f.root, "directory");
  await writeFile(file, "native");
  await mkdir(directory);
  await writeFile(join(directory, "child"), "child");
  const core = await f.open();
  await chmod(file, 0);
  try { await assert.rejects(core.lookup(core.root, bytes("file")), { code: "EACCES" }); }
  finally { await chmod(file, 0o600); }
  await chmod(directory, 0o111);
  const held = await core.lookup(core.root, bytes("directory"));
  const moved = join(f.root, "moved");
  try {
    await rename(directory, moved);
    const child = await core.lookup(held.ino, bytes("child"));
    assert.equal(child.attr.size, 5n);
    await core.forget(child.ino, 1);
    await core.forget(held.ino, 1);
  } finally { await chmod(moved, 0o700); }
});

test("worker termination drains settled and pending native ownership without touching other environments", async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "native");
  const core = await f.open();
  const entry = await core.lookup(core.root, bytes("file"));
  const held = await core.open(entry.ino);
  const loader = new URL("../../dist/native/fs-seek/loader.mjs", import.meta.url).href;
  const launch = async (mode, count) => {
    const worker = new Worker(`
      const { parentPort, workerData } = require("node:worker_threads");
      const { pbkdf2 } = require("node:crypto");
      (async () => {
        const binding = await (await import(workerData.loader)).loadBinding();
        if (workerData.mode === "pending") {
          for (let i = 0; i < 4; i++) pbkdf2("a", "b", 300000, 32, "sha256", () => {});
          for (let i = 0; i < workerData.count; i++) void binding.realRoot(Buffer.from(workerData.root));
        } else {
          for (let i = 0; i < workerData.count; i++) {
            const root = await binding.realRoot(Buffer.from(workerData.root));
            const file = await binding.realLookup(root.fd, Buffer.from("file"));
            await binding.realOpen(file.fd, 0);
          }
        }
        parentPort.postMessage("ready");
        setInterval(() => {}, 1000);
      })();`, { eval: true, workerData: { loader, root: f.root, mode, count } });
    try { await new Promise((resolve, reject) => { worker.once("message", resolve); worker.once("error", reject); }); }
    finally { await worker.terminate(); }
  };
  await launch("settled", 0);
  const initial = (await readdir(fdDirectory)).length;
  for (const mode of ["settled", "pending"]) {
    for (let iteration = 0; iteration < 3; iteration++) await launch(mode, 20);
    assert.equal((await readdir(fdDirectory)).length, initial);
    assert.deepEqual(await core.read(entry.ino, held, 0n, 6), bytes("native"));
  }
});

test("native close refuses borrowed descriptors while seekEnd continues to borrow them", async () => {
  const { loadBinding } = await import("../../dist/native/fs-seek/loader.mjs");
  const binding = await loadBinding();
  const file = await open(fileURLToPath(import.meta.url), "r");
  try {
    assert.equal((await binding.realClose(file.fd)).errno, 9);
    assert.equal((await binding.seekEnd(file.fd)).errno, 0);
    assert.ok((await file.stat()).size > 0);
  } finally { await file.close(); }
});

test("aborted lookup cycles drain before destroy without waiting on each other", { timeout: 1000 }, async context => {
  const f = await fixture(context);
  await mkdir(join(f.root, "child"));
  const initial = (await readdir(fdDirectory)).length;
  const core = await f.open();
  const child = await core.lookup(core.root, bytes("child"));
  const { loadBinding } = await import("../../dist/native/fs-seek/loader.mjs");
  const binding = await loadBinding(), original = binding.realLookup;
  const downward = new AbortController(), upward = new AbortController();
  let acquired = 0, resume;
  const both = new Promise(resolve => { resume = resolve; });
  binding.realLookup = async (_parent, name) => {
    const down = new TextDecoder().decode(name) === "down";
    const result = await binding.realRoot(bytes(down ? join(f.root, "child") : f.root));
    if (++acquired === 2) resume();
    await both;
    (down ? downward : upward).abort(false);
    return result;
  };
  context.after(() => { binding.realLookup = original; });
  const down = core.lookup(core.root, bytes("down"), { signal: downward.signal });
  const up = core.lookup(child.ino, bytes("up"), { signal: upward.signal });
  const closing = core.destroy();
  const settled = await Promise.allSettled([down, up, closing]);
  assert.deepEqual(settled, [{ status: "rejected", reason: false }, { status: "rejected", reason: false }, { status: "fulfilled", value: undefined }]);
  assert.equal((await readdir(fdDirectory)).length, initial);
});

test("native readlink reports EINVAL for retained non-symlinks", async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "native");
  const core = await f.open();
  const file = await core.lookup(core.root, bytes("file"));
  await assert.rejects(core.readlink(core.root), { code: "EINVAL" });
  await assert.rejects(core.readlink(file.ino), { code: "EINVAL" });
});

test("native operations refuse a stale fd reused by a borrowed host file", async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "native");
  const { loadBinding } = await import("../../dist/native/fs-seek/loader.mjs");
  const binding = await loadBinding();
  const root = await binding.realRoot(bytes(f.root));
  assert.equal(root.errno, 0);
  assert.equal((await binding.realClose(root.fd)).errno, 0);
  const borrowed = await open(join(f.root, "file"), "r");
  try {
    assert.equal(borrowed.fd, root.fd);
    const operations = [
      () => binding.realLookup(root.fd, bytes("child")),
      () => binding.realGetattr(root.fd),
      () => binding.realAccess(root.fd, 4),
      () => binding.realOpen(root.fd, 0),
      () => binding.realRead(root.fd, 0n, 6),
      () => binding.realReadlink(root.fd),
      () => binding.realClose(root.fd),
    ];
    for (const operation of operations) assert.equal((await operation()).errno, 9);
    assert.equal((await binding.seekEnd(borrowed.fd)).errno, 0);
    assert.equal((await borrowed.stat()).size, 6);
  } finally { await borrowed.close(); }
});

test("Darwin lookup rejects known FIFO and device entries before acquiring them", { skip: process.platform !== "darwin" }, async context => {
  const f = await fixture(context);
  execFileSync("/usr/bin/mkfifo", [join(f.root, "fifo")]);
  const core = await f.open();
  await assert.rejects(core.lookup(core.root, bytes("fifo")), { code: "ENOTSUP" });
  const devices = await openRealFuseFileSystem("/dev");
  try { await assert.rejects(devices.lookup(devices.root, bytes("ptmx")), { code: "ENOTSUP" }); }
  finally { await devices.destroy(); }
});


test("native filename limits follow the host filesystem rather than UTF8 character width", async context => {
  const f = await fixture(context);
  const core = await f.open();
  if (process.platform === "darwin") {
    for (const name of ["😀".repeat(64), "😀".repeat(127), "漢".repeat(255)]) {
      await writeFile(join(f.root, name), "unicode source");
      const entry = await core.lookup(core.root, bytes(name));
      const handle = await core.open(entry.ino);
      assert.deepEqual(await core.read(entry.ino, handle, 0n, 100), bytes("unicode source"));
      await core.release(entry.ino, handle);
      await core.forget(entry.ino, 1);
      assert.deepEqual(await readFuseFile(core, "/" + name), bytes("unicode source"));
    }
  } else {
    const name = Buffer.alloc(255, 0xff);
    await writeFile(Buffer.concat([Buffer.from(f.root + "/"), name]), "raw source");
    const entry = await core.lookup(core.root, name);
    const handle = await core.open(entry.ino);
    assert.deepEqual(await core.read(entry.ino, handle, 0n, 100), bytes("raw source"));
    await core.release(entry.ino, handle);
    await core.forget(entry.ino, 1);
    await assert.rejects(core.lookup(core.root, Buffer.alloc(256, 0xff)), { code: "ENAMETOOLONG" });
  }
  await assert.rejects(core.lookup(core.root, bytes("a".repeat(256))), { code: "ENAMETOOLONG" });
  await assert.rejects(core.lookup(core.root, bytes("a".repeat(4097))), { code: "ENAMETOOLONG" });
});

test("native writes use captured handle authority after rename and unlink", { skip: process.platform !== "linux" }, async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "original");
  const core = await f.open();
  const entry = await core.lookup(core.root, bytes("file"));
  const fh = await core.open(entry.ino, { access: "readwrite" });
  await core.forget(entry.ino, 1);
  await rename(join(f.root, "file"), join(f.root, "old"));
  await unlink(join(f.root, "old"));
  await writeFile(join(f.root, "file"), "replacement");
  assert.equal(await core.write(entry.ino, fh, 0n, bytes("new")), 3);
  assert.deepEqual(await core.append(entry.ino, fh, bytes("!")), { count: 1, position: 9n });
  assert.deepEqual(await core.read(entry.ino, fh, 0n, 16), bytes("newginal!"));
  await core.setattr(entry.ino, { size: 3n, mode: 0o600, mtimeNs: 1234567890123456789n }, fh);
  assert.equal((await core.getattr(entry.ino, fh)).mtimeNs, 1234567890123456789n);
  await core.flush(entry.ino, fh);
  await core.fsync(entry.ino, fh, false);
  assert.deepEqual(await readFuseFile(core, "/file"), bytes("replacement"));
  await core.release(entry.ino, fh);
});

test("native retained directory paths follow renames without reopening old names", async context => {
  const f = await fixture(context);
  const initial = (await readdir(fdDirectory)).length;
  await mkdir(join(f.root, 'parent'));
  await mkdir(join(f.root, 'parent', 'child'));
  const core = await f.open();
  const parent = await core.lookup(core.root, bytes('parent'));
  const child = await core.lookup(parent.ino, bytes('child'));
  const dh = await core.opendir(child.ino);
  await core.forget(child.ino, 1);
  await rename(join(f.root, 'parent'), join(f.root, 'moved'));
  await mkdir(join(f.root, 'parent', 'child'), { recursive: true });
  assert.deepEqual((await core.getpath(child.ino)).bytes(), bytes('/moved/child'));
  await rm(join(f.root, 'moved', 'child'), { recursive: true });
  await assert.rejects(core.getpath(child.ino), { code: 'ENOENT' });
  await mkdir(join(f.root, 'moved', 'child'));
  await assert.rejects(core.getpath(child.ino), { code: 'ENOENT' });
  const retained = await core.getattr(child.ino);
  assert.equal(retained.ino, child.attr.ino);
  assert.equal(retained.dev, child.attr.dev);
  await core.releasedir(child.ino, dh);
  await assert.rejects(core.getattr(child.ino), { code: 'EBADF' });
  await core.forget(parent.ino, 1);
  await core.destroy();
  assert.equal((await readdir(fdDirectory)).length, initial);
});

test("native retained root paths reject removed roots and replacement symlinks", async context => {
  const f = await fixture(context);
  const core = await f.open();
  const retained = await core.getattr(core.root);
  assert.deepEqual((await core.getpath(core.root)).bytes(), bytes('/'));
  await rm(f.root, { recursive: true });
  await assert.rejects(core.getpath(core.root), { code: 'ENOENT' });
  await symlink(process.cwd(), f.root);
  await assert.rejects(core.getpath(core.root), { code: 'ENOENT' });
  assert.equal((await core.getattr(core.root)).ino, retained.ino);
});

test("native retained metadata exposes exact device, inode, block size and birthtime", async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "metadata");
  const expected = await stat(join(f.root, "file"), { bigint: true });
  const core = await f.open();
  const entry = await core.lookup(core.root, bytes("file"));
  const fh = await core.open(entry.ino);
  await core.forget(entry.ino, 1);
  await unlink(join(f.root, "file"));
  const actual = await core.getattr(entry.ino, fh);
  assert.equal(actual.dev, expected.dev);
  assert.equal(actual.ino, expected.ino);
  assert.equal(actual.ioBlockSize, expected.blksize);
  assert.equal(actual.preferredIoBlockSize, expected.blksize);
  assert.equal(actual.rdevMajor, 0n);
  assert.equal(actual.rdevMinor, 0n);
  if (expected.birthtimeNs !== 0n) assert.equal(actual.birthtimeNs, expected.birthtimeNs);
  assert.equal(actual.nlink, 0n);
  assert.deepEqual(await core.fileInfo(entry.ino, fh), { seekable: true, appendPosition: true });
  assert.equal(await core.probeRead(entry.ino, fh), "ready");
  assert.equal(await core.seekEnd(entry.ino, fh), expected.size);
  await core.release(entry.ino, fh);
  await assert.rejects(core.fileInfo(entry.ino, fh), { code: "EBADF" });
  await assert.rejects(core.probeRead(entry.ino, fh), { code: "EBADF" });
  await assert.rejects(core.seekEnd(entry.ino, fh), { code: "EBADF" });
});

test("native append receipts retain each write's cursor across concurrent handles", { skip: process.platform !== "linux" }, async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "old");
  const core = await f.open();
  const entry = await core.lookup(core.root, bytes("file"));
  const first = await core.open(entry.ino, { access: "readwrite" });
  const second = await core.open(entry.ino, { access: "readwrite" });
  await core.forget(entry.ino, 1);
  await unlink(join(f.root, "file"));
  await writeFile(join(f.root, "file"), "replacement");
  const writes = Array.from({ length: 12 }, (_, index) => bytes(String(index).padStart(2, "0")));
  const receipts = await Promise.all(writes.map((data, index) => core.append(entry.ino, index % 2 ? first : second, data)));
  const content = await core.read(entry.ino, first, 0n, 100);
  assert.equal(content.length, 27);
  for (let index = 0; index < receipts.length; index++) {
    const { count, position } = receipts[index];
    assert.equal(count, writes[index].length);
    assert.equal(typeof position, "bigint");
    assert.deepEqual(content.subarray(Number(position) - count, Number(position)), writes[index]);
  }
  assert.equal(new Set(receipts.map(receipt => receipt.position)).size, writes.length);
  assert.deepEqual(await readFuseFile(core, "/file"), bytes("replacement"));
  await core.release(entry.ino, first);
  await core.release(entry.ino, second);
});

test("native append drains its handle queue and keeps receipts after cancellation", { skip: process.platform !== "linux" }, async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "old");
  const core = await f.open();
  const entry = await core.lookup(core.root, bytes("file"));
  const first = await core.open(entry.ino, { access: "readwrite" });
  const second = await core.open(entry.ino, { access: "readwrite" });
  const { loadBinding } = await import("../../dist/native/fs-seek/loader.mjs");
  const binding = await loadBinding(), original = binding.realAppend;
  let resume, entered, calls = 0;
  const gate = new Promise(resolve => { resume = resolve; });
  const ready = new Promise(resolve => { entered = resolve; });
  const controller = new AbortController();
  binding.realAppend = async (...args) => {
    const index = calls++;
    const receipt = await original(...args);
    if (index === 0) { entered(); await gate; controller.abort("late cancellation"); }
    return receipt;
  };
  try {
    const one = core.append(entry.ino, first, bytes("a"), { signal: controller.signal });
    await ready;
    const two = core.append(entry.ino, first, bytes("bb"));
    assert.deepEqual(await core.append(entry.ino, second, bytes("ccc")), { count: 3, position: 7n });
    assert.equal(calls, 2, "the second append on the first handle must remain queued");
    let released = false;
    const closing = core.release(entry.ino, first).then(() => { released = true; });
    await Promise.resolve();
    assert.equal(released, false);
    resume();
    assert.deepEqual(await one, { count: 1, position: 4n });
    assert.deepEqual(await two, { count: 2, position: 9n });
    await closing;
    assert.deepEqual(await core.read(entry.ino, second, 0n, 20), bytes("oldacccbb"));
  } finally { resume(); binding.realAppend = original; }
});

test("native append keeps settled bytes when cursor observation is unavailable", { skip: process.platform !== "linux" }, async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "old");
  const core = await f.open();
  const entry = await core.lookup(core.root, bytes("file"));
  const fh = await core.open(entry.ino, { access: "readwrite" });
  const { loadBinding } = await import("../../dist/native/fs-seek/loader.mjs");
  const binding = await loadBinding(), original = binding.realAppend;
  binding.realAppend = async (...args) => {
    const receipt = await original(...args);
    delete receipt.position;
    return receipt;
  };
  try {
    assert.deepEqual(await core.append(entry.ino, fh, bytes("!")), { count: 1 });
    assert.deepEqual(await core.read(entry.ino, fh, 0n, 10), bytes("old!"));
  } finally { binding.realAppend = original; }
});

test("native namespace mutations retain renamed parents and preserve byte names", { skip: process.platform !== "linux" }, async context => {
  const f = await fixture(context);
  const core = await f.open();
  const directory = await core.mkdir(core.root, bytes("directory"), 0o755);
  await rename(join(f.root, "directory"), join(f.root, "moved"));
  await mkdir(join(f.root, "directory"));
  const name = Uint8Array.of(0xff, 0x61);
  const created = await core.create(directory.ino, name, { flag: "wx", access: "readwrite", mode: 0o600 });
  assert.equal(created.creation, "created");
  await core.write(created.ino, created.fh, 0n, bytes("kept"));
  const alias = await core.link(created.ino, directory.ino, bytes("alias"));
  assert.equal(alias.ino, created.ino);
  await core.rename(directory.ino, name, directory.ino, bytes("renamed"));
  await core.unlink(directory.ino, bytes("renamed"));
  await core.unlink(directory.ino, bytes("alias"));
  assert.deepEqual(await core.read(created.ino, created.fh, 0n, 8), bytes("kept"));
  const symlink = await core.symlink(directory.ino, bytes("link"), name);
  assert.deepEqual(await core.readlink(symlink.ino), name);
  await core.unlink(directory.ino, bytes("link"));
  await core.rmdir(core.root, bytes("moved"));
  assert.deepEqual(await readdir(join(f.root, "directory")), []);
});

test("native release and destroy drain admitted writes and preserve settled progress", { skip: process.platform !== "linux" }, async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "old");
  const core = await f.open();
  const entry = await core.lookup(core.root, bytes("file"));
  const fh = await core.open(entry.ino, { access: "write" });
  const { loadBinding } = await import("../../dist/native/fs-seek/loader.mjs");
  const binding = await loadBinding(), original = binding.realWrite;
  let resume, admit;
  const gate = new Promise(resolve => { resume = resolve; });
  const entered = new Promise(resolve => { admit = resolve; });
  const controller = new AbortController();
  binding.realWrite = async (...args) => {
    const result = await original(...args);
    admit();
    await gate;
    controller.abort();
    return result;
  };
  try {
    const writing = core.write(entry.ino, fh, 0n, bytes("new"), { signal: controller.signal });
    await entered;
    let released = false, destroyed = false;
    const releasing = core.release(entry.ino, fh).then(() => { released = true; });
    const destroying = core.destroy().then(() => { destroyed = true; });
    await Promise.resolve();
    assert.equal(released, false);
    assert.equal(destroyed, false);
    resume();
    assert.equal(await writing, 3);
    await releasing;
    await destroying;
    await assert.rejects(core.write(entry.ino, fh, 0n, bytes("bad")), { code: "EBADF" });
  } finally { resume(); binding.realWrite = original; }
});

test("native metadata uses retained inodes without requiring read access or following symlinks", { skip: process.platform !== "linux" }, async context => {
  const f = await fixture(context);
  const core = await f.open();
  const dir = await core.mkdir(core.root, bytes("dir"), 0o755);
  await rename(join(f.root, "dir"), join(f.root, "moved"));
  assert.equal((await core.setattr(dir.ino, { mode: 0o700 })).mode & 0o777, 0o700);
  const file = await core.create(core.root, bytes("file"), { flag: "wx" });
  await core.release(file.ino, file.fh);
  await core.setattr(file.ino, { mode: 0 });
  assert.equal((await core.setattr(file.ino, { mode: 0o644 })).mode & 0o777, 0o644);
  assert.equal((await core.setattr(dir.ino, {})).type, "directory");
  const target = await core.getattr(file.ino);
  const link = await core.symlink(core.root, bytes("link"), bytes("file"));
  await assert.rejects(core.setattr(link.ino, { mode: 0 }), { code: "ENOTSUP" });
  const changed = await core.setattr(link.ino, { mtimeNs: 1234567890123456789n });
  assert.equal(changed.mtimeNs, 1234567890123456789n);
  assert.equal((await core.getattr(file.ino)).mtimeNs, target.mtimeNs);
  assert.equal((await core.getattr(file.ino)).mode, target.mode);
  await core.unlink(core.root, bytes("file"));
  assert.equal((await core.setattr(file.ino, { mode: 0o600 })).mode & 0o777, 0o600);
});

test("a created native inode does not retain write access after handle release", { skip: process.platform !== "linux" }, async context => {
  const f = await fixture(context);
  const core = await f.open();
  const file = await core.create(core.root, bytes("run.sh"), { flag: "wx", mode: 0o755 });
  await core.write(file.ino, file.fh, 0n, bytes("#!/bin/sh\nexit 0\n"));
  await core.release(file.ino, file.fh);
  execFileSync(join(f.root, "run.sh"));
  const reader = await core.open(file.ino);
  assert.deepEqual(await core.read(file.ino, reader, 0n, 2), bytes("#!"));
  await core.release(file.ino, reader);
});

test("Darwin writes and appends through retained native inodes", { skip: process.platform !== "darwin" }, async context => {
  const f = await fixture(context);
  const core = await f.open();
  const file = await core.create(core.root, bytes("file"), { flag: "wx" });
  await core.write(file.ino, file.fh, 0n, bytes("data"));
  await core.release(file.ino, file.fh);
  await rename(join(f.root, "file"), join(f.root, "moved"));
  await writeFile(join(f.root, "file"), "foreign");
  const first = await core.open(file.ino, { access: "write" });
  const second = await core.open(file.ino, { access: "write" });
  const receipts = await Promise.all([
    core.append(file.ino, first, bytes("a")),
    core.append(file.ino, second, bytes("b")),
  ]);
  assert.deepEqual(receipts.map(receipt => receipt.position).sort(), [5n, 6n]);
  await core.write(file.ino, first, 0n, bytes("D"));
  await core.release(file.ino, first); await core.release(file.ino, second);
  const reader = await core.open(file.ino);
  const content = new TextDecoder().decode(await core.read(file.ino, reader, 0n, 6));
  assert.ok(content === "Dataab" || content === "Databa");
  assert.deepEqual(await readFuseFile(core, "/file"), bytes("foreign"));
  await core.release(file.ino, reader);
  await core.forget(file.ino, 1);
});

for (const mounted of [false, true]) for (const named of [false, true]) {
  test(`patch refuses non-atomic native host publication, mounted=${mounted}, named=${named}`, async context => {
    const f = await fixture(context);
    await mkdir(join(f.root, "work"));
    await writeFile(join(f.root, "work/target"), "old\n");
    await chmod(join(f.root, "work/target"), 0o640);
    const patch = "--- target\n+++ target\n@@ -1 +1 @@\n-old\n+new\n";
    await writeFile(join(f.root, "work/change.diff"), patch);
    const native = await f.open();
    let fs = native, cwd = "/work";
    if (mounted) {
      const { createMemoryFuseFileSystem } = await import("../../src/fs/memory/index.ts");
      const { createMountFuseFileSystem } = await import("../../src/fs/mount/fuse.ts");
      const outer = createMemoryFuseFileSystem();
      fs = createMountFuseFileSystem([{ path: "/", core: outer, readOnly: false }, { path: "/host", core: native, readOnly: false }]);
      cwd = "/host/work";
      context.after(async () => { await fs.destroy(); await outer.destroy(); });
    }
    const { createPatchCommand } = await import("../../../safe-bash-command-patch/src/index.ts");
    let stderr = "";
    const result = await createPatchCommand().execute({ command: "patch", args: named ? ["-i", "change.diff"] : [], fs, cwd, env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { if (!named) yield bytes(patch); } },
      stdout: { async write() {} }, stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } } });
    assert.equal(result.exitCode, 2, stderr);
    assert.deepEqual(await readFuseFile(native, "/work/target"), bytes("old\n"));
    assert.equal((await stat(join(f.root, "work/target"))).mode & 0o777, 0o640);
    assert.deepEqual((await readdir(join(f.root, "work"))).sort(), ["change.diff", "target"]);
    for (const input of [
      "--- /dev/null\n+++ newdir/target\n@@ -0,0 +1 @@\n+created\n",
      "--- target\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n",
    ]) {
      const changed = await createPatchCommand().execute({ command: "patch", args: ["-p0"], fs, cwd, env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() { yield bytes(input); } },
        stdout: { async write() {} }, stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } } });
      assert.equal(changed.exitCode, 2, stderr);
      assert.deepEqual(await readFuseFile(native, "/work/target"), bytes("old\n"));
      assert.deepEqual((await readdir(join(f.root, "work"))).sort(), ["change.diff", "target"]);
    }
  });
}

test("Darwin lookup retains write-only authority and open rechecks deny-write ACLs", { skip: process.platform !== "darwin" }, async context => {
  const f = await fixture(context);
  const path = join(f.root, "file");
  await writeFile(path, "old");
  await chmod(path, 0o200);
  const core = await f.open();
  const file = await core.lookup(core.root, bytes("file"));
  const writer = await core.open(file.ino, { access: "write" });
  await core.write(file.ino, writer, 0n, bytes("new"));
  await core.release(file.ino, writer);
  execFileSync("/bin/chmod", ["+a", `user:${userInfo().username} deny write`, path]);
  try { await assert.rejects(core.open(file.ino, { access: "write" }), { code: "EACCES" }); }
  finally { execFileSync("/bin/chmod", ["-N", path]); await chmod(path, 0o600); }
  await core.forget(file.ino, 1);
  assert.deepEqual(await readFuseFile(core, "/file"), bytes("new"));
});

test("native guards refuse revision mutations even when a caller supplies a trusted override", async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "old");
  const core = await f.open();
  const file = await core.lookup(core.root, bytes("file"));
  await assert.rejects(core.unlink(core.root, bytes("file"), { trusted: true, expected: file.attr.revision }), { code: "ENOTSUP" });
  await assert.rejects(core.setattr(file.ino, { mode: 0 }, undefined, { trusted: true, expected: file.attr.revision }), { code: "ENOTSUP" });
  await assert.rejects(core.mkdir(core.root, bytes("new"), 0o700, { trusted: true, ancestors: [{ parent: core.root, name: bytes("file"), ino: file.ino }] }), { code: "ENOTSUP" });
  assert.equal(core.publish, undefined);
  assert.equal(core.publishSymlink, undefined);
  assert.equal(file.attr.atomicPublication, false);
  assert.deepEqual(await readFuseFile(core, "/file"), bytes("old"));
  assert.deepEqual(await readdir(f.root), ["file"]);
  await core.forget(file.ino, 1);
});

test("native CLI tar refuses unsupported conditional publication without changing the workspace", async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "old");
  const core = await f.open();
  const { runSafeBashCli } = await import("../../../../src/cli/safe-bash-main.ts");
  let stderr = "";
  assert.equal(await runSafeBashCli(["-c", "tar -cf archive.tar file"], {
    workspaceRoot: f.root, cwd: f.root, homeDir: f.root, workspaceBackend: core,
    stdout() {}, stderr(chunk) { stderr += new TextDecoder().decode(chunk); },
  }), 2);
  assert.match(stderr, /ENOTSUP|not supported|unavailable/i);
  assert.deepEqual(await readdir(f.root), ["file"]);
  assert.deepEqual(await readFuseFile(core, "/file"), bytes("old"));
});

test("native mkdir mode restoration survives cancellation and follows its retained inode", async context => {
  const f = await fixture(context), core = await f.open(), controller = new AbortController();
  const created = await core.mkdir(core.root, bytes("copy"), 0o750, { restoreMode: 0o550, signal: controller.signal });
  assert.ok(created.modeRestore);
  await rename(join(f.root, "copy"), join(f.root, "moved"));
  await mkdir(join(f.root, "copy"), { mode: 0o700 });
  await core.forget(created.ino, 1);
  controller.abort(false);
  await Promise.all([created.modeRestore.restore(), created.modeRestore.restore()]);
  assert.equal((await stat(join(f.root, "moved"))).mode & 0o777, 0o550);
  assert.equal((await stat(join(f.root, "copy"))).mode & 0o777, 0o700);
});

test("native mkdir mode restoration rejects observed foreign chmod", async context => {
  const f = await fixture(context), core = await f.open();
  const created = await core.mkdir(core.root, bytes("copy"), 0o750, { restoreMode: 0o550 });
  assert.ok(created.modeRestore);
  await chmod(join(f.root, "copy"), 0o711);
  await assert.rejects(created.modeRestore.restore(), { code: "EAGAIN" });
  assert.equal((await stat(join(f.root, "copy"))).mode & 0o777, 0o711);
});

test("native filesystem destruction restores outstanding modes before closing retained descriptors", async context => {
  const f = await fixture(context), core = await f.open();
  for (const name of ["first", "second"]) {
    const created = await core.mkdir(core.root, bytes(name), 0o750, { restoreMode: 0o550 });
    assert.ok(created.modeRestore);
    await core.forget(created.ino, 1);
  }
  await core.destroy();
  for (const name of ["first", "second"]) assert.equal((await stat(join(f.root, name))).mode & 0o777, 0o550);
});

test("native mkdir validates mode restoration and guarded admission before creation", async context => {
  const f = await fixture(context), core = await f.open();
  for (const restoreMode of [-1, 0o10000, 1.5, NaN]) {
    await assert.rejects(core.mkdir(core.root, bytes("copy"), 0o750, { restoreMode }), { code: "EINVAL" });
  }
  await assert.rejects(core.mkdir(core.root, bytes("copy"), 0o750, { restoreMode: 0o550,
    ancestors: [{ parent: core.root, name: bytes("copy"), ino: core.root }],
  }), { code: "ENOTSUP" });
  assert.deepEqual(await readdir(f.root), []);
});

for (const nested of [false, true]) test(`native Shell cp restores directory mode after child cancellation, nested=${nested}`, async context => {
  const f = await fixture(context);
  await mkdir(join(f.root, "source"));
  await writeFile(join(f.root, "source/file"), "payload");
  await chmod(join(f.root, "source"), 0o550);
  if (nested) await mkdir(join(f.root, "output"));
  const core = await f.open(), controller = new AbortController(), reason = new Error("stop copying");
  const { Shell } = await import("../../../safe-bash/src/shell/shell.ts");
  const { createCpCommand } = await import("../../../safe-bash-command-cp/src/index.ts");
  const shell = new Shell({ fs: { ...core, async create() { controller.abort(reason); throw reason; } } });
  shell.commands.register(createCpCommand());
  context.after(() => shell.dispose());
  const target = nested ? "output/target" : "target";
  try {
    await assert.rejects(shell.exec(`cp -R source ${target}`, { signal: controller.signal }), error => error === reason);
    assert.equal((await stat(join(f.root, target))).mode & 0o777, 0o550);
    assert.equal((await stat(join(f.root, "source"))).mode & 0o777, 0o550);
  } finally {
    await chmod(join(f.root, "source"), 0o750);
    await chmod(join(f.root, target), 0o750).catch(error => { if (error.code !== "ENOENT") throw error; });
  }
});

test("native anonymous publication links exclusively without a temporary namespace entry", async context => {
  if (process.platform !== "linux") return context.skip("anonymous native files require Linux");
  const f = await fixture(context);
  const core = await f.open();
  const file = await core.createAnonymous(core.root, 0o600);
  await core.write(file.ino, file.fh, 0n, bytes("complete"));
  await core.fsync(file.ino, file.fh, false);
  assert.deepEqual(await readdir(f.root), []);
  const linked = await core.link(file.ino, core.root, bytes("result"));
  await core.forget(linked.ino, 1);
  await assert.rejects(core.link(file.ino, core.root, bytes("result")), { code: "EEXIST" });
  await core.release(file.ino, file.fh);
  await core.forget(file.ino, 1);
  assert.deepEqual(await readFuseFile(core, "/result"), bytes("complete"));
  assert.deepEqual(await readdir(f.root), ["result"]);
});

test('native Node bridge confines symlinks to its virtual working root', async context => {
  const f = await fixture(context);
  await mkdir(join(f.root, 'work'));
  await mkdir(join(f.root, 'outside'));
  await writeFile(join(f.root, 'work/file'), 'inside');
  await writeFile(join(f.root, 'outside/file'), 'outside');
  await symlink('/outside', join(f.root, 'work/escape'));
  await symlink('/outside/file', join(f.root, 'work/file-escape'));
  const core = await f.open();
  const { createNodeFsBridge } = await import('../../src/node/filesystem.ts');
  const bridge = createNodeFsBridge(core, { cwd: '/work' });
  const read = context.mock.method(core, 'read');
  const write = context.mock.method(core, 'write');
  for (const path of ['escape/file', 'escape/new', '../outside/file']) {
    await assert.rejects(bridge.readFile(path), { code: 'EACCES' });
    await assert.rejects(bridge.writeFile(path, 'no'), { code: 'EACCES' });
  }
  assert.equal(read.mock.callCount(), 0);
  assert.equal(write.mock.callCount(), 0);
  assert.equal((await bridge.lstat('escape')).isSymbolicLink(), true);
  assert.equal(await bridge.readlink('escape'), '/outside');
  await bridge.rm('escape');
  await bridge.rm('file-escape');
  assert.deepEqual(await readFuseFile(core, '/outside/file'), bytes('outside'));
  await bridge.symlink('file', 'inside');
  assert.equal(await bridge.readFile('inside', 'utf8'), 'inside');
});

test('native Node bridge confines converted paths and preserves POSIX backslash names', async context => {
  const f = await fixture(context);
  await mkdir(join(f.root, 'work'));
  await mkdir(join(f.root, 'outside'));
  await writeFile(join(f.root, 'work/file'), 'inside');
  await writeFile(join(f.root, 'outside/file'), 'outside');
  const core = await f.open();
  const { createNodeFsBridge } = await import('../../src/node/filesystem.ts');
  const bridge = createNodeFsBridge(core, { cwd: '/work' });
  assert.equal(await bridge.readFile(Buffer.from('file'), 'utf8'), 'inside');
  assert.equal(await bridge.readFile(new URL('file:///work/file'), 'utf8'), 'inside');
  const read = context.mock.method(core, 'read');
  for (const path of [Buffer.from('../outside/file'), new URL('file:///outside/file'), new URL('file:///work%5c..%5coutside/file')])
    await assert.rejects(bridge.readFile(path), { code: 'EACCES' });
  assert.equal(read.mock.callCount(), 0);
  await bridge.writeFile('..\\outside', 'literal');
  assert.deepEqual(await readFuseFile(core, '/work/..\\outside'), bytes('literal'));
  assert.equal(await bridge.readFile('..\\outside', 'utf8'), 'literal');
  assert.deepEqual(await readFuseFile(core, '/outside/file'), bytes('outside'));
});

test("native retained I/O flags preserve data, atime and guarded output", async context => {
  const f = await fixture(context), core = await f.open();
  const { openFuseFile, writeFuseFile } = await import("../../src/fs/fuse-runtime.ts");
  const data = new Uint8Array(4096).fill(97);
  await writeFuseFile(core, "/file", data);
  const flags = process.platform === "linux" ? ["direct", "noatime", "nonblock"] : ["nonblock"];
  const file = await openFuseFile(core, "/file", { flag: "r", access: "readwrite", ioFlags: new Set(flags) });
  try {
    const before = await core.getattr(file.ino, file.fh);
    assert.deepEqual(await core.read(file.ino, file.fh, 0n, data.length), data);
    if (process.platform === "linux") assert.equal((await core.getattr(file.ino, file.fh)).atimeNs, before.atimeNs);
    assert.equal(await core.write(file.ino, file.fh, 0n, data), data.length);
    await core.link(file.ino, core.root, bytes("alias"));
    await assert.rejects(openFuseFile(core, "/file", { flag: "w", ioFlags: new Set(["nolinks"]) }), { code: "EMLINK" });
    assert.equal((await core.getattr(file.ino, file.fh)).size, BigInt(data.length));
  } finally { await file.release(); }
  const cached = await openFuseFile(core, "/file", { flag: "r", ioFlags: new Set(["nocache"]) });
  try { assert.deepEqual(await core.read(cached.ino, cached.fh, 0n, data.length), data); }
  finally { await cached.release(); }
  const directory = await openFuseFile(core, "/", { flag: "r", ioFlags: new Set(["directory"]) });
  try { await assert.rejects(core.read(directory.ino, directory.fh, 0n, 1), { code: "EISDIR" }); }
  finally { await directory.release(); }
  await assert.rejects(openFuseFile(core, "/file", { flag: "r", ioFlags: new Set(["cio"]) }), { code: "ENOTSUP" });
  assert.deepEqual(await readFuseFile(core, "/file"), data);
});
