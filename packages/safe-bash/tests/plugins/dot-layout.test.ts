import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/shell.js";
import { dotCommands } from "../../src/commands/dot/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("bundled dot honors graph layout and rejects excess neato work", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), cwd: "/" }).use(dotCommands());
  try {
    const graph = "graph { a -- b; b -- c; c -- a }";
    const selected = await shell.exec("dot -Tjson -Kdot", {
      stdin: "graph { layout=neato; a -- b; b -- c; c -- a }"
    });
    const neato = await shell.exec("dot -Tjson -Kneato", { stdin: graph });
    const layered = await shell.exec("dot -Tjson", { stdin: graph });
    for (const result of [selected, neato, layered]) {
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
    }
    const positions = (stdout: string) => JSON.parse(stdout).objects.map((node: { pos: string }) => node.pos);
    assert.deepEqual(positions(selected.stdout), positions(neato.stdout));
    assert.notDeepEqual(positions(selected.stdout), positions(layered.stdout));
    const denied = await shell.exec("dot -Tjson", {
      stdin: "graph { layout=neato; maxiter=1000000000; a -- b }"
    });
    assert.equal(denied.exitCode, 1);
    assert.equal(denied.stdout, "");
    assert.match(denied.stderr, /graph layout cost limit exceeded/);
  } finally {
    await shell.dispose();
  }
});
