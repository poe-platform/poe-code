import assert from "node:assert/strict";
import { test } from "vitest";
import { MemoryFileSystem } from "../src/fs/memory/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { readFuseFile, resolveFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { renameFusePath, linkFusePath, symlinkFusePath, removeFusePath, setattrFusePath } from "../src/fs/fuse-path-mutations.js";

const bytes = (text: string) => new TextEncoder().encode(text);

async function fixture() {
  const memory = new MemoryFileSystem();
  await memory.mkdir("/build/sub", { recursive: true });
  await memory.mkdir("/outside");
  await memory.writeFile("/source.zip", bytes("archive"));
  await memory.writeFile("/outside/file", bytes("secret"));
  await memory.writeFile("/build/file", bytes("original"));
  const backing = memory.fuse!, root = await resolveFusePath(backing, "/build");
  const fs = scopeFuseFileSystem(backing, () => {}, new AbortController().signal, { writableRoots: [root] });
  return { memory, backing, root, fs };
}

test("writable inode roots preserve full reads and confine write acquisitions", async () => {
  const { memory, backing, root, fs } = await fixture();
  try {
    assert.deepEqual(await readFuseFile(fs, "/source.zip"), bytes("archive"));
    await writeFuseFile(fs, "/build/new", bytes("created"));
    await assert.rejects(writeFuseFile(fs, "/outside/file", bytes("changed")), { code: "EACCES" });
    await assert.rejects(writeFuseFile(fs, "/outside/new", bytes("changed")), { code: "EACCES" });
    const outside = await resolveFusePath(fs, "/outside/file");
    await assert.rejects(fs.open(outside.ino, { access: "readwrite" }), { code: "EACCES" });
    const read = await fs.open(outside.ino, { access: "read" });
    await assert.rejects(fs.write!(outside.ino, read, 0n, bytes("changed")), { code: "EACCES" });
    assert.deepEqual(await fs.read(outside.ino, read, 0n, 10), bytes("secret"));
    await fs.release(outside.ino, read); await outside.forget();
    assert.deepEqual(await memory.readFile("/build/new"), bytes("created"));
    assert.deepEqual(await memory.readFile("/outside/file"), bytes("secret"));
  } finally { await fs.destroy(); await root.forget(); await backing.destroy(); }
});

test("write-root lookup and stat advertise mutation support only inside writable roots", async () => {
  const { backing, root, fs } = await fixture();
  try {
    for (const path of ["/", "/outside", "/build", "/build/sub"]) {
      const entry = await resolveFusePath(fs, path);
      try {
        const writable = path === "/build" || path === "/build/sub";
        for (const stat of [entry.attr, await fs.getattr(entry.ino)]) {
          for (const feature of ["treeRemoval", "treeCleanup", "anonymousFiles", "atomicPublication", "preserveIdentityPublication"] as const) {
            assert.equal(stat[feature], writable, `${path}: ${feature}`);
          }
        }
      } finally { await entry.forget(); }
    }
  } finally { await fs.destroy(); await root.forget(); await backing.destroy(); }
});

test("write roots reject symlink escapes and mutations on either side outside the root", async () => {
  const { memory, backing, root, fs } = await fixture();
  try {
    await symlinkFusePath(fs, "/outside", "/build/escape");
    await assert.rejects(writeFuseFile(fs, "/build/escape/file", bytes("changed")), { code: "EACCES" });
    await assert.rejects(renameFusePath(fs, "/outside/file", "/build/moved"), { code: "EACCES" });
    await assert.rejects(renameFusePath(fs, "/build/file", "/outside/moved"), { code: "EACCES" });
    await assert.rejects(linkFusePath(fs, "/outside/file", "/build/linked"), { code: "EACCES" });
    await assert.rejects(removeFusePath(fs, "/outside/file"), { code: "EACCES" });
    await assert.rejects(setattrFusePath(fs, "/outside/file", { mode: 0o777 }), { code: "EACCES" });
    await renameFusePath(fs, "/build/file", "/build/moved");
    assert.deepEqual(await memory.readFile("/build/moved"), bytes("original"));
    assert.deepEqual(await memory.readFile("/outside/file"), bytes("secret"));
  } finally { await fs.destroy(); await root.forget(); await backing.destroy(); }
});

test("write-root publication rejects a child directory moved outside before commit", async () => {
  const { memory, backing, root, fs } = await fixture();
  const parent = await resolveFusePath(fs, "/build/sub");
  try {
    const source = { async *[Symbol.asyncIterator]() {
      yield bytes("first");
      await memory.rename("/build/sub", "/outside/moved");
      yield bytes("last");
    } };
    await assert.rejects(fs.publish!(parent.ino, bytes("new"), source, { expected: null }), { code: "EAGAIN" });
    await assert.rejects(memory.stat("/outside/moved/new"), { code: "ENOENT" });
  } finally { await parent.forget(); await fs.destroy(); await root.forget(); await backing.destroy(); }
});

test("borrowed writable root keeps its binding guards without consuming caller ownership", async () => {
  const { memory, backing, root, fs } = await fixture();
  try {
    const created = await fs.create!(root.ino, bytes("direct"), { flag: "wx" });
    await fs.release(created.ino, created.fh); await fs.forget(created.ino, 1);
    await memory.rename("/build", "/outside/held");
    await memory.mkdir("/build");
    await assert.rejects(fs.create!(root.ino, bytes("late"), { flag: "wx" }), { code: "EAGAIN" });
    await assert.rejects(fs.publish!(root.ino, bytes("late"), { async *[Symbol.asyncIterator]() { yield bytes("x"); } }, { expected: null }), { code: "EAGAIN" });
    assert.deepEqual(await memory.readdir("/build"), []);
    await assert.rejects(memory.stat("/outside/held/late"), { code: "ENOENT" });
  } finally {
    await fs.destroy();
    assert.equal((await backing.getattr(root.ino)).type, "directory");
    await root.forget(); await backing.destroy();
  }
});

test("write confinement cannot be bypassed by a nested scope or by supplying foreign handles", async () => {
  const { backing, root, fs } = await fixture();
  const outside = await resolveFusePath(backing, "/outside/file");
  const handle = await backing.open(outside.ino, { access: "write" });
  const nested = scopeFuseFileSystem(fs, () => {}, new AbortController().signal);
  try {
    await assert.rejects(fs.write!(outside.ino, handle, 0n, bytes("x")), { code: "EBADF" });
    await assert.rejects(writeFuseFile(nested, "/outside/file", bytes("changed")), { code: "EACCES" });
    await writeFuseFile(nested, "/build/nested", bytes("allowed"));
  } finally {
    await nested.destroy(); await fs.destroy();
    await backing.release(outside.ino, handle); await outside.forget(); await root.forget(); await backing.destroy();
  }
});
