import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";

for (const [key, tag, merge] of [
  ["<<", "!!merge", true],
  ['"<<"', "!!str", false],
  ["!!str <<", "!!str", false],
  ["!!merge <<", "!!merge", true],
  ["!custom <<", "!custom", false],
] as const) {
  const input = `a: &x {n: 1}\nb: {${key}: *x, m: 2}\n`;
  for (const [expression, expected] of [
    [".b.n", merge ? "1\n" : "null\n"],
    ["explode(.)", `a: {n: 1}\nb: {${merge ? "n: 1" : `${key}: {n: 1}`}, m: 2}\n`],
    [".b | keys | .[0] | tag", `${tag}\n`],
    [".", input],
    [".b.n = 3", merge ? `a: &x {n: 3}\nb: {${key}: *x, m: 2}\n` : `a: &x {n: 1}\nb: {${key}: *x, m: 2, n: 3}\n`],
  ]) test(`yq key ${key}: ${expression}`, async () => {
    let stdout = "", stderr = "";
    const result = await createYqCommand().execute({
      command: "yq", ...createCommandArguments(["--yaml-fix-merge-anchor-to-spec=true", expression!]),
      cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(input), signal: new AbortController().signal,
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.deepEqual([result.exitCode, stdout, stderr], [0, expected, ""]);
  });
}
