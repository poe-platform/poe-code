import assert from "node:assert/strict";
import { test } from "node:test";
import { Worker } from "node:worker_threads";
import { mkdtemp, writeFile, mkdir, rename, unlink, rmdir, chmod, readdir, rm, open } from "node:fs/promises";
import { join } from "node:path";
import { openRealFuseFileSystem } from "../../src/fs/real/fuse.ts";
import { loadBinding } from "../../dist/native/fs-seek/loader.mjs";

const bytes = value => new TextEncoder().encode(value);
const hex = value => Buffer.from(value).toString("hex");
const contents = page => ({ entries: page.entries.map(({ name, type }) => ({ name, type })), eof: page.eof });
const fdDirectory = process.platform === "darwin" ? "/dev/fd" : "/proc/self/fd";
async function fixture(context) {
  const root = await mkdtemp(join(process.cwd(), ".fuse-real-dir-"));
  let core;
  context.after(async () => { try { await core?.destroy(); } finally { await rm(root, { recursive: true, force: true }); } });
  return { root, async open() { return core = await openRealFuseFileSystem(root); } };
}

test("native pages preserve host name bytes, revisit cookies, and acquire no lookup references", async context => {
  const f = await fixture(context);
  const names = [bytes("alpha"), bytes("beta"), bytes("\ufeffbom"), bytes("é"), bytes("e\u0301")];
  if (process.platform === "linux") names.push(Uint8Array.of(0xff, 0x61));
  else names.push(bytes("漢".repeat(255)));
  for (const name of names) {
    try { await writeFile(Buffer.concat([Buffer.from(f.root + "/"), name]), "value", { flag: "wx" }); }
    catch (error) { if (process.platform !== "darwin" || error.code !== "EEXIST") throw error; }
  }
  const expected = (await readdir(f.root, { encoding: "buffer" })).map(hex).sort();
  if (process.platform === "linux") {
    assert.ok(expected.includes(hex(bytes("é"))) && expected.includes(hex(bytes("e\u0301"))));
    assert.ok(expected.includes("ff61"));
  }
  const core = await f.open();
  const file = await core.lookup(core.root, bytes("alpha"));
  const dh = await core.opendir(core.root);
  const binding = await loadBinding(), original = binding.realLookup;
  binding.realLookup = async () => { throw Error("readdir must not acquire lookup references"); };
  context.after(() => { binding.realLookup = original; });
  const seen = [], pages = [];
  let offset = 0n;
  for (let count = 0; count < 20; count++) {
    const page = await core.readdir(core.root, dh, offset, 2);
    assert.ok(page.entries.length <= 2);
    assert.equal(page.entries.length === 0 ? page.eof : true, true);
    for (const entry of page.entries) assert.ok(entry.nextOffset > 0n && entry.nextOffset < 2n ** 64n);
    pages.push([offset, page]);
    seen.push(...page.entries.map(entry => hex(entry.name)));
    if (page.eof) break;
    offset = page.entries.at(-1).nextOffset;
  }
  assert.deepEqual(seen.sort(), expected);
  const replay = pages.find(([cookie]) => cookie !== 0n);
  for (const [cookie, page] of pages.reverse()) assert.deepEqual(contents(await core.readdir(core.root, dh, cookie, 2)), contents(page));
  const before = await core.readdir(core.root, dh, 0n, 1);
  const saved = new Uint8Array(before.entries[0].name);
  before.entries[0].name.fill(0);
  assert.deepEqual((await core.readdir(core.root, dh, 0n, 1)).entries[0].name, saved);
  assert.deepEqual(contents(await core.readdir(core.root, dh, replay[0], 2)), contents(replay[1]));
  await core.forget(file.ino, 1);
  await assert.rejects(core.getattr(file.ino), { code: "EBADF" });
  await core.releasedir(core.root, dh);
});

