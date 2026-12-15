import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createAwkCommand, type AwkLimits } from "./index.js";

async function run(args: string[], env: Record<string, string> = {}, limits: AwkLimits = {}, input = "") {
  const chunks: Uint8Array[] = [];
  let stderr = "";
  const argumentValues = createCommandArguments(args);
  const result = await createAwkCommand(limits).execute({
    command: "awk", args: argumentValues.args, argumentValues, cwd: "/", env,
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout: Buffer.concat(chunks), stderr };
}

// Recorded with GNU awk 5.2.1, LC_ALL=C.UTF-8. Tests do not invoke native awk.
const program = 'BEGIN { print tolower("ÄÉΣЯİẞ𐐀"), toupper("äéσςяıßﬀᾀᾳ𐐨"), tolower("ΟΣ"); print tolower("AZ-19"), toupper("az-19"), "[" tolower("") "]", toupper(123) }';
const unicode = "äéσяiß𐐨 ÄÉΣΣЯIßﬀᾈᾼ𐐀 οσ\naz-19 AZ-19 [] 123\n";
const ascii = "ÄÉΣЯİẞ𐐀 äéσςяıßﬀᾀᾳ𐐨 ΟΣ\naz-19 AZ-19 [] 123\n";
for (const [label, args, env, expected] of [
  ["default Unicode", [], {}, unicode],
  ["UTF-8 locale", [], { LC_ALL: "C.UTF-8" }, unicode],
  ["C locale", [], { LC_ALL: "C", LC_CTYPE: "C.UTF-8" }, ascii],
  ["POSIX locale", [], { LC_CTYPE: "POSIX", LANG: "C.UTF-8" }, ascii],
  ["LANG fallback", [], { LANG: "C" }, ascii],
  ["byte option", ["-b"], { LC_ALL: "C.UTF-8" }, ascii],
  ["long byte option", ["--characters-as-bytes"], {}, ascii],
] as const) test(`awk case conversion: ${label}`, async () => {
  assert.deepEqual(await run([...args, program], env), { exitCode: 0, stdout: Buffer.from(expected), stderr: "" });
});

test("awk converts input fields without changing their byte-oriented indexes", async () => {
  assert.deepEqual(await run(['{ print tolower($1), toupper($2), length(toupper($2)), index($0, $2) }'], {}, {}, "ÉCOLE élève\n"),
    { exitCode: 0, stdout: Buffer.from("école ÉLÈVE 7 8\n"), stderr: "" });
});

test("awk case conversion preserves malformed UTF-8, NUL, and a leading BOM", async () => {
  const result = await run([String.raw`BEGIN { printf "%s", tolower("\357\273\277A\377\000É"); printf "%s", toupper("a\377\000é") }`]);
  assert.deepEqual(result, { exitCode: 0, stdout: Buffer.concat([
    Buffer.from("\ufeffa"), Buffer.from([255, 0]), Buffer.from("éA"), Buffer.from([255, 0]), Buffer.from("É"),
  ]), stderr: "" });
});

for (const limits of [{ maxSteps: 150 }, { maxBufferBytes: 200 }]) test(`awk bounds case-conversion work and buffers: ${JSON.stringify(limits)}`, async () => {
  const result = await run(['{ print toupper($0); print "unreachable" }'], {}, limits, "ȿ".repeat(80) + "\n");
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout.length, 0);
  assert.ok(result.stderr.includes("limit exceeded"), result.stderr);
});
