import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDotCommand } from "../../src/commands/dot/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("bundled dot renders and budgets edge endpoint labels", async () => {
  for (const maxOutputBytes of [16777216, 7]) {
    let stdout = "", stderr = "";
    const result = await createDotCommand({ limits: { maxOutputBytes } }).execute({
      command: "dot",
      args: createCommandArguments(["-Tsvg"]).args,
      cwd: "/",
      env: {},
      fs: createMemoryFuseFileSystem(),
      signal: new AbortController().signal,
      stdin: toByteSource('digraph { a -> b [headlabel=HEAD,taillabel=TAIL,label=MAIN,labelfontcolor=red] }'),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    if (maxOutputBytes === 7) {
      assert.equal(result.exitCode, 1);
      assert.equal(stdout, "");
      assert.ok(stderr.includes("endpoint label byte limit exceeded"), stderr);
    } else {
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      for (const label of ["HEAD", "TAIL", "MAIN"]) assert.ok(stdout.includes(`>${label}</text>`), label);
      assert.ok(stdout.includes('fill="#ff0000">HEAD</text>'));
      assert.ok(stdout.includes('fill="#ff0000">TAIL</text>'));
      assert.ok(stdout.includes('fill="#000000">MAIN</text>'));
    }
  }
});
