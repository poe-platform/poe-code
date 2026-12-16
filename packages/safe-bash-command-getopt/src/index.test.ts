import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createGetoptCommand, evalSyncGetopt } from "./index.js";

for (const separator of [" ", "\t", "\n", ",", ", \t\n"]) {
 test(`long-option schemas accept ${JSON.stringify(separator)} separators`, async () => {
  for (const [schema, parameters, expected] of [
   [`alpha${separator}beta`, ["--alpha"], " --alpha --"],
   [`alpha${separator}beta:${separator}gamma::`, ["--beta", "two words", "--gamma=value"], " --beta 'two words' --gamma 'value' --"],
  ] as const) {
   const args = ["-o", "", "-l", schema, "--", ...parameters];
   const values = createCommandArguments(args);
   let stdout = "", stderr = "";
   const result = await createGetoptCommand().execute({
    command: "getopt", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
   });
   assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, { exitCode: 0, stdout: expected + "\n", stderr: "" });
   assert.equal(evalSyncGetopt(args, {}), expected);
  }
 });
}

test("getopt help works through the standalone portable factory", async () => {
 const values = createCommandArguments(["--help"]);
 let output = "";
 const result = await createGetoptCommand().execute({
  command: "getopt", args: values.args, argumentValues: values, cwd: "/", env: {},
  fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
  stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
  stderr: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
  signal: new AbortController().signal,
 });
 assert.equal(result.exitCode, 0, output);
 assert.ok(output.length > 0);
});

// Recorded util-linux 2.39.3 ordering: POSIXLY_CORRECT prepends + to -o -a.
for (const [specification, posix, expected] of [
 ["-a", "1", " -- 'first' '-a'\n"],
 ["-a", "", " -- 'first' '-a'\n"],
 ["-a", undefined, " 'first' -a --\n"],
 ["a", "1", " -- 'first' '-a'\n"],
 ["a", undefined, " -a -- 'first'\n"],
 ["+a", undefined, " -- 'first' '-a'\n"],
] as const) {
 test(`getopt ordering for ${specification} with POSIXLY_CORRECT=${JSON.stringify(posix)}`, async () => {
  const args = ["-o", specification, "--", "first", "-a"];
  const values = createCommandArguments(args);
  const env = posix === undefined ? {} : { POSIXLY_CORRECT: posix };
  let stdout = "", stderr = "";
  const result = await createGetoptCommand().execute({
   command: "getopt", args: values.args, argumentValues: values, cwd: "/", env,
   fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
   stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
   stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
   signal: new AbortController().signal,
  });
  assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
  assert.equal(evalSyncGetopt(args, env), expected.slice(0, -1));
 });
}