test("native directory handles independently pin renamed and unlinked directories", async context => {
  const f = await fixture(context);
  await mkdir(join(f.root, "directory"));
  await writeFile(join(f.root, "directory/original"), "value");
  const core = await f.open();
  const entry = await core.lookup(core.root, bytes("directory"));
  const first = await core.opendir(entry.ino), second = await core.opendir(entry.ino);
  await core.forget(entry.ino, 1);
  await rename(join(f.root, "directory"), join(f.root, "moved"));
  await mkdir(join(f.root, "directory"));
  await writeFile(join(f.root, "directory/replacement"), "value");
  for (const handle of [first, second]) {
    const page = await core.readdir(entry.ino, handle, 0n, 100);
    assert.deepEqual(page.entries.map(e => hex(e.name)), [hex(bytes("original"))]);
  }
  await unlink(join(f.root, "moved/original"));
  await rmdir(join(f.root, "moved"));
  const unlinked = await core.getattr(entry.ino);
  assert.equal(unlinked.type, "directory");
  if (process.platform === "linux") assert.equal(unlinked.nlink, 0n);
  // POSIX streams may retain cached names across mutation. They must never
  // switch to the replacement namespace object; a new stream sees current EOF.
  const afterUnlink = await core.readdir(entry.ino, first, 0n, 100);
  assert.equal(afterUnlink.eof, true);
  assert.ok(afterUnlink.entries.every(e => hex(e.name) === hex(bytes("original"))));
  const fresh = await core.opendir(entry.ino);
  assert.deepEqual(await core.readdir(entry.ino, fresh, 0n, 100), { entries: [], eof: true });
  await core.releasedir(entry.ino, fresh);
  await core.releasedir(entry.ino, first);
  await core.releasedir(entry.ino, first);
  await assert.rejects(core.readdir(entry.ino, first, 0n, 1), { code: "EBADF" });
  const independent = await core.readdir(entry.ino, second, 0n, 100);
  assert.equal(independent.eof, true);
  assert.ok(independent.entries.every(e => hex(e.name) === hex(bytes("original"))));
  await core.releasedir(entry.ino, second);
  await assert.rejects(core.getattr(entry.ino), { code: "EBADF" });
});

