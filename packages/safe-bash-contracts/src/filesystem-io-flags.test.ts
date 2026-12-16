import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { openCommandFile } from "./filesystem-descriptor.js";

const bytes = (value: string) => new TextEncoder().encode(value);

test("command descriptors apply filesystem I/O guards before truncating output", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/file", bytes("keep"));
    const entry = await fs.lookup(fs.root, bytes("file"));
    try { await fs.link!(entry.ino, fs.root, bytes("alias")); }
    finally { await fs.forget(entry.ino, 1); }
    const context = { fs, signal: new AbortController().signal, outputBudget: "independent" as const };
    await assert.rejects(async () => {
      const file = await openCommandFile(context, "/file", { flag: "w", ioFlags: new Set(["nolinks"]) });
      await file.release();
    }, { code: "EMLINK" });
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("keep"));
    const file = await openCommandFile(context, "/file", { flag: "r", ioFlags: new Set(["noatime"]) });
    try {
      const before = await file.getattr();
      assert.deepEqual(await file.read(0n, 4), bytes("keep"));
      assert.equal((await file.getattr()).atimeNs, before.atimeNs);
    } finally { await file.release(); }
  } finally { await fs.destroy(); }
});
