import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";
import { neatoCommands } from "../../src/commands/neato/index.js";

test("bundled neato orients retained arrows from the supplied end marker", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(neatoCommands());
  try {
    const curves: number[][][] = [];
    for (const [marker, dx, dy] of [["150,25", 10, 0], ["140,35", 0, 10]] as const) {
      const result = await shell.exec("neato -n2 -Tjson", {
        stdin: `digraph G { a[pos="0,0"]; b[pos="180,30"]; a->b [pos="e,${marker} 30,10 70,20 110,30 140,25"]; }`
      });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const edge = JSON.parse(result.stdout).edges[0];
      const [tip, left, right]: number[][] = edge._hdraw_.find((op: { op: string }) => op.op === "P").points;
      assert.ok(Math.abs(tip![0]! - (left![0]! + right![0]!) / 2 - dx) < 0.01);
      assert.ok(Math.abs(tip![1]! - (left![1]! + right![1]!) / 2 - dy) < 0.01);
      curves.push(edge._draw_.find((op: { op: string }) => op.op === "b").points);
    }
    assert.equal(curves[0]!.length, 4);
    assert.deepEqual(curves[0], curves[1]);
  } finally {
    await shell.dispose();
  }
});
