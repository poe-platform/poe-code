import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, Shell, standardCommands } from "../../../src/index.js";

for (const delimiter of [10, 0]) {
  test(`public sort owns named VFS Buffer fragments before advancing the source, delimiter=${delimiter}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from([98, 49, delimiter, 97, 49, delimiter]);
    await writeFuseFile(fs, "/input", input);
    const core = fs;
    const entry = await core.lookup(core.root, Buffer.from("input"));
    const original = core.read;
    const allocation = Buffer.alloc(12, 255);
    const view = allocation.subarray(5, 7);
    let reads = 0;
    core.read = async (ino, fh, offset, size, options) => {
      if (ino !== entry.ino) return original(ino, fh, offset, size, options);
      reads++;
      if (offset === BigInt(input.length)) { allocation.fill(0); return new Uint8Array(); }
      const chunk = input.subarray(Number(offset), Number(offset) + Math.min(view.length, size));
      view.set(chunk);
      return view.subarray(0, chunk.length);
    };
    const shell = new Shell({ fs: fs }).use(standardCommands());
    try {
      const result = await shell.exec(delimiter === 0 ? "sort -z /input" : "sort /input");
      assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
      assert.deepEqual(Buffer.from(result.stdoutBytes), Buffer.from([97, 49, delimiter, 98, 49, delimiter]));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), input);
      assert.ok(reads >= 3);
      assert.ok(allocation.every(byte => byte === 0));
    } finally { await core.forget(entry.ino, 1); await shell.dispose(); }
  });
}
