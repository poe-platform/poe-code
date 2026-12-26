import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createBoundedRegexProvider } from "safe-bash-regex-engine/execution/bounded-provider";
import { createGrepCommand } from "./index.js";

for (const [flags, pattern, input, stdout, exitCode] of [
  [[], String.raw`a\n`, "a\nb\n", "", 1],
  [[], String.raw`a\nb`, "a\nb\n", "", 1],
  [[], String.raw`a[\n]b`, "a\nb\n", "", 1],
  [[], String.raw`a\n|b`, "a\nb\n", "b\n", 0],
  [[], String.raw`a\n?`, "a\nb\n", "a\n", 0],
  [[], String.raw`a\tb`, "a\tb\n", "a\tb\n", 0],
  [["-z"], String.raw`a\n`, "a\nb\0", "a\nb\0", 0],
  [["-zo"], String.raw`a\nb`, "a\nb\0", "a\nb\0", 0],
  [["-z"], String.raw`a[\n]b`, "a\nb\0", "a\nb\0", 0],
] as const) {
  for (const file of [false, true]) test(`grep -P ${flags.join(" ")} ${pattern}, file=${file}`, async () => {
    const fs = createMemoryFuseFileSystem();
    if (file) await writeFuseFile(fs, "/a", new TextEncoder().encode(input));
    const output = { stdout: "", stderr: "" };
    const result = await createGrepCommand().execute({
      command: "grep", args: ["-P", ...flags, pattern, ...(file ? ["/a"] : [])],
      cwd: "/", env: {}, fs, stdin: toByteSource(file ? "" : input),
      signal: new AbortController().signal,
      stdout: { async write(bytes) { output.stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { output.stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ ...result, ...output }, { exitCode, stdout, stderr: "" });
  });
}

for (const limit of ["maxInputBytes", "maxWork", "maxPatternBytes"] as const) {
  test(`grep -P newline matching retains ${limit}`, async () => {
    let stderr = "";
    const result = await createGrepCommand({ regexExecutor: createBoundedRegexProvider({ [limit]: 1 }) }).execute({
      command: "grep", args: ["-Pz", String.raw`a\nb`], cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource("a\nb\0"),
      signal: new AbortController().signal,
      stdout: { async write() { assert.fail("limited match must not produce output"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 2);
    assert.match(stderr, /limit exceeded/u);
  });
}
