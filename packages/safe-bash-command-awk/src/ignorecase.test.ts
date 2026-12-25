import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createAwkCommand, type AwkLimits } from "./index.js";

async function run(args: string[], input = "", limits: AwkLimits = {}) {
  let stdout = "", stderr = "";
  const argumentValues = createCommandArguments(args);
  const result = await createAwkCommand(limits).execute({
    command: "awk", args: argumentValues.args, argumentValues, cwd: "/", env: {},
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

// Recorded GNU awk 5.2.1 startup values, LC_ALL=C.
for (const [program, stdout] of [
  ['BEGIN { print typeof(IGNORECASE),typeof(SYMTAB["IGNORECASE"]),IGNORECASE }', "number number 0\n"],
  ['BEGIN { print ("IGNORECASE" in SYMTAB),typeof(SYMTAB["IGNORECASE"]),SYMTAB["IGNORECASE"] }', "1 number 0\n"],
  ['BEGIN { print ("A"~/a/); IGNORECASE=1; print typeof(SYMTAB["IGNORECASE"]),SYMTAB["IGNORECASE"],("A"~/a/); SYMTAB["IGNORECASE"]=0; print typeof(IGNORECASE),IGNORECASE,("A"~/a/) }', "0\nnumber 1 1\nnumber 0 0\n"],
] as const) test(`IGNORECASE initialization: ${program}`, async () => {
  assert.deepEqual(await run([program]), { exitCode: 0, stdout, stderr: "" });
});

for (const mode of ["--posix", "--traditional"]) test(`IGNORECASE starts at zero in ${mode}`, async () => {
  const result = await run([mode, 'BEGIN { print "[" IGNORECASE "]"; IGNORECASE=1; print ("A"~/a/) }']);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "[0]\n0\n");
  assert.match(result.stderr, /IGNORECASE.*extension/);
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
