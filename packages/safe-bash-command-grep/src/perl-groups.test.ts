import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createGrepCommands } from "./index.js";

for (const [pattern, input, stdout, exitCode] of [
  [String.raw`\Aa\z`, "a\nAaz\naa\n", "a\n", 0],
  [String.raw`\Aa\z`, "Aaz\naa\n", "", 1],
  ["a++a", "aa\n", "", 1],
  ["a+a", "aa\n", "aa\n", 0],
  ["a++b", "aab\n", "aab\n", 0],
  ["(?>a|ab)c", "abc ac\n", "ac\n", 0],
  ["(?>a*)a", "aaa\n", "", 1],
  ["(a)?(?(1)b|c)", "ab c\n", "ab\nc\n", 0],
  ["(?(DEFINE)(?<x>a+))(?&x)b", "aaab\n", "aaab\n", 0],
  [String.raw`(a)\1`, "aa ab\n", "aa\n", 0],
] as const) {
  test(`grep -oP executes published Perl matching: ${pattern}`, async () => {
    const values = createCommandArguments(["-oP", pattern]);
    const output = { stdout: "", stderr: "" };
    const result = await createGrepCommands()[0]!.execute({
      command: "grep", args: values.args, argumentValues: values, cwd: "/work", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(input),
      stdout: { async write(bytes) { output.stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { output.stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ ...result, ...output }, { exitCode, stdout, stderr: "" });
  });
}
