import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";
import { neatoCommands } from "../../src/commands/neato/index.js";

test("bundled neato keeps each retained spline's arrow presence", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(neatoCommands());
  try {
    const result = await shell.exec("neato -n2 -Tjson", {
      stdin: 'digraph { a[pos="0,0"]; b[pos="180,30"]; a->b [pos="30,10 70,20 110,30 140,25"]; a->b [pos="e,150,25 30,10 70,20 110,30 140,25;e,140,35 30,10 70,70 110,70 140,25"]; }'
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const edges = JSON.parse(result.stdout).edges;
    assert.equal(edges[0]._hdraw_, undefined);
    assert.equal(edges[1]._hdraw_.filter((op: { op: string }) => op.op === "P").length, 2);
  } finally {
    await shell.dispose();
  }
});
