import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";
import { neatoCommands } from "../../src/commands/neato/index.js";

test("bundled neato pins affirmative booleans and releases false", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(neatoCommands());
  try {
    for (const [pin, dx, dy] of [["YeS", 360, 144], ["false", 66.85, 26.74]] as const) {
      const result = await shell.exec("neato -Tjson", {
        stdin: `graph { a [pos="2,3", pin=${pin}]; b [pos="7,5", pin=${pin}]; a -- b; }`
      });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const [a, b]: number[][] = JSON.parse(result.stdout).objects.map(
        (node: { pos: string }) => node.pos.split(",").map(Number)
      );
      assert.ok(Math.abs(b![0]! - a![0]! - dx) < 0.01);
      assert.ok(Math.abs(b![1]! - a![1]! - dy) < 0.01);
    }
  } finally {
    await shell.dispose();
  }
});
