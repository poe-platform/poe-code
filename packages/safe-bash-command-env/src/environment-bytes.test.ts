import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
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

const inheritedCases = [
 ["RAW", Uint8Array.of(0xff)],
 ["UTF8", new TextEncoder().encode("café")],
 ["EMPTY", new Uint8Array()],
 ["REPLACEMENT", "�"],
] as const;

for (const args of [[], ["-0"], ["child"]]) {
 test(`env retains distinct inherited values without assignments: ${JSON.stringify(args)}`, async () => {
  const parent = {};
  for (const [name, value] of inheritedCases) setEnvironmentValue(parent, name,
   typeof value === "string" ? value : shellValueFromBytes(value));
  const originals = inheritedCases.map(([name]) => getEnvironmentValue(parent, name));
  const { context, output } = invocation(args, parent);
  let calls = 0;
  const result = await createEnvCommand().execute({ ...context, invoke: async (name, childArgs, options) => {
   calls++;
   assert.equal(name, "child");
   assert.deepEqual(childArgs, []);
   assert.equal(options!.replaceEnv, true);
   assert.notEqual(options!.env, parent);
   for (const [index, [key]] of inheritedCases.entries()) {
    assert.equal(getEnvironmentValue(options!.env!, key), originals[index]);
   }
   return { exitCode: 0 };
  } });
  assert.equal(result.exitCode, 0);
  assert.equal(calls, args[0] === "child" ? 1 : 0);
  assert.deepEqual(output, { stdout: calls ? [] : inheritedCases.flatMap(([name, value]) => [
   ...new TextEncoder().encode(`${name}=`),
   ...(typeof value === "string" ? new TextEncoder().encode(value) : value), args[0] === "-0" ? 0 : 10,
  ]), stderr: "" });
  for (const [index, [name]] of inheritedCases.entries()) assert.equal(getEnvironmentValue(parent, name), originals[index]);
 });
}

for (const args of [["-u", "RAW"], ["-i"], ["RAW=�"]]) {
 test(`env removes inherited byte identity only in the child: ${JSON.stringify(args)}`, async () => {
  const parent = {};
  const raw = shellValueFromBytes(Uint8Array.of(0xff));
  setEnvironmentValue(parent, "RAW", raw);
  const { context, output } = invocation([...args, "child"], parent);
  let calls = 0;
  assert.equal((await createEnvCommand().execute({ ...context, invoke: async (_name, _args, options) => {
   calls++;
   assert.equal(getEnvironmentValue(options!.env!, "RAW"), args[0] === "RAW=�" ? "�" : undefined);
   return { exitCode: 0 };
  } })).exitCode, 0);
  assert.equal(calls, 1);
  assert.equal(getEnvironmentValue(parent, "RAW"), raw);
  assert.deepEqual([...shellValueBytes(raw)], [0xff]);
  assert.deepEqual(output, { stdout: [], stderr: "" });
 });
}

test("env admits inherited output copies before writing", async () => {
 const parent = {};
 const raw = shellValueFromBytes(Uint8Array.of(0xff));
 setEnvironmentValue(parent, "RAW", raw);
 const { context, output } = invocation([], parent);
 const reason = new FsError("EFBIG", { message: "memory budget exceeded" });
 let reservations = 0;
 assert.equal((await createEnvCommand().execute({ ...context,
  memoryBudget: { reserve() {
   reservations++;
   if (reservations === 1) return () => {};
   throw reason;
  } },
 })).exitCode, 1);
 assert.equal(reservations, 2);
 assert.deepEqual(output, { stdout: [], stderr: `env: ${reason.message}\n` });
 assert.equal(getEnvironmentValue(parent, "RAW"), raw);
});

for (const outcome of ["success", "failure", "cancellation"] as const) {
 test(`env releases inherited output storage after ${outcome}`, async () => {
  const parent = {};
  const raw = shellValueFromBytes(Uint8Array.of(0xff));
  setEnvironmentValue(parent, "é", raw);
  const { context, output } = invocation([], parent);
  const controller = new AbortController();
  const reason = { outcome };
  let live = 0, writes = 0;
  const execute = async () => createEnvCommand().execute({ ...context, signal: controller.signal,
   memoryBudget: { reserve(bytes) {
    live += bytes;
    let released = false;
    return () => { assert.equal(released, false); released = true; live -= bytes; };
   } },
   stdout: { async write(bytes) {
    writes++;
    assert.deepEqual([...bytes], [0xc3, 0xa9, 61, 0xff, 10]);
    assert.ok(live >= bytes.byteLength);
    await Promise.resolve();
    assert.ok(live >= bytes.byteLength);
    if (outcome === "failure") throw new FsError("EPIPE");
    if (outcome === "cancellation") controller.abort(reason);
   } },
  });
  if (outcome === "cancellation") await assert.rejects(execute, error => error === reason);
  else assert.equal((await execute()).exitCode, outcome === "failure" ? 141 : 0);
  assert.equal(writes, 1);
  assert.equal(live, 0);
  assert.equal(getEnvironmentValue(parent, "é"), raw);
  assert.deepEqual(output, { stdout: [], stderr: "" });
 });
}

for (const raw of [false, true]) {
 test(`env -S invokes its child with expanded bytes (${raw ? "byte" : "text"} source)`, async () => {
  const parent = {};
  const value = shellValueFromBytes(Uint8Array.of(0xff, 0x80));
  setEnvironmentValue(parent, "RAW", value);
  const source = 'child ${RAW} "${RAW}" pre${RAW}post';
  const { context, output } = invocation(["-S", raw ? new TextEncoder().encode(source) : source], parent);
  let calls = 0;
  const result = await createEnvCommand().execute({ ...context, invoke: async (name, _args, options) => {
   calls++;
   assert.equal(name, "child");
   assert.deepEqual(options!.argumentValues!.bytes(0), Uint8Array.of(0xff, 0x80));
   assert.deepEqual(options!.argumentValues!.bytes(1), Uint8Array.of(0xff, 0x80));
   assert.deepEqual(options!.argumentValues!.bytes(2), Uint8Array.of(112, 114, 101, 0xff, 0x80, 112, 111, 115, 116));
   setEnvironmentValue(options!.env!, "RAW", "child change");
   return { exitCode: 23 };
  } });
  assert.equal(result.exitCode, 23);
  assert.equal(calls, 1);
  assert.equal(getEnvironmentValue(parent, "RAW"), value);
  assert.deepEqual(shellValueBytes(value), Uint8Array.of(0xff, 0x80));
  assert.deepEqual(output, { stdout: [], stderr: "" });
 });
}
