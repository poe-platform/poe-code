import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem, lineEndingCommands, Shell } from "../../src/index.js";

for (const maxWork of [5000, 7000]) {
  test(`bundled line-ending publication enforces work budget: ${maxWork}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const bytes = new Uint8Array(2048).fill(65);
    await writeFuseFile(fs, "/input", bytes);
    const shell = new Shell({ fs }).use(lineEndingCommands({ limits: { maxWork, maxOutputBytes: bytes.length } }));
    try {
      const result = await shell.exec("dos2unix -n /input /output");
      assert.equal(result.exitCode, maxWork === 5000 ? 1 : 0, result.stderr);
      assert.deepEqual(await readFuseFile(fs, "/input"), bytes);
      if (maxWork === 5000) {
        assert.match(result.stderr, /work limit exceeded/);
        await assert.rejects(statFusePath(fs, "/output"), { code: "ENOENT" });
      } else assert.deepEqual(await readFuseFile(fs, "/output"), bytes);
    } finally { await shell.dispose(); }
  });
}
