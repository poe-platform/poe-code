import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDotCommand } from "../../src/commands/dot/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("bundled dot expands comma lists and rejects products over the edge budget", async () => {
  for (const maxEdges of [4, 3]) {
    let stdout = "", stderr = "";
    const result = await createDotCommand({ limits: { maxEdges } }).execute({
      command: "dot", args: createCommandArguments(["-Tdot_json"]).args,
      cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      signal: new AbortController().signal,
      stdin: toByteSource("digraph { a,b -> c,d }"),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    if (maxEdges === 4) {
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const graph = JSON.parse(stdout);
      assert.deepEqual(graph.edges.map(({ tail, head }: { tail: number; head: number }) => [tail, head]),
        [[0, 2], [0, 3], [1, 2], [1, 3]]);
    } else {
      assert.equal(result.exitCode, 1);
      assert.equal(stdout, "");
      assert.equal(stderr, "dot: edge limit exceeded\n");
    }
  }
});
