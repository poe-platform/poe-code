import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createAwkCommand, type AwkLimits } from "./index.js";

async function run(args: string[], input = "", limits: AwkLimits = {}) {
  let stdout = "", stderr = "";
  const result = await createAwkCommand(limits).execute({
    command: "awk", args, argumentValues: createCommandArguments(args), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  return { ...result, stdout, stderr };
}

// Recorded with GNU awk 5.2.1, LC_ALL=C.UTF-8; no native reference runs in tests.
const cases = JSON.parse(readFileSync(new URL("../tests/ignorecase.json", import.meta.url), "utf8")) as {
  name: string; program: string; stdin: string; stdout: string;
}[];
for (const entry of cases) test(`IGNORECASE: ${entry.name}`, async () => {
  assert.deepEqual(await run([entry.program], entry.stdin), { exitCode: 0, stdout: entry.stdout, stderr: "" });
});

for (const args of [
  ["-v", "IGNORECASE=1", 'BEGIN { print ("A"~/a/) }'],
  ['{ print ("A"~/a/) }', "IGNORECASE=1"],
]) test(`IGNORECASE startup assignment: ${args.join(" ")}`, async () => {
  assert.deepEqual(await run(args, "record\n"), { exitCode: 0, stdout: "1\n", stderr: "" });
});

test("IGNORECASE retains regex work limits", async () => {
  const result = await run(['BEGIN { IGNORECASE=1; print ("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"~/a+/) }'], "", { maxSteps: 100 });
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /step limit exceeded/);
});
