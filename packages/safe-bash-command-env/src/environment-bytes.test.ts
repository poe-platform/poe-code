import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { getEnvironmentValue, setEnvironmentValue, shellValueBytes, shellValueFromBytes } from "safe-bash-contracts/value";
import { createEnvCommand } from "./index.js";

function invocation(args: readonly (string | Uint8Array)[], env: Record<string, string> = {}) {
 const argumentValues = createCommandArguments(args.map(value => typeof value === "string" ? value : shellValueFromBytes(value)));
 const output = { stdout: [] as number[], stderr: "" };
 const context: CommandContext = {
  command: "env", args: argumentValues.args, argumentValues, cwd: "/", env,
  fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
  stdout: { async write(bytes) { output.stdout.push(...bytes); } },
  stderr: { async write(bytes) { output.stderr += new TextDecoder().decode(bytes); } },
 };
 return { context, output };
}

// The ShellValue contract retains raw bytes behind the string environment API.
// GNU env preserves assignment bytes and emits a newline (or NUL with -0).
for (const delimiter of [10, 0]) {
 test(`env lists assignment and inherited bytes with delimiter ${delimiter}`, async () => {
  const parent = { TEXT: "old" };
  const inherited = shellValueFromBytes(Uint8Array.of(0xfe));
  setEnvironmentValue(parent, "KEEP", inherited);
  const { context, output } = invocation([
   ...(delimiter === 0 ? ["-0"] : []), "TEXT=café", Uint8Array.of(0xc3, 0xa9, 61, 0xff, 61, 0x80), "EMPTY=",
  ], parent);
  assert.equal((await createEnvCommand().execute(context)).exitCode, 0);
  assert.deepEqual(output, {
   stdout: [...new TextEncoder().encode("TEXT=café"), delimiter, ...new TextEncoder().encode("KEEP="), 0xfe, delimiter,
    0xc3, 0xa9, 61, 0xff, 61, 0x80, delimiter, ...new TextEncoder().encode("EMPTY="), delimiter],
   stderr: "",
  });
  assert.equal(parent.TEXT, "old");
  assert.equal(getEnvironmentValue(parent, "KEEP"), inherited);
  assert.equal(Object.hasOwn(parent, "é"), false);
 });
}

for (const capability of ["execute", "invoke"] as const) {
 test(`env forwards assignment and inherited bytes through ${capability}`, async () => {
  const parent = { REMOVE: "old" };
  const inherited = shellValueFromBytes(Uint8Array.of(0xfe));
  setEnvironmentValue(parent, "KEEP", inherited);
  const { context, output } = invocation(["-u", "REMOVE", Uint8Array.of(88, 61, 0xff), "child", Uint8Array.of(0x80)], parent);
  let calls = 0;
  const check = (env: Readonly<Record<string, string | undefined>>) => {
   calls++;
   assert.deepEqual([...shellValueBytes(getEnvironmentValue(env, "X")!)], [0xff]);
   assert.equal(getEnvironmentValue(env, "KEEP"), inherited);
   assert.equal(Object.hasOwn(env, "REMOVE"), false);
  };
  const command = createEnvCommand({ execute: async child => {
   check(child.env);
   assert.equal(child.command, "child");
   assert.deepEqual([...child.argumentValues!.bytes(0)!], [0x80]);
   return { exitCode: 23 };
  } });
  const invoke: CommandContext["invoke"] = async (name, _args, options) => {
   check(options!.env!);
   assert.equal(name, "child");
   assert.equal(options!.replaceEnv, true);
   assert.deepEqual([...options!.argumentValues!.bytes(0)!], [0x80]);
   return { exitCode: 23 };
  };
  assert.equal((await command.execute({ ...context, ...(capability === "invoke" ? { invoke } : {}) })).exitCode, 23);
  assert.equal(calls, 1);
  assert.deepEqual(output, { stdout: [], stderr: "" });
  assert.equal(parent.REMOVE, "old");
  assert.equal(getEnvironmentValue(parent, "KEEP"), inherited);
  assert.equal(Object.hasOwn(parent, "X"), false);
 });
}

test("env clears inherited bytes and lets later text assignments replace byte values", async () => {
 const parent = {};
 setEnvironmentValue(parent, "KEEP", shellValueFromBytes(Uint8Array.of(0xfe)));
 const { context, output } = invocation(["-i", Uint8Array.of(88, 61, 0xff), "X=text"], parent);
 assert.equal((await createEnvCommand().execute(context)).exitCode, 0);
 assert.deepEqual(output, { stdout: [...new TextEncoder().encode("X=text\n")], stderr: "" });
});

test("env rejects NUL in raw assignments and enforces the raw argument byte limit", async () => {
 for (const [args, max, status, diagnostic] of [
  [[Uint8Array.of(88, 61, 0xff, 0)], 10, 125, "environment values cannot contain NUL"],
  [[Uint8Array.of(88, 61, 0xff)], 2, 1, "argument byte limit exceeded"],
 ] as const) {
  const { context, output } = invocation(args);
  let calls = 0;
  const command = createEnvCommand({ limits: { maxArgumentBytes: max }, execute: async () => { calls++; return { exitCode: 0 }; } });
  assert.equal((await command.execute(context)).exitCode, status);
  assert.deepEqual(output.stdout, []);
  assert.ok(output.stderr.includes(diagnostic), output.stderr);
  assert.equal(calls, 0);
  assert.deepEqual(context.env, {});
 }
 const { context, output } = invocation([Uint8Array.of(88, 61, 0xff)]);
 assert.equal((await createEnvCommand({ limits: { maxArgumentBytes: 3 } }).execute(context)).exitCode, 0);
 assert.deepEqual(output, { stdout: [88, 61, 0xff, 10], stderr: "" });
});
