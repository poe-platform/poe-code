import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";

for (const [input, args, expected] of [
  ["[true, false]\n", ["any, all"], "true\nfalse\n"],
  ["a: 1\nb: 2\n", [".a, .b"], "1\n2\n"],
  ["a: 1\n---\na: 2\n", [".a, .a"], "1\n1\n---\n2\n2\n"],
  ["a: 1\n---\na: 2\n", ["-N", ".a, .a"], "1\n1\n2\n2\n"],
  ["a: 1\n---\na: 2\n", ["-ojson", ".a, .a"], "1\n1\n2\n2\n"],
  ["a: 1\n---\na: 2\n", ["select(.a == 2) | (.a, .a)"], "2\n2\n"],
  ["a: 1\n---\na: 2\n", ["[.a]"], "- 1\n- 2\n"],
  ["a: 1\n---\na: 2\n", ["eval-all", ".a, .a"], "1\n---\n2\n---\n1\n---\n2\n"],
  ["a: 1\n---\na: 2\n", [".a + 1"], "2\n---\n3\n"],
  ["a: 1\n---\na: 2\n", ["eval-all", ".a + 1"], "2\n2\n---\n3\n3\n"],
  ["a: 1\n---\na: 2\n", [".a | [.]"], "- 1\n---\n- 2\n"],
  ["a: 1\n---\na: 2\n", ["eval-all", ".a | [.]"], "- 1\n---\n- 2\n"],
  ["a: 1\n---\na: 2\n", [".a | type"], "!!int\n---\n!!int\n"],
  ["a: 1\n---\na: 2\n", ['{"a": .a}'], "a: 1\n---\na: 2\n"],
  ["a: 1\n---\na: 2\n", ["eval-all", "select(documentIndex == 1) | [.a], 0"], "- 2\n0\n0\n"],
  ["a: 1\n---\na: 2\n", ["eval-all", "select(documentIndex == 1) | .a, 0"], "2\n---\n0\n0\n"],
  ["a: 1\n---\na: 2\n", ["eval-all", "documentIndex + 1"], "1\n1\n2\n2\n"],
  ["a: 1\n---\na: 2\n", [".a | []"], "[]\n---\n[]\n"],
  ["a: 1\n---\na: 2\n", ["[]"], "[]\n[]\n"],
  ["a: 1\n---\na: 2\n", ["has(\"a\")"], "true\ntrue\n"],
  ["a: 1\n---\na: 2\n", ["keys"], "- a\n- a\n"],
  ["a: 1\n---\na: 2\n", ["type"], "!!map\n!!map\n"],
  ["a: 1\n---\na: 2\n", ["tag"], "!!map\n!!map\n"],
  ["a: 1\n---\na: 2\n", ["style"], "\n\n"],
  ["a: 1\n---\na: 2\n", ["head_comment"], "\n\n"],
  ["a:\n  b: 1\n---\na:\n  b: 2\n", [".a | has(\"b\")"], "true\n---\ntrue\n"],
  ["a:\n  b: 1\n---\na:\n  b: 2\n", [".a | keys"], "- b\n---\n- b\n"],
  ["a:\n  b: 1\n---\na:\n  b: 2\n", [".a | tag"], "!!map\n---\n!!map\n"],
  ["a:\n  b: 1\n---\na:\n  b: 2\n", [".a | style"], "\n---\n\n"],
  ["a:\n  b: 1\n---\na:\n  b: 2\n", [".a | head_comment"], "\n---\n\n"],
  ["a: 1\n---\na: 2\n", ["documentIndex"], "0\n1\n"],
  ["a: 1\n---\na: 2\n", ["1"], "1\n1\n"],
  ["a: 1\n---\na: 2\n", ["select(.a == 2) | .a, 0"], "0\n---\n2\n---\n0\n"],
] as const) test(`yq retains source document boundaries for ${args.join(" ")}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments([...args]), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, expected);
});
