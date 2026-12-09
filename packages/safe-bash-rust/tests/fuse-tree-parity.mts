import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { MemoryFileSystem } from "../../safe-fs/src/fs/memory/index.js";

const encode = (value: string) => new TextEncoder().encode(value);
for (const row of readFileSync(new URL("./fixtures/fuse-tree.tsv", import.meta.url), "utf8").trim().split("\n")) {
  test(`shared tree removal: ${row}`, async () => {
    const [mode, content, expected] = row.split("\t");
    const memory = new MemoryFileSystem();
    await memory.mkdir("/tree");
    if (content !== "empty") await memory.writeFile("/tree/a", encode("first"));
    if (content === "locked-child") {
      await memory.mkdir("/tree/z");
      await memory.writeFile("/tree/z/file", encode("last"));
      await memory.chmod("/tree/z", 0o500);
    }
    await memory.chmod("/tree", Number(mode));
    const fs = memory.fuse!;
    try {
      const tree = await fs.lookup(fs.root, encode("tree"));
      const removing = fs.removeTree!(fs.root, encode("tree"), { expected: tree.attr.revision! });
      if (expected === "OK") {
        await removing;
        await assert.rejects(memory.lstat("/tree"), { code: "ENOENT" });
        assert.equal((await fs.getattr(tree.ino)).nlink, 0n);
      } else {
        await assert.rejects(removing, { code: expected });
        assert.deepEqual(await fs.getattr(tree.ino), tree.attr);
        await memory.chmod("/tree", 0o700);
        assert.deepEqual(await memory.readFile("/tree/a"), encode("first"));
        if (content === "locked-child") assert.deepEqual(await memory.readFile("/tree/z/file"), encode("last"));
      }
    } finally { await fs.destroy(); }
  });
}

test("retained tree deletion preserves hardlinks, handles and symlink targets", async () => {
  const memory = new MemoryFileSystem();
  await memory.mkdir("/tree/sub", { recursive: true });
  await memory.writeFile("/tree/sub/file", encode("retained"));
  await memory.link("/tree/sub/file", "/alias");
  await memory.mkdir("/outside");
  await memory.writeFile("/outside/file", encode("outside"));
  await memory.symlink("/outside", "/tree/link");
  const fs = memory.fuse!;
  try {
    const tree = await fs.lookup(fs.root, encode("tree"));
    const sub = await fs.lookup(tree.ino, encode("sub"));
    const file = await fs.lookup(sub.ino, encode("file"));
    const fh = await fs.open(file.ino, { access: "readwrite" });
    const dh = await fs.opendir(tree.ino);
    await fs.removeTree!(fs.root, encode("tree"), { expected: tree.attr.revision! });
    assert.deepEqual(await memory.readFile("/outside/file"), encode("outside"));
    assert.deepEqual(await memory.readFile("/alias"), encode("retained"));
    assert.equal((await fs.getattr(file.ino, fh)).nlink, 1n);
    assert.equal((await fs.getattr(sub.ino)).nlink, 0n);
    await assert.rejects(fs.readdir(tree.ino, dh, 0n, 10), { code: "EAGAIN" });
    await memory.mkdir("/tree/sub", { recursive: true });
    await memory.writeFile("/tree/sub/file", encode("replacement"));
    await fs.write!(file.ino, fh, 0n, encode("original"));
    assert.deepEqual(await memory.readFile("/alias"), encode("original"));
    assert.deepEqual(await memory.readFile("/tree/sub/file"), encode("replacement"));
  } finally { await fs.destroy(); }
});

test("tree guards, revision, cancellation and type refusals precede removal", async () => {
  const memory = new MemoryFileSystem();
  await memory.mkdir("/tree");
  const fs = memory.fuse!;
  try {
    const tree = await fs.lookup(fs.root, encode("tree"));
    await memory.writeFile("/tree/file", encode("data"));
    await assert.rejects(fs.removeTree!(fs.root, encode("tree"), { expected: tree.attr.revision! }), { code: "EAGAIN" });
    const current = await fs.getattr(tree.ino), controller = new AbortController(), cancelled = new Error("cancelled");
    controller.abort(cancelled);
    await assert.rejects(fs.removeTree!(fs.root, encode("tree"), { expected: current.revision!, signal: controller.signal }), error => error === cancelled);
    const file = await fs.lookup(tree.ino, encode("file"));
    await assert.rejects(fs.removeTree!(tree.ino, encode("file"), { expected: file.attr.revision! }), { code: "ENOTDIR" });
    await assert.rejects(fs.removeTree!(fs.root, encode("tree"), {
      expected: current.revision!, entries: [{ parent: fs.root, name: encode("tree"), expected: null }],
    }), { code: "EAGAIN" });
    assert.deepEqual(await memory.readFile("/tree/file"), encode("data"));
  } finally { await fs.destroy(); }
});
