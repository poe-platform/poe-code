import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createMoreCommand } from "./index.js";

for (const [input, stdout, stderr, exitCode] of [
  ["aaab\na+b\ntail\n", "a+b\ntail\n", "", 0],
  ["aaab\ntail\n", "aaab\ntail\n", "more: Pattern not found\n", 1],
] satisfies [string, string, string, number][]) {
  test(`more entry point uses basic search expressions: status ${exitCode}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let output = "", errors = "";
    const result = await createMoreCommand().execute({
      command: "more", args: ["+/^a+b$"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(input),
      stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ stdout: output, stderr: errors, exitCode: result.exitCode }, { stdout, stderr, exitCode });
  });
}
