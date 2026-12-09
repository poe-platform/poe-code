import assert from "node:assert/strict";
import { test, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { mkdirFusePath, setattrFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseDirectory, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";

for (const path of ["/", "/dir"]) {
  test(`directory names require read and search permission: ${path}`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    if (path !== "/") await mkdirFusePath(fs, path);
    const prefix = path === "/" ? "/" : `${path}/`;
    await writeFuseFile(fs, `${prefix}file`, Uint8Array.of(1));
    assert.deepEqual((await readFuseDirectory(fs, path)).map(entry => new TextDecoder().decode(entry.name)), ["file"]);
    await setattrFusePath(fs, path, { mode: 0o111 });
    await assert.rejects(readFuseDirectory(fs, path), { code: "EACCES" });
    await setattrFusePath(fs, path, { mode: 0o444 });
    await assert.rejects(statFusePath(fs, `${prefix}missing`), { code: "EACCES" });
  });
}
