import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createNeatoCommands } from "../../src/commands/graphviz/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled neato decodes retained gradient fills and strokes", async () => {
  const shell = new Shell({
    fs: createMemoryFuseFileSystem(),
    commands: new CommandRegistry(createNeatoCommands())
  });
  const drawing =
    "C 40 -[0 18 54 18 2 0 7 -#ff0000 1 7 -#0000ff] " +
    "c 52 -(27 18 8.11 27 18 32.45 2 0 7 -#ff0000 1 7 -#0000ff)";
  const stdin = `digraph { a [_draw_="${drawing}"] }`;
  try {
    const result = await shell.exec("neato -Txdot_json", { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const stops = [{ frac: 0, color: "#ff0000" }, { frac: 1, color: "#0000ff" }];
    assert.deepEqual(JSON.parse(result.stdout).objects[0]._draw_, [
      { op: "C", grad: "linear", p0: [0, 18], p1: [54, 18], stops },
      { op: "c", grad: "radial", p0: [27, 18, 8.11], p1: [27, 18, 32.45], stops }
    ]);
    const retained = await shell.exec("neato -Tdot_json", { stdin });
    assert.equal(retained.exitCode, 0, retained.stderr);
    assert.equal(JSON.parse(retained.stdout).objects[0]._draw_, drawing);
  } finally {
    await shell.dispose();
  }
});
