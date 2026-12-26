import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { filesystemCommands } from "../../src/commands/filesystem.js";
import { Shell } from "../../src/shell/index.js";
import { fixture, run } from "./helpers.js";

const commands = filesystemCommands().filter(command => command.name === "rm");

for (const option of ["--preserve-root", "--no-preserve-root"]) {
  test(`rm ${option} accepts ordinary recursive removal`, async t => {
    const fs = await fixture({ "d/a/f": "x", sentinel: "KEEP" });
    const shell = new Shell({ fs, cwd: "/work" }).register(commands[0]!);
    t.after(() => shell.dispose());
    const result = await shell.exec(`rm -r ${option} d`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    await assert.rejects(statFusePath(fs, "/work/d"), { code: "ENOENT" });
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/sentinel")), "KEEP");
  });

  for (const operand of ["/", ".", ".."]) {
    test(`rm ${option} retains protection for ${operand}`, async () => {
      const fs = await fixture({ "/sentinel": "ROOT", "d/a/f": "KEEP" });
      const result = await run("rm", ["-rfv", option, operand], { fs, commands });
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, `rm: EBUSY: refusing to remove root, '.' or '..' '${operand === "/" ? "/" : `/work/${operand}`}'\n`);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/sentinel")), "ROOT");
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/d/a/f")), "KEEP");
    });
  }

  test(`rm treats ${option} after -- as a filename`, async () => {
    const fs = await fixture({ [option]: "REMOVE", sentinel: "KEEP" });
    const result = await run("rm", ["--", option], { fs, commands });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    await assert.rejects(statFusePath(fs, `/work/${option}`), { code: "ENOENT" });
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/sentinel")), "KEEP");
  });
}
