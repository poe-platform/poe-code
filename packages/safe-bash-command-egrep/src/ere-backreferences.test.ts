import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createEgrepCommand } from "./index.js";

// GNU grep 3.11 -E, LC_ALL=C: stdout, stderr, and status.
for (const [args, input, expected, status] of [
  [[String.raw`(a)\1`], "aa\nab\n", "aa\n", 0],
  [[String.raw`(a)\1`], "ab\n", "", 1],
  [["-o", String.raw`(a|aa)\1`], "aaaa\n", "aaaa\n", 0],
  [["-x", String.raw`(a)\1`], "aa\naab\n", "aa\n", 0],
  [["-i", String.raw`(a)\1`], "aA\nab\n", "aA\n", 0],
  [["[[.a.]]"], "a\nb\n", "a\n", 0],
  [["[[=a=]]"], "a\nb\n", "a\n", 0],
  [["a|b"], "a\nb\nc\n", "a\nb\n", 0],
] as const) test(`egrep ${args.join(" ")}`, async () => {
  const values = createCommandArguments([...args]);
  let stdout = "", stderr = "";
  const result = await createEgrepCommand().execute({
    command: "egrep", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C" },
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  assert.deepEqual({ stdout, stderr, status: result.exitCode }, { stdout: expected, stderr: "", status });
});
