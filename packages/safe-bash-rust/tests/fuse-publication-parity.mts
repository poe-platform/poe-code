import { linkFusePath, mkdirFusePath, readFuseFile, scopeFuseFileSystem, renameFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "../../safe-fs/src/runtime-core.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../safe-fs/src/fs/memory/index.js";
const encode = (value: string) => new TextEncoder().encode(value);
async function* chunks() { yield encode("new"); yield encode(" data"); }
for (const row of readFileSync(new URL("./fixtures/fuse-publication.tsv", import.meta.url), "utf8").trim().split("\n")) {
  test(`shared publication: ${row}`, async () => {
    const [kind, expectation, operation, outcome] = row.split("\t");
    const memory = createMemoryFuseFileSystem(), fs = memory;
    if (kind === "file") await writeFuseFile(memory, "/entry", encode("old"));
    else if (kind === "symlink") await symlinkFusePath(memory, "missing", "/entry");
    else if (kind === "directory") await mkdirFusePath(memory, "/entry");
    try {
      const original = kind === "absent" ? undefined : await fs.lookup(fs.root, encode("entry"));
      const expected = expectation === "absent" ? null : original!.attr.revision!;
      if (expectation === "stale") await writeFuseFile(memory, "/entry", encode("foreign"));
      const before = original && await fs.getattr(original.ino);
      const publication = fs.publish!(fs.root, encode("entry"), chunks(), { expected, preserveIdentity: operation === "preserve" });
      if (outcome === "OK") {
        const published = await publication;
        assert.deepEqual(await readFuseFile(memory, "/entry"), encode("new data"));
        if (original) assert.equal(published.ino === original.ino, operation === "preserve");
      } else {
        await assert.rejects(publication, { code: outcome });
        if (original) assert.deepEqual(await fs.getattr(original.ino), before);
      }
    } finally { await fs.destroy(); }
  });
}

test("publication retains moved parent after forget and remains private through producer calls", async () => {
  const memory = createMemoryFuseFileSystem(), fs = memory;
  await mkdirFusePath(memory, "/parent");
  try {
    const parent = await fs.lookup(fs.root, encode("parent"));
    const source = (async function* () {
      await fs.forget(parent.ino, 1); await renameFusePath(memory, "/parent", "/moved"); await mkdirFusePath(memory, "/parent");
      yield encode("data");
      await assert.rejects(statFusePath(memory, "/moved/file", { followFinal: false }), { code: "ENOENT" });
    })();
    await fs.publish!(parent.ino, encode("file"), source, { expected: null });
    assert.deepEqual(await readFuseFile(memory, "/moved/file"), encode("data"));
    await assert.rejects(statFusePath(memory, "/parent/file", { followFinal: false }), { code: "ENOENT" });
    await assert.rejects(fs.getattr(parent.ino), { code: "EBADF" });
  } finally { await fs.destroy(); }
});

for (const conflict of ["destination", "companion", "ancestor"]) test(`publication late ${conflict} conflict is atomic`, async () => {
  const memory = createMemoryFuseFileSystem(), fs = memory;
  await mkdirFusePath(memory, "/parent"); await writeFuseFile(memory, "/parent/file", encode("old")); await writeFuseFile(memory, "/companion", encode("keep"));
  try {
    const parent = await fs.lookup(fs.root, encode("parent")), file = await fs.lookup(parent.ino, encode("file"));
    const companion = await fs.lookup(fs.root, encode("companion"));
    const source = (async function* () {
      yield encode("new");
      if (conflict === "destination") await writeFuseFile(memory, "/parent/file", encode("foreign"));
      else if (conflict === "companion") await writeFuseFile(memory, "/companion", encode("foreign"));
      else await renameFusePath(memory, "/parent", "/moved");
    })();
    await assert.rejects(fs.publish!(parent.ino, encode("file"), source, {
      expected: file.attr.revision!, remove: [{ parent: fs.root, name: encode("companion"), expected: companion.attr.revision! }],
      ancestors: [{ parent: fs.root, name: encode("parent"), ino: parent.ino }],
    }), { code: "EAGAIN" });
    assert.deepEqual(await readFuseFile(memory, conflict === "ancestor" ? "/moved/file" : "/parent/file"), encode(conflict === "destination" ? "foreign" : "old"));
    assert.deepEqual(await readFuseFile(memory, "/companion"), encode(conflict === "companion" ? "foreign" : "keep"));
  } finally { await fs.destroy(); }
});

for (const backup of [false, true]) test(`publication backup=${backup} preserves correct retained identity`, async () => {
  const memory = createMemoryFuseFileSystem(), fs = memory;
  await writeFuseFile(memory, "/file", encode("old")); await linkFusePath(memory, "/file", "/alias"); await writeFuseFile(memory, "/backup", encode("keep"));
  try {
    const entry = await fs.lookup(fs.root, encode("file")), oldBackup = await fs.lookup(fs.root, encode("backup"));
    const fh = await fs.open(entry.ino, { access: "readwrite" });
    const published = await fs.publish!(fs.root, encode("file"), chunks(), {
      expected: entry.attr.revision!, preserveIdentity: !backup,
      ...(backup ? { backup: { parent: fs.root, name: encode("backup"), expected: oldBackup.attr.revision! } } : {}),
      mode: 0o640, atimeNs: -123000000n, mtimeNs: 456000000n,
    });
    assert.equal(published.ino === entry.ino, !backup);
    assert.deepEqual([published.attr.mode, published.attr.atimeNs, published.attr.mtimeNs], [0o100640, -123000000n, 456000000n]);
    assert.deepEqual(await fs.read(entry.ino, fh, 0n, 20), encode(backup ? "old" : "new data"));
    await fs.write!(entry.ino, fh, 0n, encode("xxx"));
    assert.deepEqual(await readFuseFile(memory, "/backup"), encode(backup ? "old" : "keep"));
    assert.deepEqual(await readFuseFile(memory, "/file"), encode(backup ? "new data" : "xxx data"));
  } finally { await fs.destroy(); }
});

for (const destroying of [false, true]) test(`pending producer cancellation (destroy=${destroying})`, async t => {
  const memory = createMemoryFuseFileSystem();
  t.after(() => memory.destroy());
  const fs = scopeFuseFileSystem(memory, () => {}, new AbortController().signal);
  const controller = new AbortController();
  let acquired!: () => void;
  const started = new Promise<void>(resolve => { acquired = resolve; });
  let closes = 0;
  const source = { [Symbol.asyncIterator]() { return { next() { acquired(); return new Promise<IteratorResult<Uint8Array>>(() => {}); }, async return() { closes++; return { done: true as const, value: undefined }; } }; } };
  const publishing = fs.publish!(fs.root, encode("file"), source, { expected: null, signal: controller.signal });
  const failed = assert.rejects(publishing, destroying ? { code: "EBADF" } : /cancelled/);
  await started;
  if (destroying) await fs.destroy(); else controller.abort(new Error("cancelled"));
  await failed;
  assert.equal(closes, 1);
  await assert.rejects(statFusePath(memory, "/file", { followFinal: false }), { code: "ENOENT" });
  await fs.destroy();
});

test("publication size refusal stops producer pulls and closes it once", async () => {
  const memory = createMemoryFuseFileSystem(), fs = memory;
  let pulls = 0, closes = 0;
  const source = { [Symbol.asyncIterator]() { return { async next() { pulls++; return { done: false, value: encode(pulls === 1 ? "abc" : "d") }; }, async return() { closes++; return { done: true as const, value: undefined }; } }; } };
  await assert.rejects(fs.publish!(fs.root, encode("file"), source, { expected: null, maxBytes: 3 }), { code: "EFBIG" });
  assert.equal(pulls, 2); assert.equal(closes, 1);
  await assert.rejects(statFusePath(memory, "/file", { followFinal: false }), { code: "ENOENT" });
  await fs.destroy();
});

test("producer failure precedes target conflict and source cleanup is not reported twice", async () => {
  const memory = createMemoryFuseFileSystem(), fs = memory;
  await writeFuseFile(memory, "/file", encode("old"));
  let pulls = 0;
  const source = { [Symbol.asyncIterator]() { return { async next() { pulls++; throw new Error("producer"); }, async return(): Promise<IteratorResult<Uint8Array>> { throw new Error("cleanup"); } }; } };
  await assert.rejects(fs.publish!(fs.root, encode("file"), source, { expected: null }), /producer/);
  assert.equal(pulls, 1);
  assert.deepEqual(await readFuseFile(memory, "/file"), encode("old"));
  await fs.destroy();
});

test("destruction cancels pending producer cleanup without repeating its read failure", async t => {
  const memory = createMemoryFuseFileSystem();
  t.after(() => memory.destroy());
  const fs = scopeFuseFileSystem(memory, () => {}, new AbortController().signal);
  let closing!: () => void;
  const started = new Promise<void>(resolve => { closing = resolve; });
  const source = { [Symbol.asyncIterator]() { return {
    async next(): Promise<IteratorResult<Uint8Array>> { throw new Error("producer"); },
    return() { closing(); return new Promise<IteratorResult<Uint8Array>>(() => {}); },
  }; } };
  const publishing = fs.publish!(fs.root, encode("file"), source, { expected: null });
  const rejected = assert.rejects(publishing, /producer/);
  await started;
  await fs.destroy();
  await rejected;
  await assert.rejects(statFusePath(memory, "/file", { followFinal: false }), { code: "ENOENT" });
});
