import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";

// Mike yq 4.53.3 expectations; the first ten also match 4.55.1. No native executable in tests.
const cases = [
  ["is_key", "false\n"],
  ["iskey", "false\n"],
  [".a | is_key", "false\n"],
  [".a | key | is_key", "true\n"],
  [".a[0] | key | is_key", "true\n"],
  ["[... | is_key]", "- false\n- true\n- false\n- false\n- false\n"],
  ["[... | select(is_key) | path]", "- - a\n"],
  [".a | key", "a\n"],
  [".a[0] | key", "0\n"],
  ["path", "[]\n"],
  [".a | key | iskey", "true\n"],
  ["[... | select(iskey) | path]", "- - a\n"],
  ['["cat"] | .[0] | key | is_key', "false\n"],
  ['{"key": "a"} | .key | is_key', "false\n"],
  ['{"a": 1} | .a | key | is_key', "true\n"],
  ['"a" | is_key', "false\n"],
  [".a | key | is_key | is_key", "false\n"],
] as const;

for (const [expression, expected] of cases) test(`yq key metadata: ${expression}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "", live = 0;
  try {
    const result = await createYqCommand().execute({
      command: "yq", ...createCommandArguments([expression, "-"]), fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: toByteSource("a: [cat, dog]\n"),
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(live, 0);
    assert.deepEqual([result.exitCode, stdout, stderr], [0, expected, ""]);
  } finally { await fs.destroy(); }
});
