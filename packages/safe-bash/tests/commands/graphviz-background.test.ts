import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createDotCommands, createNeatoCommands } from "../../src/commands/graphviz/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

for (const [command, color, literal] of [["dot", "gold", "#ffd700"], ["neato", "green", "#00ff00"]]) {
  test(`bundled ${command} renders X11 backgrounds through the selected engine`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, commands: new CommandRegistry([...createDotCommands(), ...createNeatoCommands()]) });
    try {
      for (const [value, file] of [[color, "named.png"], [literal, "literal.png"]]) {
        const result = await shell.exec(`${command} -Tpng -Gbgcolor='${value}' -o /${file}`, { stdin: "digraph { a -> b }" });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
      }
      assert.deepEqual(await readFuseFile(fs, "/named.png"), await readFuseFile(fs, "/literal.png"));
    } finally {
      await shell.dispose();
    }
  });
}
