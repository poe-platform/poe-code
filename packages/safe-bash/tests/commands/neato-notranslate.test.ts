import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";
import { neatoCommands } from "../../src/commands/neato/index.js";

test("bundled neato honors notranslate in JSON and plain reports", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(neatoCommands());
  const stdin = 'graph { notranslate=true; a [pos="2,3!"]; b [pos="7,5!"]; a -- b; }';
  try {
    const json = await shell.exec("neato -Tjson", { stdin });
    assert.equal(json.exitCode, 0, json.stderr);
    assert.deepEqual(
      JSON.parse(json.stdout).objects.map((node: { pos: string }) => node.pos),
      ["-180,-72", "180,72"]
    );
    const plain = await shell.exec("neato -Tplain", { stdin });
    assert.equal(plain.exitCode, 0, plain.stderr);
    assert.deepEqual(
      plain.stdout
        .split("\n")
        .filter((line) => line.startsWith("node "))
        .map((line) => line.split(" ").slice(2, 4)),
      [
        ["-2.5", "-1"],
        ["2.5", "1"]
      ]
    );
  } finally {
    await shell.dispose();
  }
});
