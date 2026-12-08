import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments,toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";

for (const mode of ["eval", "eval-all"]) for (const [body, expected] of [
  ["1 + 2", "3\n"], ['"x" + "y"', '"xy"\n'], ["1 - 2", "-1\n"],
  ["2 * 3", "6\n"], ["4 / 2", "2.0\n"], ["5 % 2", "1\n"],
  ["1 == 1", "true\n"], ["1 != 1", "false\n"], ["1 < 2", "true\n"],
  ["2 <= 2", "true\n"], ["2 > 1", "true\n"], ["2 >= 2", "true\n"],
  ["null // 3", "3\n"], ['false and ("x" - 1)', "false\n"], ['true or ("x" - 1)', "true\n"],
  [". + 1", ""], ["1 + .", ""], [". == null", ""], [". // 1", ""],
  [". or true", ""], [". and true", ""], ['. + ("x" - 1)', ""],
  ["1 == .", "false\n"], ["1 < .", "false\n"], ["true and .", "false\n"],
  ["false or .", "false\n"], ["true or .", "true\n"], ["false and .", "false\n"],
] as const) test(`yq ${mode} empty binary context: ${body}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments([mode, "-ojson", "-I0", `select(false) | (${body})`]),
    cwd: "/", env: {}, fs: createMemoryFileSystem().fuse!, stdin: toByteSource("a: 1\n---\na: 2\n"), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual({code: result.exitCode, stdout, stderr}, {code: 0, stdout: expected.repeat(mode === "eval" ? 2 : 1), stderr: ""});
});

for (const mode of ["eval", "eval-all"]) for (const [expression, expected, count] of [
  ["$missing + 1", "1\n", 2],
  ["$missing == $missing", "true\n", mode === "eval" ? 2 : 1],
  ["$missing <= $missing", "true\n", mode === "eval" ? 2 : 1],
  ["$missing < $missing", "false\n", mode === "eval" ? 2 : 1],
  ["($missing <= $missing) | [filename,fileIndex,documentIndex]", '["",0,0]\n', mode === "eval" ? 2 : 1],
  ["($missing < .a) | [filename,fileIndex,documentIndex]", '["-",0,0]\n["-",0,1]\n', 1],
  ["(.a < $missing) | [filename,fileIndex,documentIndex]", '["-",0,0]\n["-",0,1]\n', 1],
] as const) test(`yq ${mode} missing binary operands: ${expression}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments([mode, "-ojson", "-I0", expression]),
    cwd: "/", env: {}, fs: createMemoryFileSystem().fuse!, stdin: toByteSource("a: 1\n---\na: 2\n"), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual({code: result.exitCode, stdout, stderr}, {code: 0, stdout: expected.repeat(count), stderr: ""});
});