test("native directory admission keeps file handles distinct and bounds pages", async context => {
  const f = await fixture(context);
  await Promise.all(Array.from({ length: 300 }, (_, index) => writeFile(join(f.root, `entry-${index}`), "x")));
  const core = await f.open();
  const file = await core.lookup(core.root, bytes("entry-0"));
  const fh = await core.open(file.ino), dh = await core.opendir(core.root);
  await assert.rejects(core.opendir(file.ino), { code: "ENOTDIR" });
  await assert.rejects(core.readdir(core.root, fh, 0n, 1), { code: "EBADF" });
  await assert.rejects(core.readdir(file.ino, dh, 0n, 1), { code: "EBADF" });
  await assert.rejects(core.read(core.root, dh, 0n, 1), { code: "EBADF" });
  await assert.rejects(core.releasedir(core.root, Symbol()), { code: "EBADF" });
  for (const offset of [-1n, 2n ** 64n, 0, 1.5]) await assert.rejects(core.readdir(core.root, dh, offset, 1), { code: "EINVAL" });
  for (const maximum of [-1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) await assert.rejects(core.readdir(core.root, dh, 0n, maximum), { code: "EINVAL" });
  const first = await core.readdir(core.root, dh, 0n, Number.MAX_SAFE_INTEGER);
  assert.equal(first.entries.length, 256);
  assert.equal(first.eof, false);
  const second = await core.readdir(core.root, dh, first.entries.at(-1).nextOffset, Number.MAX_SAFE_INTEGER);
  assert.equal(second.entries.length, 44);
  assert.equal(second.eof, true);
});

test("native directory opens authorize current read permission and retain existing read authority", async context => {
  if (process.getuid() === 0) { context.skip("permission checks require an unprivileged uid"); return; }
  const f = await fixture(context);
  const directory = join(f.root, "directory");
  await mkdir(directory);
  await writeFile(join(directory, "file"), "x");
  const core = await f.open();
  const entry = await core.lookup(core.root, bytes("directory"));
  const held = await core.opendir(entry.ino);
  try {
    await chmod(directory, 0o111);
    await assert.rejects(core.opendir(entry.ino), { code: "EACCES" });
    await chmod(directory, 0);
    assert.deepEqual(await core.readdir(entry.ino, held, 0n, 0), { entries: [], eof: false });
    assert.equal((await core.readdir(entry.ino, held, 0n, 10)).entries.length, 1);
    await assert.rejects(core.opendir(entry.ino), { code: "EACCES" });
    await chmod(directory, 0o400);
    if (process.platform === "darwin") await assert.rejects(core.opendir(entry.ino), { code: "EACCES" });
    else { const readonly = await core.opendir(entry.ino); await core.releasedir(entry.ino, readonly); }
  } finally { await chmod(directory, 0o700); }
});

test("native directory reads serialize seeks and drain canceled queued work before release and destroy", async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "x");
  const initial = (await readdir(fdDirectory)).length;
  const core = await f.open(), dh = await core.opendir(core.root);
  const binding = await loadBinding(), original = binding.realReaddir;
  let enter, proceed, calls = 0, active = 0, maximumActive = 0;
  const entered = new Promise(resolve => { enter = resolve; });
  const gate = new Promise(resolve => { proceed = resolve; });
  binding.realReaddir = async (...args) => {
    calls++; active++; maximumActive = Math.max(active, maximumActive); enter();
    try { if (calls === 1) await gate; return await original(...args); }
    finally { active--; }
  };
  context.after(() => { binding.realReaddir = original; });
  const canceled = new AbortController();
  const first = core.readdir(core.root, dh, 0n, 1);
  const second = core.readdir(core.root, dh, 0n, 1, { signal: canceled.signal });
  const third = core.readdir(core.root, dh, 0n, 1);
  const rejected = assert.rejects(second, error => error === false);
  await entered;
  assert.equal(calls, 1);
  canceled.abort(false);
  const release = core.releasedir(core.root, dh);
  const destroy = core.destroy();
  await assert.rejects(core.readdir(core.root, dh, 0n, 1), { code: "EBADF" });
  await assert.rejects(core.releasedir(core.root, dh), { code: "EBADF" });
  proceed();
  assert.deepEqual(contents(await first), contents(await third));
  await Promise.all([rejected, release, destroy]);
  assert.equal(calls, 2);
  assert.equal(maximumActive, 1);
  assert.equal((await readdir(fdDirectory)).length, initial);
});

test("native directory cancellation owns late handles and reports suppressed cleanup at destroy", async context => {
  const f = await fixture(context), initial = (await readdir(fdDirectory)).length;
  const core = await openRealFuseFileSystem(f.root);
  const binding = await loadBinding(), originalOpen = binding.realOpendir, originalClose = binding.realReleasedir;
  const cancellation = new AbortController();
  binding.realOpendir = async (...args) => { const value = await originalOpen(...args); cancellation.abort(false); return value; };
  binding.realReleasedir = async fd => { assert.equal((await originalClose(fd)).errno, 0); return { errno: 5 }; };
  context.after(() => { binding.realOpendir = originalOpen; binding.realReleasedir = originalClose; });
  await assert.rejects(core.opendir(core.root, { signal: cancellation.signal }), error => error === false);
  await assert.rejects(core.destroy(), { code: "EIO" });
  assert.equal((await readdir(fdDirectory)).length, initial);
});

test("native destroy does not repeat a directory cleanup failure delivered to its caller", async context => {
  const f = await fixture(context), core = await f.open(), dh = await core.opendir(core.root);
  const binding = await loadBinding(), original = binding.realReleasedir;
  binding.realReleasedir = async fd => { assert.equal((await original(fd)).errno, 0); return { errno: 5 }; };
  context.after(() => { binding.realReleasedir = original; });
  await assert.rejects(core.releasedir(core.root, dh), { code: "EIO" });
  await core.destroy();
});

