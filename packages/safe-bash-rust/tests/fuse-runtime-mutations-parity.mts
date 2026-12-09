import assert from "node:assert/strict";
import { test } from "node:test";
import { FsError } from "../../safe-fs/src/contracts/errors.js";
import { createMemoryFuseFileSystem } from "../../safe-fs/src/fs/memory/index.js";
import { readFuseFile, writeFuseFile, resolveFusePath } from "../../safe-fs/src/fs/fuse-runtime.js";
import { resolveFuseParent, mkdirFusePath, rmdirFusePath, removeFusePath, renameFusePath, linkFusePath, symlinkFusePath, setattrFusePath } from "../../safe-fs/src/fs/fuse-path-mutations.js";
const bytes = (value: string) => new TextEncoder().encode(value);

test("mutation parent retains authority after ancestor rename", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/dir");
  const target = await resolveFuseParent(fs, "/dir/file");
  await renameFusePath(fs, "/dir", "/moved");
  await mkdirFusePath(fs, "/dir");
  const created = await fs.create!(target.ino, target.name, { flag: "w", access: "write" });
  await fs.release(created.ino, created.fh); await fs.forget(created.ino, 1); await target.forget();
  assert.deepEqual(await readFuseFile(fs, "/moved/file"), new Uint8Array());
  await assert.rejects(readFuseFile(fs, "/dir/file"), { code: "ENOENT" });
  for (const [path, code] of [["/", "EBUSY"], ["/dir/.", "EINVAL"], ["/dir/..", "EINVAL"], ["", "ENOENT"]]) await assert.rejects(resolveFuseParent(fs, path), { code });
  await fs.destroy();
});
test("recursive mkdir follows symlinks and returns first created spelling", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/target");
  await symlinkFusePath(fs, "/target", "/link");
  const options = { recursive: true, mode: 0o750 };
  assert.deepEqual((await mkdirFusePath(fs, "/link/a/b/", options))?.bytes(), bytes("/link/a"));
  const entry = await resolveFusePath(fs, "/target/a/b");
  assert.equal(entry.attr.mode, 0o40750); await entry.forget();
  assert.equal(await mkdirFusePath(fs, "/link/a/b", options), undefined);
  await writeFuseFile(fs, "/file", new Uint8Array());
  await assert.rejects(mkdirFusePath(fs, "/file", options), { code: "EEXIST" });
  await assert.rejects(mkdirFusePath(fs, "/link"), { code: "EEXIST" });
  await assert.rejects(mkdirFusePath(fs, "/target/."), { code: "EINVAL" });
  await mkdirFusePath(fs, "/new/../leaf", options);
  const leaf = await resolveFusePath(fs, "/leaf"); await leaf.forget();
  await fs.destroy();
});
test("namespace mutations preserve link identity and removal never follows final symlinks", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/keep");
  await writeFuseFile(fs, "/keep/file", bytes("content"));
  await symlinkFusePath(fs, "/keep", "/link");
  await removeFusePath(fs, "/link", { recursive: true });
  assert.deepEqual(await readFuseFile(fs, "/keep/file"), bytes("content"));
  await linkFusePath(fs, "/keep/file", "/hard");
  await renameFusePath(fs, "/hard", "/é");
  assert.deepEqual(await readFuseFile(fs, "/é"), bytes("content"));
  await setattrFusePath(fs, "/é", { mode: 0o600 });
  const entry = await resolveFusePath(fs, "/keep/file"); assert.equal(entry.attr.mode, 0o100600); await entry.forget();
  await removeFusePath(fs, "/é");
  assert.deepEqual(await readFuseFile(fs, "/keep/file"), bytes("content"));
  await fs.destroy();
});
test("ordinary and conditional tree removal have distinct guards", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/tree/sub", { recursive: true });
  await writeFuseFile(fs, "/tree/sub/file", bytes("old"));
  const observed = await resolveFusePath(fs, "/tree");
  const expected = observed.attr.revision; await observed.forget();
  await writeFuseFile(fs, "/tree/new", bytes("new"));
  await assert.rejects(removeFusePath(fs, "/tree", { recursive: true, expected }), { code: "EAGAIN" });
  assert.deepEqual(await readFuseFile(fs, "/tree/new"), bytes("new"));
  await assert.rejects(removeFusePath(fs, "/tree"), { code: "EISDIR" });
  await removeFusePath(fs, "/tree", { recursive: true });
  await assert.rejects(resolveFusePath(fs, "/tree"), { code: "ENOENT" });
  await removeFusePath(fs, "/missing/child", { force: true });
  await fs.destroy();
});
test("trailing slashes and exclusive rename preserve entries on refusal", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", bytes("data")); await writeFuseFile(fs, "/other", bytes("other"));
  await mkdirFusePath(fs, "/empty");
  await assert.rejects(removeFusePath(fs, "/file/"), { code: "ENOTDIR" });
  await assert.rejects(renameFusePath(fs, "/file/", "/new"), { code: "ENOTDIR" });
  await assert.rejects(renameFusePath(fs, "/file", "/other", { noReplace: true }), { code: "EEXIST" });
  await assert.rejects(symlinkFusePath(fs, "/file", "/new/"), { code: "ENOTDIR" });
  await assert.rejects(linkFusePath(fs, "/file", "/new/"), { code: "ENOTDIR" });
  await rmdirFusePath(fs, "/empty");
  assert.deepEqual(await readFuseFile(fs, "/file"), bytes("data"));
  await fs.destroy();
});

