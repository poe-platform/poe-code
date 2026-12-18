import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDotCommand } from "../../src/commands/dot/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("bundled dot rejects overflow and preserves finite SVG numbers", async () => {
  for (const [source, exitCode] of [
    ['digraph { a [width="1e308"] }', 1],
    ['digraph { a [penwidth="1e308"] }', 0]
  ] as const) {
    let stdout = "", stderr = "";
    const result = await createDotCommand().execute({
      command: "dot",
      args: createCommandArguments(["-Tsvg"]).args,
      cwd: "/",
      env: {},
      fs: createMemoryFuseFileSystem(),
      signal: new AbortController().signal,
      stdin: toByteSource(source),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, exitCode, stderr);
    if (exitCode) {
      assert.equal(stdout, "");
      assert.ok(stderr.includes("DOT geometry must be finite"));
    } else {
      assert.equal(stderr, "");
      assert.ok(stdout.includes('stroke-width="1e+308"'));
      assert.ok(!stdout.includes("Infinity"));
    }
  }
});