test("native directory forwarding keeps issued unsigned cookie bits exact", async context => {
  const f = await fixture(context), core = await f.open(), dh = await core.opendir(core.root);
  const binding = await loadBinding(), original = binding.realReaddir;
  const cookie = (1n << 63n) + 71n, received = [];
  binding.realReaddir = async (_fd, offset) => {
    received.push(offset);
    return offset === 0n ? { errno: 0, entries: [{ name: bytes("file"), mode: 0o100000, nextOffset: cookie }], eof: false }
      : { errno: 0, entries: [], eof: true };
  };
  context.after(() => { binding.realReaddir = original; });
  const page = await core.readdir(core.root, dh, 0n, 1);
  assert.equal(page.entries[0].nextOffset, cookie);
  await core.readdir(core.root, dh, page.entries[0].nextOffset, 1);
  assert.deepEqual(received, [0n, cookie]);
});

test("worker termination retires directory streams after settled and queued native work", async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "x");
  const loader = new URL("../../dist/native/fs-seek/loader.mjs", import.meta.url).href;
  const launch = async (mode, count) => {
    const worker = new Worker(`const {parentPort,workerData}=require('node:worker_threads'); const {pbkdf2}=require('node:crypto');
      (async()=>{const b=await(await import(workerData.loader)).loadBinding();const dirs=[];
      for(let i=0;i<workerData.count;i++){const root=await b.realRoot(Buffer.from(workerData.root));const dir=await b.realOpendir(root.fd);dirs.push(dir.fd);}
      if(workerData.mode==='pending'){for(let i=0;i<4;i++)pbkdf2('a','b',300000,32,'sha256',()=>{});for(const fd of dirs)void b.realReaddir(fd,0n,256);for(const fd of dirs)void b.realReleasedir(fd);}
      parentPort.postMessage('ready');setInterval(()=>{},1000)})();`, { eval: true, workerData: { loader, root: f.root, mode, count } });
    try { await new Promise((resolve, reject) => { worker.once("message", resolve); worker.once("error", reject); }); }
    finally { await worker.terminate(); }
  };
  await launch("settled", 0);
  const initial = (await readdir(fdDirectory)).length;
  for (const mode of ["settled", "pending"]) {
    for (let iteration = 0; iteration < 3; iteration++) await launch(mode, 20);
    assert.equal((await readdir(fdDirectory)).length, initial);
  }
});


test("native descriptor ownership survives growth, retirement, and descriptor reuse", async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "data");
  const binding = await loadBinding(), handles = new Set();
  const root = await binding.realRoot(bytes(f.root));
  assert.equal(root.errno, 0);
  const foreign = await open(f.root, "r");
  let directory;
  try {
    directory = await binding.realOpendir(root.fd);
    assert.equal(directory.errno, 0);
    for (let index = 0; index < 512; index++) {
      const result = await binding.realLookup(root.fd, bytes("file"));
      assert.equal(result.errno, 0);
      handles.add(result.fd);
    }
    for (const fd of handles) {
      const result = await binding.realGetattr(fd);
      assert.equal(result.errno, 0);
      assert.equal(result.stat.size, 4n);
    }
    const oldest = handles.values().next().value;
    assert.equal((await binding.realLink(oldest, foreign.fd, bytes("foreign"))).errno, 9);
    assert.equal((await binding.realLink(oldest, directory.fd, bytes("directory"))).errno, 9);
    assert.equal((await binding.realRename(root.fd, bytes("file"), foreign.fd, bytes("moved"), 0)).errno, 9);
    assert.equal((await binding.realRename(root.fd, bytes("file"), directory.fd, bytes("moved"), 0)).errno, 9);
    assert.equal((await binding.realGetattr(foreign.fd)).errno, 9);
    assert.equal((await binding.realClose(foreign.fd)).errno, 9);
    assert.equal((await foreign.stat()).isDirectory(), true);
    assert.equal((await binding.realGetattr(directory.fd)).errno, 9);
    assert.equal((await binding.realClose(directory.fd)).errno, 9);
    assert.equal((await binding.realReleasedir(root.fd)).errno, 9);
    assert.equal((await binding.realReaddir(directory.fd, 0n, 16)).errno, 0);
    assert.equal((await binding.realLink(oldest, root.fd, bytes("linked"))).errno, 0);
    assert.equal((await binding.realRename(root.fd, bytes("linked"), root.fd, bytes("moved"), 0)).errno, 0);
    // Retire both old and newer entries, keeping their neighbours live.
    for (const fd of [...handles].filter((_, index) => index % 2 === 0)) {
      const closing = binding.realClose(fd);
      assert.equal((await binding.realGetattr(fd)).errno, 9);
      assert.equal((await closing).errno, 0);
      handles.delete(fd);
      assert.equal((await binding.realClose(fd)).errno, 9);
    }
    for (let index = 0; index < 256; index++) {
      const result = await binding.realLookup(root.fd, bytes("moved"));
      assert.equal(result.errno, 0);
      handles.add(result.fd);
    }
    for (const fd of handles) {
      assert.equal((await binding.realGetattr(fd)).stat.size, 4n);
      assert.equal((await binding.realClose(fd)).errno, 0);
      handles.delete(fd);
    }
  } finally {
    for (const fd of handles) await binding.realClose(fd);
    if (directory?.errno === 0) assert.equal((await binding.realReleasedir(directory.fd)).errno, 0);
    assert.equal((await binding.realClose(root.fd)).errno, 0);
    await foreign.close();
  }
});

