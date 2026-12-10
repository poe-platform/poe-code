import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";

for (const mode of ["eval", "eval-all"]) for (const [expression, perDocument, together] of [
  ["select(false) | 1", "1\n1\n1\n", "1\n"],
  ['select(false) | "x"', '"x"\n"x"\n"x"\n', '"x"\n'],
  ["select(false) | true", "true\ntrue\ntrue\n", "true\n"],
  ["select(false) | null", "null\nnull\nnull\n", "null\n"],
  ["select(false) | -2", "-2\n-2\n-2\n", "-2\n"],
  ["select(false) | 1.5", "1.5\n1.5\n1.5\n", "1.5\n"],
  ["1 | [filename,fileIndex,documentIndex]", '["",0,0]\n["",0,0]\n["",0,0]\n', undefined],
  [".a | 1 | [filename,fileIndex,documentIndex]", '["",0,0]\n["",0,0]\n["",0,0]\n', undefined],
  [".a | 1 | path", "[]\n[]\n[]\n", undefined],
  ["1 | . + 2", "3\n3\n3\n", undefined],
  ["1 | [.]", "[1]\n[1]\n[1]\n", undefined],
  [".a | documentIndex", "0\n1\n0\n", undefined],
  [".a as $x | select(false) | $x", "1\n2\n3\n", undefined],
] as const) test(`yq ${mode} literal context: ${expression}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.yml", new TextEncoder().encode("a: 1\n---\na: 2\n"));
  await writeFuseFile(fs, "/b.yml", new TextEncoder().encode("a: 3\n"));
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments([mode, "-ojson", "-I0", expression, "/a.yml", "/b.yml"]),
    cwd: "/", env: {}, fs: fs, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual({code: result.exitCode, stdout, stderr}, {code: 0, stdout: mode === "eval-all" ? together ?? perDocument : perDocument, stderr: ""});
});

test("yq fresh literals preserve YAML numeric spelling on empty input", async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(["select(false) | 1.20"]),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual({code: result.exitCode, stdout, stderr}, {code: 0, stdout: "1.20\n", stderr: ""});
});
