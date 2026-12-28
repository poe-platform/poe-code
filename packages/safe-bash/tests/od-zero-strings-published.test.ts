import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createOdCommand } from "../src/commands/od/index.js";

test("bundled od includes empty strings and stops at the byte limit", { timeout: 1000 }, async () => {
  const fs = createMemoryFuseFileSystem();
  const argumentValues = createCommandArguments(["-S0", "-N4"]);
  let stdout = "", stderr = "";
  try {
    const result = await createOdCommand().execute({
      command: "od", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs,
      stdin: toByteSource("\0A\0\0ignored\0"), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal(stdout, "0000000 \n0000001 A\n0000003 \n");
  } finally {
    await fs.destroy();
  }
});
