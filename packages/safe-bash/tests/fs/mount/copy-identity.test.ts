import { linkFusePath, readFuseFile, statFusePath, symlinkFusePath, writeFuseFile, type FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { runCopy } from "./identity-authority-review/implementation/support.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { openRealFuseFileSystem } from "../../../src/fs/real/index.js";

const sentinel = new TextEncoder().encode("alias sentinel\n");

for (const alias of ["same-path", "hardlink", "symlink"] as const) {
  test(`cp across mounts rejects a real ${alias} alias without touching source bytes`, async (context) => {
    const root = await mkdtemp(fileURLToPath(new URL(".real-copy-identity-", import.meta.url)));
    context.after(() => rm(root, { recursive: true, force: true }));
    const left = await openRealFuseFileSystem(root);
    const right = await openRealFuseFileSystem(root);
    context.after(() => Promise.all([left.destroy(), right.destroy()]).then(() => {}));
    await writeFuseFile(left, "/file", sentinel);
    const destination = alias === "same-path" ? "/file" : "/alias";
    if (alias === "hardlink") await linkFusePath(left, "/file", destination);
    if (alias === "symlink") await symlinkFusePath(left, "/file", destination);
    const sourceStat = await statFusePath(left, "/file");
    const targetStat = await statFusePath(right, destination);
    assert.equal(sourceStat.dev, targetStat.dev);
    assert.equal(sourceStat.ino, targetStat.ino);
    const mount = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/left",core:left,readOnly:false},{path:"/right",core:right,readOnly:false}]);
    const result = await runCopy(mount, "/left/file", `/right${destination}`);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /same file/u);
    assert.deepEqual(await readFuseFile(left, "/file"), sentinel, "source bytes survive rejected copy");
    assert.deepEqual(await readFuseFile(right, destination), sentinel, "alias bytes survive rejected copy");
  });
}

function collidingMetadata(backend: FuseFileSystem): FuseFileSystem {
  const lookup = backend.lookup.bind(backend);
  const getattr = backend.getattr.bind(backend);
  backend.lookup = async (...args) => {
    const entry = await lookup(...args);
    return { ...entry, attr: { ...entry.attr, dev: 7n, ino: 11n } };
  };
  backend.getattr = async (...args) => ({ ...await getattr(...args), dev: 7n, ino: 11n });
  return backend;
}

test("cross-mount copy does not treat unrelated synthetic dev/ino collisions as identity", async () => {
  const left = collidingMetadata(createMemoryFuseFileSystem());
  const right = collidingMetadata(createMemoryFuseFileSystem());
  await writeFuseFile(left, "/file", sentinel);
  await writeFuseFile(right, "/file", new TextEncoder().encode("unrelated destination\n"));
  assert.equal((await statFusePath(left, "/file")).dev, (await statFusePath(right, "/file")).dev);
  assert.equal((await statFusePath(left, "/file")).ino, (await statFusePath(right, "/file")).ino);
  const mount = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/left",core:left,readOnly:false},{path:"/right",core:right,readOnly:false}]);
  const result = await runCopy(mount, "/left/file", "/right/file");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readFuseFile(left, "/file"), sentinel);
  assert.deepEqual(await readFuseFile(right, "/file"), sentinel);
});
