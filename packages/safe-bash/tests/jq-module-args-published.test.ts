import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createJqCommand } from "../src/commands/jq/index.js";

test("bundled jq exposes invocation arguments in loaded modules", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/m.jq", new TextEncoder().encode("def f: $ARGS;"));
  let stdout = "";
  let stderr = "";
  const result = await createJqCommand().execute({
    command: "jq", args: ["-nc", "-L", "/", 'include "m"; f'],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.equal(stdout, '{"positional":[],"named":{}}\n');
});
