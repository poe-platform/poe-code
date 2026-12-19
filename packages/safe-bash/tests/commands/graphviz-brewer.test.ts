import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createDotCommands, createNeatoCommands } from "../../src/commands/graphviz/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

for (const [command, color, literal] of [["dot", "1", "#7fc97f"], ["neato", "/oranges9/9", "#7f2704"]] as const) {
  test(`bundled ${command} renders Brewer backgrounds through the selected engine`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, commands: new CommandRegistry([...createDotCommands(), ...createNeatoCommands()]) });
    try {
      for (const [value, file] of [[color, "palette"], [literal, "literal"]] as const) {
        const result = await shell.exec(`${command} -Gcolorscheme=accent3 -Gbgcolor='${value}' -Gsize='0.3,0.3!' -Tsvg -o /${file}.svg -Tpng -o /${file}.png`, { stdin: "digraph { a -> b }" });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
      }
      for (const format of ["svg", "png"]) {
        assert.deepEqual(await readFuseFile(fs, `/palette.${format}`), await readFuseFile(fs, `/literal.${format}`));
      }
    } finally {
      await shell.dispose();
    }
  });
}
