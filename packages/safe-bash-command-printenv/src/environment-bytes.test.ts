import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { getEnvironmentValue, setEnvironmentValue, shellValueFromBytes } from "safe-bash-contracts/value";
import { createPrintenvCommand } from "./index.js";

function invocation(args: string[]) {
 const env = { TEXT: "café", EMPTY: "" };
 const retained = shellValueFromBytes(Uint8Array.of(0xff, 0x41));
 setEnvironmentValue(env, "RAW", retained);
 const argumentValues = createCommandArguments(args);
 const output = { stdout: [] as number[], stderr: [] as number[] };
 const context: CommandContext = {
  command: "printenv", args: argumentValues.args, argumentValues, cwd: "/", env,
  fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
  stdout: { async write(bytes) { output.stdout.push(...bytes); } },
  stderr: { async write(bytes) { output.stderr.push(...bytes); } },
 };
 return { context, output, retained };
}

// Recorded GNU printenv behavior: ff 41 is emitted unchanged, followed by the delimiter.
for (const delimiter of [10, 0]) {
 for (const listing of [false, true]) {
  test(`printenv preserves environment bytes (delimiter ${delimiter}, listing ${listing})`, async () => {
   const { context, output, retained } = invocation([
    ...(delimiter === 0 ? ["-0"] : []), ...(listing ? [] : ["RAW", "TEXT", "EMPTY", "MISSING"]),
   ]);
   const text = [...new TextEncoder().encode(listing ? "TEXT=café" : "café"), delimiter];
   const empty = [...new TextEncoder().encode(listing ? "EMPTY=" : ""), delimiter];
   const raw = [...new TextEncoder().encode(listing ? "RAW=" : ""), 0xff, 0x41, delimiter];
   assert.equal((await createPrintenvCommand().execute(context)).exitCode, listing ? 0 : 1);
   assert.deepEqual(output, { stdout: listing ? [...text, ...empty, ...raw] : [...raw, ...text, ...empty], stderr: [] });
   assert.equal(getEnvironmentValue(context.env, "RAW"), retained);
   assert.equal(context.env.TEXT, "café");
  });
 }
}

test("printenv counts retained output bytes and rejects overflow before writing", async () => {
 const fits = invocation(["RAW"]);
 assert.equal((await createPrintenvCommand({ limits: { maxOutputBytes: 3 } }).execute(fits.context)).exitCode, 0);
 assert.deepEqual(fits.output, { stdout: [0xff, 0x41, 10], stderr: [] });
 const exceeds = invocation(["TEXT", "RAW"]);
 await assert.rejects(async () => createPrintenvCommand({ limits: { maxOutputBytes: 8 } }).execute(exceeds.context), { code: "EFBIG" });
 assert.deepEqual(exceeds.output, { stdout: [], stderr: [] });
});

test("printenv never reads inherited environment values", async () => {
 const { context, output } = invocation(["INHERITED"]);
 Object.setPrototypeOf(context.env, { INHERITED: "private" });
 assert.equal((await createPrintenvCommand().execute(context)).exitCode, 1);
 assert.deepEqual(output, { stdout: [], stderr: [] });
});
