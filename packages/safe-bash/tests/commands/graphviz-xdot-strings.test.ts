import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createDotCommands, createNeatoCommands } from "../../src/commands/graphviz/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled dot and neato preserve leading U+FEFF in retained text and fonts", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, commands: new CommandRegistry([...createDotCommands(), ...createNeatoCommands()]) });
  const drawing = "F 12 8 -\uFEFFtitle T 1 2 0 10 11 -\uFEFF\uFEFFtitle";
  const stdin = `digraph { a [_ldraw_="${drawing}"] }`;
  try {
    for (const command of ["dot", "neato"]) {
      const result = await shell.exec(`${command} -Txdot_json`, { stdin });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout).objects[0]._ldraw_, [
        { op: "F", size: 12, face: "\uFEFFtitle" },
        { op: "T", pt: [1, 2], align: "c", width: 10, text: "\uFEFF\uFEFFtitle" }
      ]);
      const retained = await shell.exec(`${command} -Tdot_json`, { stdin });
      assert.equal(retained.exitCode, 0, retained.stderr);
      assert.equal(JSON.parse(retained.stdout).objects[0]._ldraw_, drawing);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
