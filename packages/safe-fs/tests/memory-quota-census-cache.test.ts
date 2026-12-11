import assert from "node:assert/strict";
import { test, vi } from "vitest";
import type { FuseFileHandle } from "../src/contracts/fuse.js";
import { mkdirFusePath, removeFusePath } from "../src/fs/fuse-path-mutations.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { MemoryStore } from "../src/fs/memory/store.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/fuse.js";
import { openFuseFile, readFuseFile, writeFuseFile } from "../src/fs/fuse-runtime.js";

for (const count of [256, 1024]) for (const grow of [false, true]) test(`retained quota writes (grow=${grow}) do not rescan ${count} unchanged names`, async () => {
  const store = new MemoryStore(), raw = store.createFuseFileSystem();
  for (let index = 0; index < count; index++) await writeFuseFile(raw, `/f${index}`, Uint8Array.of(1));
  const quota = createQuotaFuseFileSystem(raw, { maxBytes: 1048576 });
  const file = await openFuseFile(quota, "/f0", { flag: "r", access: "readwrite" });
  await quota.write!(file.ino, file.fh, 0n, Uint8Array.of(2));
  const entries = store["root"].entries, original = entries.entries;
  let visits = 0;
  const traversal = vi.spyOn(entries, "entries").mockImplementation(function* () {
    for (const pair of original.call(entries)) { visits++; yield pair; }
    return undefined;
  });
  try {
    for (let index = 0; index < 64; index++) {
      assert.equal(await quota.write!(file.ino, file.fh, grow ? BigInt(index) : 0n, Uint8Array.of(index)), 1);
    }
    assert.deepEqual(await quota.read(file.ino, file.fh, grow ? 63n : 0n, 1), Uint8Array.of(63));
    assert.ok(visits <= 4 * count, `64 writes rescanned ${visits} namespace entries`);
  } finally { traversal.mockRestore(); await file.release(); await quota.destroy(); await raw.destroy(); }
});


test("cached census tracks aliased growth and truncation through another memory view", async () => {
  const store = new MemoryStore(), raw = store.createFuseFileSystem(), peer = store.createFuseFileSystem();
  await writeFuseFile(raw, "/file", Uint8Array.of(1));
  await writeFuseFile(raw, "/other", Uint8Array.of(2));
  const other = await openFuseFile(peer, "/other", { flag: "r", access: "readwrite" });
  const alias = await peer.link!(other.ino, peer.root, new TextEncoder().encode("alias"));
  await peer.forget(alias.ino, 1);
  const quota = createQuotaFuseFileSystem(raw, { maxBytes: 8 });
  const file = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
  try {
    await quota.write!(file.ino, file.fh, 0n, Uint8Array.of(3));
    await peer.write!(other.ino, other.fh, 0n, new Uint8Array(4));
    await assert.rejects(quota.write!(file.ino, file.fh, 0n, Uint8Array.of(4)), { code: "ENOSPC" });
    await peer.setattr!(other.ino, { size: 3n }, other.fh);
    await quota.append!(file.ino, file.fh, Uint8Array.of(5));
    await assert.rejects(quota.append!(file.ino, file.fh, Uint8Array.of(6)), { code: "ENOSPC" });
    assert.deepEqual(await quota.read(file.ino, file.fh, 0n, 2), Uint8Array.of(3, 5));
  } finally { await other.release(); await file.release(); await quota.destroy(); await peer.destroy(); await raw.destroy(); }
});

test("cached census rechecks metadata capacity after another directory handle opens", async () => {
  const raw = new MemoryStore({ maxMetadataUnits: 8 }).createFuseFileSystem();
  await mkdirFusePath(raw, "/dir");
  await writeFuseFile(raw, "/file", Uint8Array.of(1));
  const quota = createQuotaFuseFileSystem(raw, { maxBytes: 4 });
  const file = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
  try {
    await quota.write!(file.ino, file.fh, 0n, Uint8Array.of(2));
    const directory = await raw.opendir(raw.root);
    try { await assert.rejects(quota.write!(file.ino, file.fh, 0n, Uint8Array.of(3)), { code: "ENOSPC" }); }
    finally { await raw.releasedir(raw.root, directory); }
    await quota.write!(file.ino, file.fh, 0n, Uint8Array.of(4));
  } finally { await file.release(); await quota.destroy(); await raw.destroy(); }
});

for (const limits of [{ maxScanEntries: 1 }, { maxScanDepth: 0 }]) {
  test(`cached census respects a second quota's ${Object.keys(limits)[0]}`, async () => {
    const raw = new MemoryStore().createFuseFileSystem();
    await mkdirFusePath(raw, "/dir");
    await writeFuseFile(raw, "/file", Uint8Array.of(1));
    const wide = createQuotaFuseFileSystem(raw, { maxBytes: 8 });
    const limited = createQuotaFuseFileSystem(raw, { maxBytes: 8, ...limits });
    const file = await openFuseFile(wide, "/file", { flag: "r", access: "readwrite" });
    const blocked = await openFuseFile(limited, "/file", { flag: "r", access: "readwrite" });
    try {
      await wide.write!(file.ino, file.fh, 0n, Uint8Array.of(2));
      await assert.rejects(limited.write!(blocked.ino, blocked.fh, 0n, Uint8Array.of(3)), { code: "EFBIG" });
      assert.deepEqual(await readFuseFile(raw, "/file"), Uint8Array.of(2));
    } finally { await blocked.release(); await file.release(); await limited.destroy(); await wide.destroy(); await raw.destroy(); }
  });
}