for (const stage of ["open", "remove"]) test(`recursive removal continues after child disappears during ${stage}`, async () => {
  const raw = createMemoryFuseFileSystem();
  await mkdirFusePath(raw, "/tree/sub", { recursive: true });
  await writeFuseFile(raw, "/tree/last", bytes("data"));
  let sub: Parameters<typeof raw.opendir>[0] | undefined;
  const fs = { ...raw,
    async lookup(...args: Parameters<typeof raw.lookup>) { const entry = await raw.lookup(...args); if (new TextDecoder().decode(args[1]) === "sub") sub = entry.ino; return entry; },
    async opendir(...args: Parameters<typeof raw.opendir>) {
      if (stage === "open" && args[0] === sub) { await rmdirFusePath(raw, "/tree/sub"); throw new FsError("ENOENT"); }
      return raw.opendir(...args);
    },
    async rmdir(...args: Parameters<NonNullable<typeof raw.rmdir>>) {
    if (stage === "remove" && new TextDecoder().decode(args[1]) === "sub") await rmdirFusePath(raw, "/tree/sub");
    return raw.rmdir!(...args);
  } };
  await removeFusePath(fs, "/tree", { recursive: true });
  await assert.rejects(resolveFusePath(raw, "/tree"), { code: "ENOENT" });
  await raw.destroy();
});
test("cancelled recursive removal retires pending lookup ownership", async () => {
  const raw = createMemoryFuseFileSystem();
  await mkdirFusePath(raw, "/tree/sub", { recursive: true });
  await writeFuseFile(raw, "/tree/sub/first", bytes("data"));
  await writeFuseFile(raw, "/tree/sub/second", bytes("data"));
  const cancel = new AbortController();
  let lookups = 0, forgets = 0;
  const fs = { ...raw,
    async lookup(...args: Parameters<typeof raw.lookup>) { const entry = await raw.lookup(...args); lookups++; return entry; },
    async forget(...args: Parameters<typeof raw.forget>) { forgets += Number(args[1]); return raw.forget(...args); },
    async unlink(...args: Parameters<NonNullable<typeof raw.unlink>>) { const result = await raw.unlink!(...args); cancel.abort(); return result; },
  };
  await assert.rejects(removeFusePath(fs, "/tree", { recursive: true, signal: cancel.signal }), { name: "AbortError" });
  assert.equal(lookups, forgets);
  assert.deepEqual(await readFuseFile(raw, "/tree/sub/second"), bytes("data"));
  await raw.destroy();
});
test("recursive removal reopens bounded batches after namespace changes", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/tree");
  for (let i = 0; i < 150; i++) await writeFuseFile(fs, `/tree/${String(i).padStart(3, "0")}`, bytes("data"));
  await removeFusePath(fs, "/tree", { recursive: true });
  await assert.rejects(resolveFusePath(fs, "/tree"), { code: "ENOENT" });
  await fs.destroy();
});
