import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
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
  [".a as $x | .b + $x", "11\n21\n12\n22\n"],
  [".a as $x | [$x]", "[1,1]\n[2,2]\n"],
  [".a as $x | (.b, $x)", "10\n20\n1\n10\n20\n2\n"],
  [". as $x | $x.a", "1\n2\n"],
  [".a as $x | $x | documentIndex", "0\n1\n"],
  [".a as $x | select(false) | $x", "1\n2\n"],
  ["(.a,.b) | . as $x | . + $x", "2\n4\n20\n40\n"],
  [".a as $x | [(.b as $y | $y), $x]", "[10,1,20,1]\n[10,2,20,2]\n"],
] as const) test(`yq eval-all sequence: ${expression}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(["eval-all", "-ojson", "-I0", expression]), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource("a: 1\nb: 10\n---\na: 2\nb: 20\n"), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, expected);
});

for (const [expression, expected] of [
  ["select(fileIndex == 0) | .a", "1\n2\n"],
  ["[fileIndex, documentIndex, .a]", "[0,0,1,0,1,2,1,0,3]\n"],
  ["select(fi == 1) | .a, select(fi == 0) | .b", "3\n10\n20\n"],
  ["select(fileIndex == 0) * select(fileIndex == 1)", '{"a":3,"b":30}\n{"a":3,"b":30}\n'],
  [". as $item ireduce ({}; . * $item)", '{"a":3,"b":30}\n'],
] as const) test(`yq eval-all file metadata: ${expression}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.yml", new TextEncoder().encode("a: 1\nb: 10\n---\na: 2\nb: 20\n"));
  await writeFuseFile(fs, "/b.yml", new TextEncoder().encode("a: 3\nb: 30\n"));
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(["eval-all", "-ojson", "-I0", expression, "/a.yml", "/b.yml"]), cwd: "/", env: {},
    fs: fs, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual({exitCode: result.exitCode, stdout, stderr}, {exitCode: 0, stdout: expected, stderr: ""});
});

for (const count of [200, 800]) test(`yq eval-all bounds ${count} collected values`, async () => {
  let stderr = "";
  const result = await createYqCommand({limits: {maxNodes: 100}}).execute({
    command: "yq", ...createCommandArguments(["ea", `[${Array(count).fill(".a").join(",")}]`]), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource("a: 1\n---\na: 2\n"), signal: new AbortController().signal,
    stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1);
  assert.match(stderr, /maxNodes/u);
});
