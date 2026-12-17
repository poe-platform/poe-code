import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createPrintenvCommand } from "./index.js";
import { evalSyncPrintenv } from "./printenv.js";

async function run(args: string[]) {
 const env = { VALUE: "café", "--nul": "operand" };
 const argumentValues = createCommandArguments(args);
 const output = { stdout: "", stderr: "" };
 const result = await createPrintenvCommand().execute({
  command: "printenv", args: argumentValues.args, argumentValues, cwd: "/", env,
  fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
  stdout: { async write(bytes) { output.stdout += new TextDecoder().decode(bytes); } },
  stderr: { async write(bytes) { output.stderr += new TextDecoder().decode(bytes); } },
  signal: new AbortController().signal,
 });
 assert.deepEqual(env, { VALUE: "café", "--nul": "operand" });
 return { ...output, exitCode: result.exitCode };
}

// GNU coreutils printenv 9.7 accepts every nonempty unique long-option prefix.
// Help and version keep the virtual command's documented output.
for (const [option, stdout] of [
 ["--null", "café\0"],
 ["--help", "Usage: printenv [-0|--null] [--] [NAME ...]\nPrint only the virtual command environment.\n"],
 ["--version", "printenv (safe-bash virtual command)\n"],
] as const) {
 test(`printenv accepts unique prefixes of ${option}`, async () => {
  for (let length = 3; length <= option.length; length++) {
   assert.deepEqual(await run([option.slice(0, length), "VALUE"]), { stdout, stderr: "", exitCode: 0 });
  }
 });
}

test("printenv keeps short options, missing variables, and the end-of-options boundary", async () => {
 assert.deepEqual(await run(["-0", "VALUE"]), { stdout: "café\0", stderr: "", exitCode: 0 });
 assert.deepEqual(await run(["--nul", "VALUE", "MISSING"]), { stdout: "café\0", stderr: "", exitCode: 1 });
 assert.deepEqual(await run(["--", "--nul"]), { stdout: "operand\n", stderr: "", exitCode: 0 });
});

test("printenv rejects unknown prefixes and arguments to flag options", async () => {
 for (const option of ["--nuance", "--nulls", "--nul=yes", "--hel=yes", "--ver=yes"]) {
  assert.deepEqual(await run([option, "VALUE"]), {
   stdout: "", stderr: `printenv: invalid option: ${option}\n`, exitCode: 2,
  });
 }
});

test("printenv synchronous evaluation recognizes null prefixes", () => {
 const env = { VALUE: "café", "--nul": "operand" };
 const exported = new Set(Object.keys(env));
 for (const option of ["--n", "--nu", "--nul", "--null", "-0"]) {
  assert.equal(evalSyncPrintenv([option, "VALUE"], exported, env), "café\0");
 }
 assert.equal(evalSyncPrintenv(["--", "--nul"], exported, env), "operand\n");
 for (const option of ["--nuance", "--nul=yes", "--hel", "--ver"]) {
  assert.equal(evalSyncPrintenv([option], exported, env), undefined);
 }
});
