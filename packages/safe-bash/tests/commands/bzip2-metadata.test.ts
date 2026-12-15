import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { bzip2Commands } from "../../src/commands/bzip2/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled bzip2 preserves file metadata through compression and decompression", async t => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode("metadata roundtrip\n");
  await writeFuseFile(fs, "/input", input);
  await setattrFusePath(fs, "/input", { mode: 0o7640, mtimeNs: 123456789000000000n });
  const original = await statFusePath(fs, "/input");
  const shell = new Shell({ fs }).use(bzip2Commands());
  t.after(() => shell.dispose());
  for (const [command, destination, source] of [
    ["bzip2 /input", "/input.bz2", "/input"],
    ["bunzip2 /input.bz2", "/input", "/input.bz2"],
  ] as const) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
    const stat = await statFusePath(fs, destination);
    for (const key of ["mtimeNs", "mode", "uid", "gid"] as const) assert.equal(stat[key], original[key], key);
    await assert.rejects(statFusePath(fs, source), { code: "ENOENT" });
  }
  assert.deepEqual(await readFuseFile(fs, "/input"), input);
});