test("direct native directory close races retire storage after admitted reads and syncs", async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "x");
  const binding = await loadBinding();
  const root = await binding.realRoot(bytes(f.root));
  assert.equal(root.errno, 0);
  try {
    for (let iteration = 0; iteration < 100; iteration++) {
      const directory = await binding.realOpendir(root.fd);
      assert.equal(directory.errno, 0);
      const reads = Array.from({ length: 8 }, () => binding.realReaddir(directory.fd, 0n, 256));
      const syncing = binding.realFsyncdir(directory.fd, iteration % 2);
      const closing = binding.realReleasedir(directory.fd);
      const [syncResult, ...results] = await Promise.all([syncing, ...reads]);
      assert.ok(syncResult.errno === 0 || syncResult.errno === 9);
      for (const result of results) {
        assert.ok(result.errno === 0 || result.errno === 9);
        if (!result.errno) assert.deepEqual(result.entries.map(e => hex(e.name)), [hex(bytes("file"))]);
      }
      assert.equal((await closing).errno, 0);
      assert.equal((await binding.realReaddir(directory.fd, 0n, 1)).errno, 9);
      assert.equal((await binding.realReleasedir(directory.fd)).errno, 9);
    }
    assert.equal((await binding.realFsyncdir(root.fd, 0)).errno, 9);
    assert.equal((await binding.realReaddir(root.fd, 0n, 1)).errno, 9);
    assert.equal((await binding.realReleasedir(root.fd)).errno, 9);
    assert.equal((await binding.realGetattr(root.fd)).errno, 0);
  } finally { assert.equal((await binding.realClose(root.fd)).errno, 0); }
});

test("native issued directory cookies replay independently of later page bounds", async context => {
  const f = await fixture(context);
  await Promise.all(Array.from({ length: 700 }, (_, index) => writeFile(join(f.root, `entry-${index}`), "x")));
  const core = await f.open(), dh = await core.opendir(core.root);
  const expected = [];
  let offset = 0n;
  for (;;) {
    const page = await core.readdir(core.root, dh, offset, 73);
    expected.push(...page.entries);
    if (page.eof) break;
    offset = page.entries.at(-1).nextOffset;
  }
  assert.equal(expected.length, 700);
  for (const [index, maximum] of [[511, 1], [100, 256], [0, 3], [699, 17], [255, 2], [42, 700]]) {
    const cookie = index === 0 ? 0n : expected[index - 1].nextOffset;
    const page = await core.readdir(core.root, dh, cookie, maximum);
    assert.deepEqual(page.entries.map(e => hex(e.name)), expected.slice(index, index + Math.min(maximum, 256)).map(e => hex(e.name)));
  }
  await unlink(join(f.root, "entry-0"));
  await writeFile(join(f.root, "added"), "x");
  await core.readdir(core.root, dh, 0n, 3);
  try {
    const replay = await core.readdir(core.root, dh, expected[510].nextOffset, 7);
    assert.ok(replay.entries.length <= 7);
    for (const entry of replay.entries) assert.ok(entry.name.length && !entry.name.includes(0) && !entry.name.includes(47));
  } catch (error) { assert.equal(error.code, "EAGAIN"); }
  await core.releasedir(core.root, dh);
});


