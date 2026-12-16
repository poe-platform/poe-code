import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDateCommand } from "./index.js";
import { evalSyncDate } from "./date.js";

for (const [name, input, resolution, fraction] of [
  ["current clock", [], undefined, "120"],
  ["custom clock resolution", [], 1, "120123456"],
  ["explicit timestamp", ["-d", "@0.120123456"], 1000, "120123"],
  ["streamed timestamp", ["-f", "-"], 1000, "120123"],
] as const) {
  test(`date percent formatting uses ${name} in async and sync execution`, async () => {
    let clockCalls = 0;
    const command = createDateCommand({ clock: () => { clockCalls++; return 120.123456; },
      ...(resolution === undefined ? {} : { clockResolutionNanoseconds: resolution }) });
    const args = ["-u", ...input, "+%5%|%%|%-N|%N"];
    const values = createCommandArguments(args);
    const stdin = new TextEncoder().encode("@0.120123456\n");
    let stdout = "", stderr = "";
    const result = await command.execute({
      command: "date", args: values.args, argumentValues: values, cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(stdin), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    const expected = `   %5%|%|${fraction}|120123456\n`;
    assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
    assert.equal(evalSyncDate(args, undefined, command.execute, undefined, undefined, stdin), expected);
    assert.equal(clockCalls, input.length === 0 ? 2 : 0);
  });
}
