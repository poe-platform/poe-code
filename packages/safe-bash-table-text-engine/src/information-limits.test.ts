import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, shellValueFromBytes, type CommandContext } from "safe-bash-contracts";
import { command, encode, settings, type TableTextLimits } from "./table-text/internal.js";

async function information(args: string[], limits: Partial<TableTextLimits> = {}) {
 const values = createCommandArguments(args);
 let stdout = "", stderr = "";
 const context: CommandContext = {
  command: "comm", args: values.args, argumentValues: values, cwd: "/", env: {},
  fs: createMemoryFuseFileSystem(),
  stdin: (async function* () { yield assert.fail("information must not read stdin"); })(),
  stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
  stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  signal: new AbortController().signal,
 };
 const result = await command("comm", settings({ limits }), () => {
  assert.fail("information must not run the command handler");
 }).execute(context);
 return { ...result, stdout, stderr };
}

for (const option of ["--help", "--version"]) {
 for (const [limits, label] of [
  [{ maxArgumentBytes: 1, maxOutputBytes: 1 }, "argument"],
  [{ maxArgumentBytes: 1 }, "argument"],
  [{ maxOutputBytes: 1 }, "output"],
 ] as const) {
  test(`comm ${option} enforces ${JSON.stringify(limits)} before writing`, async () => {
   assert.deepEqual(await information([option], limits), {
    exitCode: 1, stdout: "", stderr: `comm: EFBIG: table-text ${label} limit exceeded\n`,
   });
  });
 }
 test(`comm ${option} accepts exact argument and output limits`, async () => {
  const expected = await information([option]);
  assert.equal(expected.exitCode, 0);
  assert.equal(expected.stderr, "");
  if (option === "--help") assert.ok(expected.stdout.startsWith("Usage: comm "));
  else assert.equal(expected.stdout, "comm (safe-bash virtual implementation)\n");
  const maxArgumentBytes = encode(option).length;
  const maxOutputBytes = encode(expected.stdout).length;
  assert.deepEqual(await information([option], { maxArgumentBytes, maxOutputBytes }), expected);
  assert.deepEqual(await information([option], { maxArgumentBytes, maxOutputBytes: maxOutputBytes - 1 }), {
   exitCode: 1, stdout: "", stderr: "comm: EFBIG: table-text output limit exceeded\n",
  });
 });
}

test("information counts UTF-8 argument bytes after the information option", async () => {
 assert.deepEqual(await information(["--version", "é"], { maxArgumentBytes: 10 }), {
  exitCode: 1, stdout: "", stderr: "comm: EFBIG: table-text argument limit exceeded\n",
 });
 assert.equal((await information(["--version", "é"], { maxArgumentBytes: 11 })).exitCode, 0);
});


test("comm information defers raw-byte delimiter conflicts to the command handler", async () => {
 const values = createCommandArguments(["--out", shellValueFromBytes(Uint8Array.of(0xfe)),
  "--out", shellValueFromBytes(Uint8Array.of(0xff)), "--help"]);
 const result = await command("comm", settings({}), () => ({ exitCode: 7 })).execute({
  command: "comm", args: values.args, argumentValues: values, cwd: "/", env: {},
  fs: createMemoryFuseFileSystem(),
  stdin: (async function* () { yield assert.fail("must not read stdin"); })(),
  stdout: { async write() { assert.fail("must not print information"); } },
  stderr: { async write() { assert.fail("handler owns the diagnostic"); } },
  signal: new AbortController().signal,
 });
 assert.deepEqual(result, { exitCode: 7 });
});
