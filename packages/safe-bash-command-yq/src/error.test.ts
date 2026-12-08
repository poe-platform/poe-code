import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";

const cases = [
  ["error", null, "'error' expects 1 arg but received none"],
  ["error()", null, "'error' expects 1 arg but received none"],
  ["error([])", null, ""],
  ["error({\"a\":1})", null, ""],
  ["error(select(false))", null, "aborted"],
  ["select(false) | error(\"oops\")", null, "oops"],
  ["select(false) | error(.)", null, "aborted"],
  ["error(.)", "1.20", "1.20"],
  ["error(.)", "{}", ""],
  ["error(.)", "[]", ""],
  ["error(.)", "NULL", "NULL"],
  ["error(\"oops\")", null, "oops"],
  ["error(null)", null, "null"],
  ["error(true)", null, "true"],
  ["error(1.20)", null, "1.20"],
  ["error({})", null, "{}"],
  ["error([{}] | .[0])", null, "{}"],
  ["error({} | .a = 1)", null, "{}"],
  ['error({"a":1} | del(.a))', null, ""],
  ["error((\"first\",\"second\"))", null, "first"],
] as const;
for (const mode of ["eval", "eval-all"]) for (const [expression, input, message] of cases) test(`yq ${mode} ${expression} input=${input}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments([mode, ...(input === null ? ["-n"] : []), "-ojson", "-I0", expression]), cwd: "/", env: {},
    fs: createMemoryFileSystem().fuse!, stdin: toByteSource(input ?? ""), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [1, "", `Error: ${message}\n`]);
});

for (const mode of ["eval", "eval-all"]) for (const [expression, expected] of [
  ['false and error("oops")', "false\n"],
  ['true or error("oops")', "true\n"],
  ['select(false) | [error("oops")]', "[]\n"],
]) test(`yq ${mode} skips ${expression}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments([mode, "-n", "-ojson", "-I0", expression!]), cwd: "/", env: {},
    fs: createMemoryFileSystem().fuse!, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [0, expected, ""]);
});