test("native zero pages validate authority without changing stream position or issued cookies", async context => {
  const f = await fixture(context);
  for (let index = 0; index < 20; index++) await writeFile(join(f.root, `entry-${index}`), "x");
  const core = await f.open();
  const dh = await core.opendir(core.root);
  assert.deepEqual(await core.readdir(core.root, dh, 0n, 0), { entries: [], eof: false });
  const first = await core.readdir(core.root, dh, 0n, 3);
  const cookie = first.entries.at(-1).nextOffset;
  const second = await core.readdir(core.root, dh, cookie, 3);
  for (const offset of [0n, cookie, second.entries.at(-1).nextOffset]) {
    assert.deepEqual(await core.readdir(core.root, dh, offset, 0), { entries: [], eof: false });
  }
  assert.deepEqual(await core.readdir(core.root, dh, cookie, 3), second);
  if (process.platform === "darwin") {
    await assert.rejects(core.readdir(core.root, dh, 999n, 0), { code: "EINVAL" });
    await assert.rejects(core.readdir(core.root, dh, 999n, 1), { code: "EINVAL" });
  }
  for (const offset of [-1n, 2n ** 64n, 0]) await assert.rejects(core.readdir(core.root, dh, offset, 0), { code: "EINVAL" });
  const canceled = new AbortController(); canceled.abort(false);
  await assert.rejects(core.readdir(core.root, dh, 0n, 0, { signal: canceled.signal }), error => error === false);
  await core.releasedir(core.root, dh);
  await assert.rejects(core.readdir(core.root, dh, 0n, 0), { code: "EBADF" });
  const binding = await loadBinding();
  const root = await binding.realRoot(bytes(f.root));
  try {
    assert.equal((await binding.realReaddir(root.fd, 0n, 0)).errno, 9);
    const directory = await binding.realOpendir(root.fd);
    assert.equal(directory.errno, 0);
    assert.deepEqual(await binding.realReaddir(directory.fd, 0n, 0), { errno: 0, entries: [], eof: false });
    await binding.realReleasedir(directory.fd);
    assert.equal((await binding.realReaddir(directory.fd, 0n, 0)).errno, 9);
  } finally { await binding.realClose(root.fd); }
});

test("directory sync uses a retained open directory after rename and rejects other handles", async context => {
  const f = await fixture(context);
  await mkdir(join(f.root, "before"));
  const core = await f.open(), entry = await core.lookup(core.root, bytes("before"));
  const dh = await core.opendir(entry.ino);
  await rename(join(f.root, "before"), join(f.root, "after"));
  await writeFile(join(f.root, "before"), "replacement");
  for (const dataOnly of [false, true]) await core.fsyncdir(entry.ino, dh, dataOnly);
  await assert.rejects(core.fsyncdir(core.root, dh, true), { code: "EBADF" });
  await assert.rejects(core.fsyncdir(entry.ino, dh, 1), { code: "EINVAL" });
  const reason = Error("cancel directory sync");
  await assert.rejects(core.fsyncdir(entry.ino, dh, false, { signal: AbortSignal.abort(reason) }), error => error === reason);
  await core.releasedir(entry.ino, dh);
  await assert.rejects(core.fsyncdir(entry.ino, dh, true), { code: "EBADF" });
  await core.forget(entry.ino, 1);
});
