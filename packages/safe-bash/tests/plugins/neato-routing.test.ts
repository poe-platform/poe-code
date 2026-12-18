import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createNeatoCommand } from "../../src/commands/neato/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("bundled neato retains compass routing and places loop labels outside nodes", async () => {
  const paths: string[] = [];
  for (const endpoints of ["a:n -- b:s", "a:s -- b:n"]) {
    let stdout = "",
      stderr = "";
    const result = await createNeatoCommand().execute({
      command: "neato",
      args: createCommandArguments(["-Tjson"]).args,
      cwd: "/",
      env: {},
      fs: createMemoryFuseFileSystem(),
      signal: new AbortController().signal,
      stdin: toByteSource(`graph { label="${"W".repeat(100)}"; ${endpoints}; a -- a [label=loop] }`),
      stdout: {
        async write(bytes) {
          stdout += new TextDecoder().decode(bytes);
        }
      },
      stderr: {
        async write(bytes) {
          stderr += new TextDecoder().decode(bytes);
        }
      }
    });
    assert.equal(result.exitCode, 0);
    assert.equal(stderr, "");
    const graph = JSON.parse(stdout);
    assert.ok(Number(graph.bb.split(",")[2]) >= 100 * 14 * 0.944);
    paths.push(graph.edges[0].pos);
    assert.notEqual(graph.edges[1].lp, graph.objects[0].pos);
  }
  assert.notEqual(paths[0], paths[1]);
});
