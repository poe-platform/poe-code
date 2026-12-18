import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";

// Go regexp/syntax specifies ASCII Perl classes and word boundaries.
for (const [expression, input, expected] of [
  [String.raw`test("^\\d+$")`, "١", "false\n"],
  [String.raw`test("^\\w+$")`, "猫", "false\n"],
  [String.raw`test("^\\s$")`, "\u00a0", "false\n"],
  [String.raw`test("\\b猫\\b")`, "猫", "false\n"],
  [String.raw`test("^\\w+$")`, "a_9", "true\n"],
  [String.raw`test("(?i)^\\w+$")`, "ſK", "true\n"],
  [String.raw`test("^\\p{L}+$")`, "猫", "true\n"],
  [String.raw`match("\\ba\\b").string`, "猫a猫", "a\n"],
  [String.raw`sub("\\w"; "x")`, "猫a猫", "猫x猫\n"],
] as const) {
  test(`yq ASCII regex: ${expression} on ${input}`, async () => {
    let stdout = "", stderr = "";
    const result = await createYqCommand().execute({
      command: "yq", ...createCommandArguments([expression]), cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(JSON.stringify(input)),
      signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual([result.exitCode, stdout, stderr], [0, expected, ""]);
  });
}
