import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createOdCommand } from "../src/commands/od/index.js";

for (const [args, input, expected] of [
  [["-S0", "-N4"], "\0A\0\0ignored\0", "0000000 \n0000001 A\n0000003 \n"],
  [["-S3", "-j4", "-N3"], "abc\0def\0", "0000004 def\n"],
] as const) {
  test(`bundled od handles string byte limits with ${args.join(" ")}`, { timeout: 1000 }, async () => {
    const fs = createMemoryFuseFileSystem();
    const argumentValues = createCommandArguments([...args]);
    let stdout = "", stderr = "";
    try {
      const result = await createOdCommand().execute({
        command: "od", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs,
        stdin: toByteSource(input), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.equal(stdout, expected);
    } finally {
      await fs.destroy();
    }
  });
}
