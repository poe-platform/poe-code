import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";

for (const [expression, expected] of [
  [".a, .b", "1\n2\n10\n20\n"],
  ["(.a, .b) | . + 1", "2\n3\n11\n21\n"],
  ["[.a, .b]", "[1,10,2,20]\n"],
  ["[documentIndex, .a]", "[0,1,1,2]\n"],
  [".a | [.]", "[1]\n[2]\n"],
  ["[.a] | .[]", "1\n2\n"],
  ["[.a | [.]]", "[[1],[2]]\n"],
  ["[.]", '[{"a":1,"b":10},{"a":2,"b":20}]\n'],
  ["[]", "[]\n"],
  [".a | []", "[]\n[]\n"],
  ["select(documentIndex == 1) | [.a,.b]", "[2,20]\n"],
  ["select(documentIndex == 1) | .a, .b", "2\n10\n20\n"],
  [".a + .b", "11\n21\n12\n22\n"],
  [".a + 1", "2\n2\n3\n3\n"],
] as const) test(`yq eval-all sequence: ${expression}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(["eval-all", "-ojson", "-I0", expression]), cwd: "/", env: {},
    fs: createMemoryFileSystem(), stdin: toByteSource("a: 1\nb: 10\n---\na: 2\nb: 20\n"), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, expected);
});
