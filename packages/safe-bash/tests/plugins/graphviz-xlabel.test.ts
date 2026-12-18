import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDotCommand } from "../../src/commands/dot/index.js";

test("bundled dot renders external labels and bounds their placement work", async () => {
  for (const maxLayoutCost of [100_000_000, 1]) {
    const command = createDotCommand({ limits: { maxLayoutCost } });
    let stdout = "", stderr = "";
    const result = await command.execute({
      command: "dot",
      args: createCommandArguments(["-Tsvg"]).args,
      cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      stdin: toByteSource(maxLayoutCost === 1
        ? "digraph { a [xlabel=EXTERNAL] }"
        : 'digraph { a [label=MAIN, xlabel="外部 🦋"]; a -> b [label="", xlabel=EXTERNAL] }'),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal
    });
    if (maxLayoutCost === 1) {
      assert.equal(result.exitCode, 1);
      assert.ok(stderr.includes("layout cost limit exceeded"));
      assert.equal(stdout, "");
    } else {
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      for (const label of ["MAIN", "外部 🦋", "EXTERNAL"])
        assert.ok(stdout.includes(`>${label}</text>`), label);
      assert.ok(!stdout.includes("NaN"));
      assert.ok(!stdout.includes("Infinity"));
    }
  }
});
