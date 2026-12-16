import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createGrepCommand } from "./index.js";

// Recorded GNU grep 3.11, C locale. Check the public command with both engines.
for (const ergonomicRegex of [false, true]) {
  for (const [args, input, expected] of [
    [[String.raw`\(a\)\1`], "aa\nab\n", "aa\n"],
    [["-E", String.raw`(a)\1`], "aa\nab\n", "aa\n"],
    [[String.raw`\(a\)\1`], "ab\n", ""],
    [["-o", String.raw`\(a\|aa\)\1`], "aaaa\n", "aaaa\n"],
    [["-i", String.raw`\(a\)\1`], "aA\nab\n", "aA\n"],
    [["[[.a.]]"], "a\nb\n", "a\n"],
    [["-E", "[[=a=]]"], "a\nb\n", "a\n"],
    [["[a-c]"], "b\nz\n", "b\n"],
    [["-e", String.raw`\(a\)\1`, "-e", String.raw`\(b\)\1`], "aa\nbb\nab\n", "aa\nbb\n"],
  ] as const) test(`grep ${args.join(" ")} (ergonomicRegex: ${ergonomicRegex})`, async () => {
    let stdout = "", stderr = "";
    const result = await createGrepCommand({ ergonomicRegex }).execute({
      command: "grep", args, cwd: "/", env: { LC_ALL: "C" },
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(input),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ ...result, stdout, stderr }, {
      exitCode: expected ? 0 : 1, stdout: expected, stderr: "",
    });
  });
}
