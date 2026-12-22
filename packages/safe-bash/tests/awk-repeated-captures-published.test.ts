import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createAwkCommand } from "../src/commands/awk/index.js";

test("bundled awk reports the last participating inner capture and clears absent groups", async () => {
  const fs = createMemoryFuseFileSystem();
  const argumentValues = createCommandArguments([
    'BEGIN { match("aba", /(a(b)?)+/, m); print length(m),m[1],m[1,"start"],m[2],m[2,"start"],m[2,"length"]; match("aaa", /(a(b)?)+/, m); print length(m),(2 in m),((2,"start") in m) }',
  ]);
  let stdout = "", stderr = "";
  try {
    const result = await createAwkCommand().execute({
      command: "awk", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal(stdout, "9 a 3 b 2 1\n6 0 0\n");
  } finally {
    await fs.destroy();
  }
});
