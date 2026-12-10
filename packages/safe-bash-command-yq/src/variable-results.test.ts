import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";

const documents = '{"a":1,"b":10}\n{"a":2,"b":20}\n';
for (const [expression, evaluated, all] of [
  ["$missing", "", ""],
  ["[$missing]", "[]\n[]\n", "[]\n"],
  ["select($missing)", "", ""],
  [".a + $missing", "1\n2\n", "1\n2\n"],
  ["$missing + .a", "1\n2\n", "1\n2\n"],
  ["$missing == $missing", "true\ntrue\n", "true\n"],
  ["$missing == null", "true\ntrue\n", "true\ntrue\n"],
  [".a == $missing", "false\nfalse\n", "false\nfalse\n"],
  ["$missing and true", "false\nfalse\n", "false\n"],
  ["false and $missing", "false\nfalse\n", "false\nfalse\n"],
  ["true or $missing", "true\ntrue\n", "true\ntrue\n"],
  ["$missing or .a", "true\ntrue\n", "true\ntrue\n"],
  ["map($missing)", "[]\n[]\n", "[]\n[]\n"],
  ["map(.)", "[1,10]\n[2,20]\n", "[1,10]\n[2,20]\n"],
  [".a = $missing", documents, documents],
  [".a |= $missing", documents, documents],
  [".a += $missing", documents, documents],
  [".new = $missing", '{"a":1,"b":10,"new":null}\n{"a":2,"b":20,"new":null}\n', '{"a":1,"b":10,"new":null}\n{"a":2,"b":20,"new":null}\n'],
  [".new |= $missing", '{"a":1,"b":10,"new":null}\n{"a":2,"b":20,"new":null}\n', '{"a":1,"b":10,"new":null}\n{"a":2,"b":20,"new":null}\n'],
  [".a as $x | .b, $x", "10\n20\n", "10\n20\n10\n20\n"],
  [".a as $x | (.b, $x)", "10\n1\n20\n2\n", "10\n20\n1\n10\n20\n2\n"],
  [".a | . as $x | ., $x", "1\n2\n", "1\n2\n"],
  [".a as $x | .b as $y | ($x, $y)", "1\n10\n2\n20\n", "1\n10\n1\n20\n2\n10\n2\n20\n"],
] as const) for (const mode of ["eval", "eval-all"]) test(`yq ${mode} variable results: ${expression}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments([mode, "-pjson", "-ojson", "-I0", expression]), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(documents), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual({code: result.exitCode, stdout, stderr}, {code: 0, stdout: mode === "eval" ? evaluated : all, stderr: ""});
});

test("yq exit-status reports an unbound variable as no matches", async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(["-e", "$missing"]), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource("a: 1\n"), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual({code: result.exitCode, stdout, stderr}, {code: 1, stdout: "", stderr: "Error: no matches found\n"});
});

test("yq in-place assignment keeps existing values when the variable has no binding", async () => {
  const fs = createMemoryFuseFileSystem();
  const source = "a: 1\nb: 10\n---\na: 2\nb: 20\n";
  await writeFuseFile(fs, "/data.yml", new TextEncoder().encode(source));
  let stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(["-i", ".a = $missing", "/data.yml"]), cwd: "/", env: {},
    fs: fs, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: {async write(bytes) {assert.equal(bytes.length, 0);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/data.yml")), source);
});
