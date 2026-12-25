import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseDirectory, readlinkFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { filesystemCommands } from "../../src/commands/filesystem.js";
import { agentCommands } from "../../src/plugins/index.js";
import { Shell } from "../../src/shell/index.js";
import { fixture, run } from "./helpers.js";

for (const symbolic of [false, true]) {
  for (const options of [
    ["-t", "d", "-t", "e"],
    ["-t", "d", "-t", "d"],
    ["-td", "-te"],
    ["--target-directory", "d", "--target-directory", "e"],
    ["--target-directory=d", "--target-directory=d"],
    ["-td", "--target-directory=e"],
    ["-vt", "d", "-vte"],
  ]) test(`ln rejects repeated target directories: ${symbolic ? "-s " : ""}${options.join(" ")}`, async context => {
    const fs = await fixture({ a: "source" });
    context.after(() => fs.destroy());
    await mkdirFusePath(fs, "/work/d");
    await mkdirFusePath(fs, "/work/e");
    const result = await run("ln", [...symbolic ? ["-s"] : [], ...options, "a"], { fs, commands: filesystemCommands() });
    // Recorded GNU coreutils 9.7 rejection, including identical directory values.
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "ln: multiple target directories specified\n");
    for (const directory of ["d", "e"]) assert.deepEqual(await readFuseDirectory(fs, `/work/${directory}`), []);
  });

  for (const options of [["-t", "d"], ["-td"], ["--target-directory", "d"], ["--target-directory=d"]]) {
    test(`ln preserves single target directory and -T conflicts: ${symbolic ? "-s " : ""}${options.join(" ")}`, async context => {
      const fs = await fixture({ a: "source" });
      context.after(() => fs.destroy());
      await mkdirFusePath(fs, "/work/d");
      const args = [...symbolic ? ["-s"] : [], ...options, "a"];
      for (const conflicting of [["-T", ...args], [...args, "-T"]]) {
        const result = await run("ln", conflicting, { fs, commands: filesystemCommands() });
        assert.equal(result.exitCode, 2);
        assert.equal(result.stderr, "ln: cannot combine --target-directory and --no-target-directory\n");
        assert.deepEqual(await readFuseDirectory(fs, "/work/d"), []);
      }
      const result = await run("ln", args, { fs, commands: filesystemCommands() });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      if (symbolic) assert.equal(await readlinkFusePath(fs, "/work/d/a"), "a");
      else assert.equal((await statFusePath(fs, "/work/d/a")).ino, (await statFusePath(fs, "/work/a")).ino);
    });
  }
}

test("ln rejects repeated target directories through the public Shell", async context => {
  const fs = await fixture({ a: "source" });
  await mkdirFusePath(fs, "/work/d");
  await mkdirFusePath(fs, "/work/e");
  const shell = new Shell({ fs, cwd: "/work" }).use(agentCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec("ln -st d --target-directory=e a");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "ln: multiple target directories specified\n");
  for (const directory of ["d", "e"]) assert.deepEqual(await readFuseDirectory(fs, `/work/${directory}`), []);
});