for (const action of ["grow", "abort", "budget", "decorate"] as const) {
  test(`cached census rechecks a caller charge callback that can ${action}`, async () => {
    const raw = new MemoryStore().createFuseFileSystem(), controller = new AbortController();
    await writeFuseFile(raw, "/file", Uint8Array.of(1));
    await writeFuseFile(raw, "/other", Uint8Array.of(1));
    const other = await openFuseFile(raw, "/other", { flag: "r", access: "readwrite" });
    const failure = new Error(action);
    let remaining = Infinity, pending: Promise<number> | undefined;
    const scoped = scopeFuseFileSystem(raw, () => {
      if (--remaining !== 0) return;
      if (action === "grow") pending = raw.write!(other.ino, other.fh, 0n, new Uint8Array(5));
      else if (action === "abort") controller.abort(failure);
      else if (action === "decorate") raw.readdir = async () => { throw failure; };
      else throw failure;
    }, controller.signal);
    const quota = createQuotaFuseFileSystem(scoped, { maxBytes: 4 });
    const file = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
    try {
      await quota.write!(file.ino, file.fh, 0n, Uint8Array.of(2));
      remaining = 5;
      await assert.rejects(quota.write!(file.ino, file.fh, 0n, Uint8Array.of(3)),
        action === "grow" ? { code: "ENOSPC" } : error => error === failure);
      await pending;
      assert.deepEqual(await readFuseFile(raw, "/file"), Uint8Array.of(2));
    } finally { await file.release(); await other.release(); await quota.destroy(); await scoped.destroy(); await raw.destroy(); }
  });
}

test("cached census resumes after private snapshots and retained unlinked files retire", async () => {
  const raw = new MemoryStore().createFuseFileSystem();
  await writeFuseFile(raw, "/file", Uint8Array.of(1));
  const quota = createQuotaFuseFileSystem(raw, { maxBytes: 3 });
  const file = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
  let snapshot: FuseFileHandle | undefined;
  try {
    await quota.write!(file.ino, file.fh, 0n, Uint8Array.of(2));
    snapshot = await quota.openSnapshot!(file.ino);
    await quota.write!(file.ino, file.fh, 0n, Uint8Array.of(3, 4));
    await assert.rejects(quota.append!(file.ino, file.fh, Uint8Array.of(5)), { code: "ENOSPC" });
    assert.deepEqual(await quota.read(file.ino, snapshot, 0n, 1), Uint8Array.of(2));
    await quota.release(file.ino, snapshot); snapshot = undefined;
    await quota.append!(file.ino, file.fh, Uint8Array.of(5));
    await removeFusePath(raw, "/file");
    await writeFuseFile(raw, "/other", Uint8Array.of(6));
    await assert.rejects(quota.write!(file.ino, file.fh, 0n, Uint8Array.of(7)), { code: "ENOSPC" });
    await file.release();
    await writeFuseFile(quota, "/new", Uint8Array.of(7, 8));
    assert.deepEqual(await readFuseFile(raw, "/new"), Uint8Array.of(7, 8));
  } finally {
    if (snapshot !== undefined) await quota.release(file.ino, snapshot);
    await file.release(); await quota.destroy(); await raw.destroy();
  }
});

test("cached admissions preserve generic scan charges as retained files change", async () => {
  const charges = async (decorated: boolean) => {
    const raw = new MemoryStore().createFuseFileSystem();
    await writeFuseFile(raw, "/file", Uint8Array.of(1));
    await writeFuseFile(raw, "/other", Uint8Array.of(1));
    if (decorated) { const readdir = raw.readdir; raw.readdir = (...args) => readdir(...args); }
    let calls = 0;
    const scope = scopeFuseFileSystem(raw, () => { calls++; }, new AbortController().signal);
    const quota = createQuotaFuseFileSystem(scope, { maxBytes: 8 });
    const file = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
    const other = await openFuseFile(quota, "/other", { flag: "r", access: "readwrite" });
    const counts: number[] = [];
    try {
      for (let index = 0; index < 4; index++) {
        if (index === 2) await removeFusePath(raw, "/other");
        if (index === 3) await other.release();
        calls = 0;
        await quota.write!(file.ino, file.fh, 0n, Uint8Array.of(index));
        counts.push(calls);
      }
      return counts;
    } finally { await other.release(); await file.release(); await quota.destroy(); await scope.destroy(); await raw.destroy(); }
  };
  assert.deepEqual(await charges(false), await charges(true));
});
