import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirFusePath, readFuseFile, removeFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, standardCommands } from "../../src/index.js";

for (const [removedAlias, command] of [
  [false, "cd ../side"],
  [true, "cd ../side"],
  [true, "shopt -s cdable_vars; destination=../side; cd destination"],
] as const) {
  test(`logical cd fallback publishes the physical directory (removedAlias=${removedAlias}, ${command})`, async t => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work/dir/sub", { recursive: true });
    await mkdirFusePath(fs, "/work/other");
    await symlinkFusePath(fs, "dir/sub", "/work/deep");
    await symlinkFusePath(fs, "../other", "/work/dir/side");
    const shell = new Shell({ fs, cwd: "/work" }).use(standardCommands());
    t.after(() => shell.dispose());
    const session = shell.createSession();
    const entered = await session.exec("cd deep");
    assert.equal(entered.exitCode, 0);
    assert.equal(entered.stderr, "");
    if (removedAlias) await removeFusePath(fs, "/work/deep");

    const fallback = await session.exec(command);
    assert.equal(fallback.exitCode, 0);
    assert.equal(fallback.stderr, "");
    assert.equal(fallback.stdout, command.startsWith("shopt") ? "../side\n" : "");
    assert.equal(fallback.state?.cwd, "/work/other");
    assert.equal(fallback.state?.variables?.PWD, "/work/other");
    assert.equal(fallback.state?.variables?.OLDPWD, "/work/deep");

    const parent = await session.exec("cd .. && pwd && printf marker > marker");
    assert.equal(parent.exitCode, 0);
    assert.equal(parent.stderr, "");
    assert.equal(parent.stdout, "/work\n");
    assert.equal(parent.state?.cwd, "/work");
    assert.equal(parent.state?.variables?.PWD, "/work");
    assert.equal(parent.state?.variables?.OLDPWD, "/work/other");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/marker")), "marker");
  });
}
