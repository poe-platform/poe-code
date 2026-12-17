import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createRealpathCommand } from "./index.js";

// GNU coreutils 9.7 getopt_long contract: unique prefixes, required arguments,
// and information options processed in order.
async function run(args: string[]) {
 const values = createCommandArguments(args);
 let stdout = "", stderr = "";
 const result = await createRealpathCommand().execute({
  command: "realpath", args: values.args, argumentValues: values, cwd: "/", env: {},
  fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
  stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
  stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
 });
 return { exitCode: result.exitCode, stdout, stderr };
}

test("realpath accepts unique relative option prefixes and retains the last value", async () => {
 for (const option of ["--relative-t", "--relative-to", "--relative-b", "--relative-base"]) {
  for (const args of [[`${option}=/work`], [option, "/work"]]) {
   assert.deepEqual(await run(["-m", ...args, "/work/file"]), { exitCode: 0, stdout: "file\n", stderr: "" });
  }
 }
 assert.deepEqual(await run(["-m", "--relative-to=/elsewhere", "--relative-t=/work", "/work/file"]),
  { exitCode: 0, stdout: "file\n", stderr: "" });
 for (const args of [["--relative=/work"], ["--relative-t"]]) {
  const result = await run(args);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes(args.length === 1 && args[0]!.includes("=") ? "ambiguous" : "requires an argument"));
 }
 assert.deepEqual(await run(["-m", "--", "--relative-t=/work"]),
  { exitCode: 0, stdout: "/--relative-t=/work\n", stderr: "" });
});

test("realpath information accepts preceding options and consumes relative arguments", async () => {
 for (const option of ["--help", "--version", "--hel", "--vers"]) {
  const expected = await run([option === "--hel" ? "--help" : option === "--vers" ? "--version" : option]);
  assert.equal(expected.exitCode, 0);
  assert.equal(expected.stderr, "");
  for (const preceding of [["-E"], ["-L"], ["-P"], ["-q"], ["--relative-t=/work"], ["--relative-base", "/work"]]) {
   assert.deepEqual(await run([...preceding, option]), expected);
  }
 }
 const consumed = await run(["--relative-to", "--help"]);
 assert.equal(consumed.exitCode, 1);
 assert.equal(consumed.stdout, "");
});
