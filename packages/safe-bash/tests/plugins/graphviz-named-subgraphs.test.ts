import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/shell.js";
import { dotCommands } from "../../src/commands/dot/index.js";

test("bundled dot reopens named clusters and bounds the retained edge product", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(dotCommands({ limits: { maxEdges: 2 } }));
  t.after(() => shell.dispose());
  const result = await shell.exec("dot -Tjson", {
    stdin: "digraph { subgraph cluster_x { node[color=red]; a } subgraph cluster_x { b } -> c }"
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  const graph = JSON.parse(result.stdout);
  assert.equal(graph._subgraph_cnt, 1);
  assert.equal(graph.objects[0].name, "cluster_x");
  assert.deepEqual(graph.objects[0].nodes, [1, 2]);
  assert.equal(graph.objects[2].name, "b");
  assert.equal(graph.objects[2].color, "red");
  assert.deepEqual(graph.edges.map((edge: { tail: number; head: number }) => [edge.tail, edge.head]),
    [[1, 3], [2, 3]]);
  const rejected = await shell.exec("dot -Tcanon", {
    stdin: "digraph { subgraph s { a; b } subgraph s { d } -> c }"
  });
  assert.equal(rejected.exitCode, 1);
  assert.ok(rejected.stderr.includes("edge limit exceeded"));
});
