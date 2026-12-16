import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDateCommand } from "./index.js";
import { evalSyncDate } from "./date.js";

// GNU date reference outputs, shared by the asynchronous command and sync evaluator.
for (const [input, format, expected] of [
  ["9999-12-31", "%F", "9999-12-31\n"],
  ["10000-01-01", "%F %s", "+10000-01-01 253402300800\n"],
  ["@-377736739200", "%F", "-10000-01-01\n"],
  ["275760-09-13", "%F", "+275760-09-13\n"],
] as const) {
  test(`date accepts ${input} in async and sync execution`, async () => {
    const args = ["-u", "-d", input, `+${format}`];
    const values = createCommandArguments(args);
    let stdout = "", stderr = "";
    const result = await createDateCommand().execute({
      command: "date", args: values.args, argumentValues: values, cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
    assert.equal(evalSyncDate(args, undefined), expected);
  });
}
