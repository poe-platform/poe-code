import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, readlinkFusePath, statFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { fixture, run } from "./helpers.js";

for (const alias of [false, true]) {
  test(`ln -sf preserves the same entry through ${alias ? "a parent symlink" : "a direct path"}`, async () => {
    const fs = await fixture({ "real/a": "precious" });
    await symlinkFusePath(fs, "real", "/work/sym");
    const result = await run("ln", ["-sf", "/work/real/a", alias ? "/work/sym/a" : "/work/real/a"], { fs });
    assert.equal(result.exitCode, 1);
    assert.equal((await statFusePath(fs, "/work/real/a", { followFinal: false })).type, "file");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/real/a")), "precious");
  });
}

for (const cwd of ["/a", "/a/b"]) {
  test(`rmdir -p removes absolute ancestors past cwd ${cwd}`, async () => {
    const fs = await fixture();
    await mkdirFusePath(fs, "/a/b/c", { recursive: true });
    const result = await run("rmdir", ["-p", "/a/b/c"], { fs, cwd });
    assert.equal(result.exitCode, 0, result.stderr);
    for (const path of ["/a/b/c", "/a/b", "/a"]) await assert.rejects(statFusePath(fs, path), { code: "ENOENT" });
    assert.equal((await statFusePath(fs, "/")).type, "directory");
  });
}

test("ln -sf permits a dangling source and distinct symlink entries", async () => {
  const fs = await fixture({ target: "old" });
  assert.equal((await run("ln", ["-sf", "missing/entry", "target"], { fs })).exitCode, 0);
  assert.equal(await readlinkFusePath(fs, "/work/target"), "missing/entry");
  await symlinkFusePath(fs, "target", "/work/alias");
  assert.equal((await run("ln", ["-sf", "target", "alias"], { fs })).exitCode, 0);
  assert.equal(await readlinkFusePath(fs, "/work/alias"), "target");
});
