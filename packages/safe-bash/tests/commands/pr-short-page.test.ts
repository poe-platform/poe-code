import assert from "node:assert/strict";
import { test } from "node:test";
import { createPrCommand } from "../../src/commands/pr/index.js";
import { toByteSource } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("bundled pr accepts empty and nonempty input on a double-spaced one-line page", async () => {
 for (const [input, expected] of [["", ""], ["x\ny\n", "x\n\ny\n\n"]] as const) {
  let stdout = "", stderr = "";
  const { exitCode } = await createPrCommand().execute({
   command: "pr", args: ["-d", "-l", "1"], cwd: "/", env: { LC_ALL: "C", TZ: "UTC0" },
   fs: createMemoryFuseFileSystem(), stdin: toByteSource(input),
   stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
   stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
   signal: new AbortController().signal,
  });
  assert.deepEqual({ stdout, stderr, exitCode }, { stdout: expected, stderr: "", exitCode: 0 });
 }
});
