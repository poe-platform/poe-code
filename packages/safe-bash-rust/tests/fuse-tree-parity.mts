import { linkFusePath, mkdirFusePath, readFuseFile, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "../../safe-fs/src/runtime-core.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../safe-fs/src/fs/memory/index.js";

const encode = (value: string) => new TextEncoder().encode(value);
for (const row of readFileSync(new URL("./fixtures/fuse-tree.tsv", import.meta.url), "utf8").trim().split("\n")) {
  test(`shared tree removal: ${row}`, async () => {
    const [mode, content, expected] = row.split("\t");
    const memory = createMemoryFuseFileSystem();
    await mkdirFusePath(memory, "/tree");
    if (content !== "empty") await writeFuseFile(memory, "/tree/a", encode("first"));
    if (content === "locked-child") {
      await mkdirFusePath(memory, "/tree/z");
      await writeFuseFile(memory, "/tree/z/file", encode("last"));
      await setattrFusePath(memory, "/tree/z", { mode: 0o500 });
    }
    await setattrFusePath(memory, "/tree", { mode: Number(mode) });
    const fs = memory;
    try {
      const tree = await fs.lookup(fs.root, encode("tree"));
      const removing = fs.removeTree!(fs.root, encode("tree"), { expected: tree.attr.revision! });
      if (expected === "OK") {
        await removing;
        await assert.rejects(statFusePath(memory, "/tree", { followFinal: false }), { code: "ENOENT" });
        assert.equal((await fs.getattr(tree.ino)).nlink, 0n);
      } else {
        await assert.rejects(removing, { code: expected });
        assert.deepEqual(await fs.getattr(tree.ino), tree.attr);
        await setattrFusePath(memory, "/tree", { mode: 0o700 });
        assert.deepEqual(await readFuseFile(memory, "/tree/a"), encode("first"));
        if (content === "locked-child") assert.deepEqual(await readFuseFile(memory, "/tree/z/file"), encode("last"));
      }
    } finally { await fs.destroy(); }
  });
}

test("retained tree deletion preserves hardlinks, handles and symlink targets", async () => {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/tree/sub", { recursive: true });
  await writeFuseFile(memory, "/tree/sub/file", encode("retained"));
  await linkFusePath(memory, "/tree/sub/file", "/alias");
  await mkdirFusePath(memory, "/outside");
  await writeFuseFile(memory, "/outside/file", encode("outside"));
  await symlinkFusePath(memory, "/outside", "/tree/link");
  const fs = memory;
  try {
    const tree = await fs.lookup(fs.root, encode("tree"));
    const sub = await fs.lookup(tree.ino, encode("sub"));
    const file = await fs.lookup(sub.ino, encode("file"));
    const fh = await fs.open(file.ino, { access: "readwrite" });
    const dh = await fs.opendir(tree.ino);
    await fs.removeTree!(fs.root, encode("tree"), { expected: tree.attr.revision! });
    assert.deepEqual(await readFuseFile(memory, "/outside/file"), encode("outside"));
    assert.deepEqual(await readFuseFile(memory, "/alias"), encode("retained"));
    assert.equal((await fs.getattr(file.ino, fh)).nlink, 1n);
    assert.equal((await fs.getattr(sub.ino)).nlink, 0n);
    await assert.rejects(fs.readdir(tree.ino, dh, 0n, 10), { code: "EAGAIN" });
    await mkdirFusePath(memory, "/tree/sub", { recursive: true });
    await writeFuseFile(memory, "/tree/sub/file", encode("replacement"));
    await fs.write!(file.ino, fh, 0n, encode("original"));
    assert.deepEqual(await readFuseFile(memory, "/alias"), encode("original"));
    assert.deepEqual(await readFuseFile(memory, "/tree/sub/file"), encode("replacement"));
  } finally { await fs.destroy(); }
});

test("tree guards, revision, cancellation and type refusals precede removal", async () => {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/tree");
  const fs = memory;
  try {
    const tree = await fs.lookup(fs.root, encode("tree"));
    await writeFuseFile(memory, "/tree/file", encode("data"));
    await assert.rejects(fs.removeTree!(fs.root, encode("tree"), { expected: tree.attr.revision! }), { code: "EAGAIN" });
    const current = await fs.getattr(tree.ino), controller = new AbortController(), cancelled = new Error("cancelled");
    controller.abort(cancelled);
    await assert.rejects(fs.removeTree!(fs.root, encode("tree"), { expected: current.revision!, signal: controller.signal }), error => error === cancelled);
    const file = await fs.lookup(tree.ino, encode("file"));
    await assert.rejects(fs.removeTree!(tree.ino, encode("file"), { expected: file.attr.revision! }), { code: "ENOTDIR" });
    await assert.rejects(fs.removeTree!(fs.root, encode("tree"), {
      expected: current.revision!, entries: [{ parent: fs.root, name: encode("tree"), expected: null }],
    }), { code: "EAGAIN" });
    assert.deepEqual(await readFuseFile(memory, "/tree/file"), encode("data"));
  } finally { await fs.destroy(); }
});
