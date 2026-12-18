import assert from "node:assert/strict";
import test from "node:test";
import { linkFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { bzip2Commands } from "../../src/commands/bzip2/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

for (const decompress of [false, true]) {
  test(`bundled bzip2 ${decompress ? "-dk" : "-k"} refuses hardlinks unless forced`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).use(bzip2Commands());
    t.after(() => shell.dispose());
    const input = new TextEncoder().encode("hardlinked input\n");
    await writeFuseFile(fs, "/input", input);
    if (decompress) {
      const compressed = await shell.exec("bzip2 /input");
      assert.equal(compressed.exitCode, 0, compressed.stderr);
    }
    const source = decompress ? "/input.bz2" : "/input";
    const destination = decompress ? "/input" : "/input.bz2";
    const contents = await readFuseFile(fs, source);
    await linkFusePath(fs, source, "/other");
    const flags = decompress ? "-dk" : "-k";
    const refused = await shell.exec(`bzip2 ${flags} ${source}`);
    assert.equal(refused.exitCode, 1, refused.stderr);
    assert.equal(refused.stdout, "");
    assert.ok(refused.stderr.includes("input has multiple links (use -f)"), refused.stderr);
    await assert.rejects(statFusePath(fs, destination), { code: "ENOENT" });
    const forced = await shell.exec(`bzip2 ${flags}f ${source}`);
    assert.equal(forced.exitCode, 0, forced.stderr);
    assert.ok((await statFusePath(fs, destination)).size > 0n);
    for (const name of [source, "/other"]) {
      assert.deepEqual(await readFuseFile(fs, name), contents);
      assert.equal((await statFusePath(fs, name)).nlink, 2n);
    }
    if (decompress) assert.deepEqual(await readFuseFile(fs, destination), input);
  });
}
