import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createJoinCommand } from "./index.js";

async function run(args: string[], locale = "C") {
 let stdout = "", stderr = "";
 const fs = createMemoryFuseFileSystem();
 const lookup = mock.method(fs, "lookup", () => assert.fail("information must not open files"));
 const result = await createJoinCommand().execute({
  command: "join", args, cwd: "/", env: { LC_ALL: locale }, fs,
  stdin: (async function* () { yield assert.fail("information must not read stdin"); })(),
  stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
  stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  signal: new AbortController().signal,
 });
 assert.equal(lookup.mock.callCount(), 0);
 return { ...result, stdout, stderr };
}

// Recorded GNU join ordering: values are checked when their options are parsed.
for (const information of ["--help", "--version", "--hel", "--v"]) {
 // Recorded GNU join 9.12, LC_ALL=C: the third genuine operand fails immediately.
 for (const preceding of [[], ["-i"], ["--header"], ["-1", "1"]]) {
  test(`join rejects a third operand before ${information} after ${preceding.join(" ")}`, async () => {
   assert.deepEqual(await run([...preceding, "left", "right", "third", information]), {
    exitCode: 1, stdout: "",
    stderr: "join: extra operand 'third'\nTry 'join --help' for more information.\n",
   });
   assert.deepEqual(await run([information, ...preceding, "left", "right", "third"]), await run([information]));
  });
 }
 for (const operands of [
  ["left", "right"], ["left", "-"],
  ["-j1", "2", "left", "right"], ["-j2", "2", "left", "right"],
  ["-o", "0", "1.2", "left", "right"], ["-o0", "1.2", "2.2", "left", "right"],
 ]) {
  test(`join preserves operand continuations before ${information}: ${operands.join(" ")}`, async () => {
   assert.deepEqual(await run([...operands, information]), await run([information]));
  });
 }
 for (const [args, diagnostic] of [
  [["-1", "bad"], "invalid field number"],
  [["-20"], "invalid field number"],
  [["-ijbad"], "invalid field number"],
  [["-o", "3.1"], "invalid file number in field spec"],
  [["-o1.0"], "invalid field number"],
  [["-t", "ab"], "multi-character tab"],
  [["-a", "3"], "invalid file number"],
  [["-v0"], "invalid file number"],
  [["-1", "1", "-1", "2"], "incompatible join fields"],
  [["-e", "one", "-e", "two"], "conflicting empty-field replacement strings"],
  [["-t:", "-t,"], "incompatible tabs"],
  [["-oauto", "-o0"], "conflicting output format specifications"],
 ] as const) {
  test(`join validates ${args.join(" ")} before ${information}`, async () => {
   const result = await run([...args, information]);
   assert.equal(result.exitCode, 1);
   assert.equal(result.stdout, "");
   assert.ok(result.stderr.includes(diagnostic), result.stderr);
   assert.deepEqual(result, await run([...args]));
   assert.deepEqual(await run([information, ...args]), await run([information]));
  });
 }
 for (const args of [
  ["-1", "1"], ["-21"], ["-ij2"], ["-a1"], ["-v2"], ["-t:"],
  ["-o", "0,1.2,2.2"], ["-oauto"], ["-e", "--help"], ["-e--version"],
  ["-j1", "bad"], ["-o0", "bad"],
 ]) {
  test(`join accepts ${args.join(" ")} before ${information}`, async () => {
   assert.deepEqual(await run([...args, information]), await run([information]));
  });
 }
 test(`join validates separators using the locale before ${information}`, async () => {
  assert.match((await run(["-té", information])).stderr, /multi-character tab/);
  assert.deepEqual(await run(["-té", information], "C.UTF-8"), await run([information], "C.UTF-8"));
 });
 test(`join consumes ${information} as a required value`, async () => {
  const result = await run(["-1", information, "--help"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /invalid field number/);
 });
}
