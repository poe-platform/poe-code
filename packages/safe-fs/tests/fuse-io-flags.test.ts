import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { openFuseFile, readFuseFile, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";

for (const scoped of [false, true]) test(`retained memory I/O flags preserve bytes and suppress only this handle's atime (scoped=${scoped})`, async () => {
  const backing = createMemoryFuseFileSystem();
  const fs = scoped ? scopeFuseFileSystem(backing, () => {}, new AbortController().signal) : backing;
  try {
    await writeFuseFile(fs, "/file", new TextEncoder().encode("abcd"));
    const file = await openFuseFile(fs, "/file", { flag: "r" });
    try {
      await fs.setattr!(file.ino, { atimeNs: 1n }, file.fh);
      await fs.setIoFlags!(file.ino, file.fh, new Set(["noatime", "direct", "nocache", "nonblock", "cio"]));
      assert.deepEqual(await fs.read(file.ino, file.fh, 1n, 2), new TextEncoder().encode("bc"));
      assert.equal((await fs.getattr(file.ino, file.fh)).atimeNs, 1n);
      assert.deepEqual(await readFuseFile(fs, "/file"), new TextEncoder().encode("abcd"));
      assert.notEqual((await fs.getattr(file.ino, file.fh)).atimeNs, 1n);
      const controller = new AbortController();
      controller.abort(false);
      await assert.rejects(fs.setIoFlags!(file.ino, file.fh, new Set(["noatime"]), { signal: controller.signal }), error => error === false);
    } finally { await file.release(); }
    await assert.rejects(fs.setIoFlags!(file.ino, file.fh, new Set(["noatime"])), { code: "EBADF" });
  } finally { await fs.destroy(); if (scoped) await backing.destroy(); }
});

test("open flags reject directory/link guards before truncation or creation", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/file", new TextEncoder().encode("keep"));
    const entry = await fs.lookup(fs.root, new TextEncoder().encode("file"));
    await fs.link!(entry.ino, fs.root, new TextEncoder().encode("alias"));
    await fs.forget(entry.ino, 1);
    for (const flag of ["nolinks", "directory"] as const) {
      await assert.rejects(openFuseFile(fs, "/file", { flag: "w", ioFlags: new Set([flag]) }), { code: flag === "nolinks" ? "EMLINK" : "ENOTDIR" });
      assert.deepEqual(await readFuseFile(fs, "/file"), new TextEncoder().encode("keep"));
    }
    await assert.rejects(openFuseFile(fs, "/absent", { flag: "w", ioFlags: new Set(["directory"]) }), { code: "ENOENT" });
    await assert.rejects(readFuseFile(fs, "/absent"), { code: "ENOENT" });
    const dir = await openFuseFile(fs, "/", { flag: "r", ioFlags: new Set(["directory"]) });
    try { await assert.rejects(fs.read(dir.ino, dir.fh, 0n, 1), { code: "EISDIR" }); }
    finally { await dir.release(); }
  } finally { await fs.destroy(); }
});

test("failed flag admission releases both the new handle and its lookup", async () => {
  const fs = createMemoryFuseFileSystem();
  const create = fs.create!, forget = fs.forget, release = fs.release;
  let created: Awaited<ReturnType<typeof create>> | undefined;
  let forgotten = 0, released = 0;
  const failure = new Error("unsupported controls");
  fs.create = async (...args) => created = await create(...args);
  fs.setIoFlags = async () => { throw failure; };
  fs.forget = async (...args) => { if (args[0] === created?.ino) forgotten += args[1]; await forget(...args); };
  fs.release = async (...args) => { if (args[1] === created?.fh) released++; await release(...args); };
  try {
    await assert.rejects(openFuseFile(fs, "/new", { flag: "wx", ioFlags: new Set(["direct"]) }), error => error === failure);
    assert.equal(released, 1);
    assert.equal(forgotten, 1);
  } finally { await fs.destroy(); }
});
