import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createPrintenvCommand } from "./index.js";
import { evalSyncPrintenv } from "./printenv.js";

// GNU coreutils 9.7: an empty operand never matches, even with =hidden in envp.
const cases = [
 { args: [""], stdout: "", exitCode: 1 },
 { args: ["-0", ""], stdout: "", exitCode: 1 },
 { args: ["--", "", "VALUE", "EMPTY"], stdout: "visible\n\n", exitCode: 1 },
 { args: ["EMPTY"], stdout: "\n", exitCode: 0 },
 { args: [], stdout: "=hidden\nVALUE=visible\nEMPTY=\n", exitCode: 0 },
];
for (const { args, stdout, exitCode } of cases) {
 test(`printenv empty-name environment with operands ${JSON.stringify(args)}`, async () => {
  const env = Object.freeze({ "": "hidden", VALUE: "visible", EMPTY: "" });
  const argumentValues = createCommandArguments(args);
  const output = { stdout: "", stderr: "" };
  const result = await createPrintenvCommand().execute({
   command: "printenv", args: argumentValues.args, argumentValues, cwd: "/", env,
   fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
   stdout: { async write(bytes) { output.stdout += new TextDecoder().decode(bytes); } },
   stderr: { async write(bytes) { output.stderr += new TextDecoder().decode(bytes); } },
   signal: new AbortController().signal,
  });
  assert.deepEqual({ ...output, exitCode: result.exitCode }, { stdout, stderr: "", exitCode });
  assert.deepEqual(env, { "": "hidden", VALUE: "visible", EMPTY: "" });
 });
}

test("synchronous printenv falls back for empty-name operands", () => {
 const env = { "": "hidden", VALUE: "visible", EMPTY: "" };
 const exported = new Set(Object.keys(env));
 assert.equal(evalSyncPrintenv([""], exported, env), undefined);
 assert.equal(evalSyncPrintenv(["-0", "", "VALUE"], exported, env), undefined);
 assert.equal(evalSyncPrintenv(["EMPTY"], exported, env), "\n");
 assert.equal(evalSyncPrintenv([], exported, env), "=hidden\nVALUE=visible\nEMPTY=\n");
});
