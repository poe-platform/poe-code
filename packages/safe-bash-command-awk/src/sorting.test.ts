import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createAwkCommand, type AwkCommandsOptions } from "./index.js";

// Recorded with GNU awk 5.2.1, LC_ALL=C. No native commands run in tests.
const cases = JSON.parse(readFileSync(new URL("../tests/sorting.json", import.meta.url), "utf8")) as { name: string; program: string; stdout: string }[];
async function run(program: string, options: AwkCommandsOptions = {}) {
  const argumentValues = createCommandArguments([program]);
  let stdout = "", stderr = "";
  const result = await createAwkCommand(options).execute({ command: "awk", args: argumentValues.args, argumentValues,
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, signal: new AbortController().signal });
  return { stdout, stderr, exitCode: result.exitCode };
}
for (const entry of cases) test(`GNU awk sorting: ${entry.name}`, async () => {
  assert.deepEqual(await run(entry.program), { stdout: entry.stdout, stderr: "", exitCode: 0 });
});
for (const suffix of ["[1]", "[1][2]"]) {
  for (const direction of ["source", "destination"]) {
    const original = `a["x"]${suffix}`, copy = `b[1]${suffix}`;
    const edited = direction === "source" ? original : copy;
    test(`asort copies ${suffix} independently when mutating ${direction}`, async () => {
      assert.deepEqual(await run(`BEGIN { ${original}=7; asort(a,b); ${edited}=9; print ${original},${copy} }`),
        { stdout: direction === "source" ? "9 7\n" : "7 9\n", stderr: "", exitCode: 0 });
    });
    test(`asort copies ${suffix} independently when deleting from ${direction}`, async () => {
      assert.deepEqual(await run(`BEGIN { ${original}=7; asort(a,b); delete ${edited}; print ${direction === "source" ? copy : original} }`),
        { stdout: "7\n", stderr: "", exitCode: 0 });
    });
  }
}
test("asort copies preserve ordinary array parameter aliases", async () => {
  assert.deepEqual(await run('function edit(x) { x[1][2]=9 } BEGIN { a["x"][1][2]=7; asort(a,b); edit(b[1]); print a["x"][1][2],b[1][1][2]; edit(a["x"]); print a["x"][1][2] }'),
    { stdout: "7 9\n9\n", stderr: "", exitCode: 0 });
});
test("asort charges copied nested array entries", async () => {
  const result = await run('BEGIN { a["x"][1][2]=7; asort(a,b) }', { maxArrayEntries: 6 });
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /array entry limit/);
});
test("deleting sorted copies returns their nested entry quota", async () => {
  assert.deepEqual(await run('BEGIN { a["x"][1][2]=7; for(i=0;i<20;i++) { asort(a,b); delete b }; print a["x"][1][2] }', { maxArrayEntries: 7 }),
    { stdout: "7\n", stderr: "", exitCode: 0 });
});
for (const order of ["", "@unsorted"]) test(`unordered iteration preserves every entry: ${order}`, async () => {
  assert.deepEqual(await run(`BEGIN { a["x"]=2; a["y"]=3; PROCINFO["sorted_in"]="${order}"; for(i in a) { n++; total+=a[i] }; print n,total }`),
    { stdout: "2 5\n", stderr: "", exitCode: 0 });
});
for (const program of [
  'BEGIN { a[1]=2; asort(a,b,"@invalid") }',
  'BEGIN { a[1]=2; PROCINFO["sorted_in"]="missing"; for(i in a) print i }',
]) test(`invalid order fails: ${program}`, async () => {
  const result = await run(program);
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("sort"), result.stderr);
});
for (const [program, options, message] of [
  ['function cmp(i1,v1,i2,v2) { while(1) {} } BEGIN { a[1]=2; a[2]=1; asort(a,b,"cmp") }', { maxSteps: 300 }, 'limit'],
  ['function cmp(i1,v1,i2,v2) { asort(a,b,"cmp"); return 0 } BEGIN { a[1]=2; a[2]=1; asort(a,b,"cmp") }', { maxRecursionDepth: 3 }, 'recursion'],
] as const) test(`sorting retains resource limits: ${message}`, async () => {
  const result = await run(program, options);
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes(message), result.stderr);
});

test("comparison functions can await virtual filesystem writes", async () => {
  assert.deepEqual(await run('function cmp(i1,v1,i2,v2) { if (!written++) { print "compared" > "/comparison"; close("/comparison") }; return v1-v2 } BEGIN { a[1]=3; a[2]=1; a[3]=2; n=asort(a,b,"cmp"); print n,b[1],b[2],b[3]; print (getline line < "/comparison"),line }'),
    { stdout: "3 1 2 3\n1 compared\n", stderr: "", exitCode: 0 });
});

test("sorted iteration skips deleted entries and honors continue and break", async () => {
  assert.deepEqual(await run('BEGIN { a["a"]=1; a["b"]=2; a["c"]=3; a["d"]=4; PROCINFO["sorted_in"]="@ind_str_asc"; for(i in a) { if(i=="a") { delete a["b"]; continue }; print i; break }; print length(a) }'),
    { stdout: "c\n3\n", stderr: "", exitCode: 0 });
});
