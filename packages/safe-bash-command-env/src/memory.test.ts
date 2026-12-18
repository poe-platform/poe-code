import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { setEnvironmentValue, shellValueFromBytes, type ShellValue } from "safe-bash-contracts/value";
import { createEnvCommand } from "./index.js";

function fixture(args: readonly ShellValue[] = [], env: Record<string, string> = {}) {
 const values = createCommandArguments(args);
 const controller = new AbortController();
 const memory = { live: 0, peak: 0, releases: 0, reservations: 0 };
 const output = { stdout: "", stderr: "" };
 const context: CommandContext = {
  command: "env", args: values.args, argumentValues: values, cwd: "/", env,
  fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: controller.signal,
  stdout: { async write(bytes) { output.stdout += new TextDecoder().decode(bytes); } },
  stderr: { async write(bytes) { output.stderr += new TextDecoder().decode(bytes); } },
  memoryBudget: { reserve(bytes) {
   assert.ok(Number.isSafeInteger(bytes) && bytes > 0);
   memory.reservations++;
   memory.live += bytes;
   memory.peak = Math.max(memory.peak, memory.live);
   let released = false;
   return () => {
    assert.equal(released, false, "release exactly once");
    released = true;
    memory.releases++;
    memory.live -= bytes;
   };
  } },
 };
 return { context, controller, memory, output };
}

for (const args of [[], ["-i", "A=1", "child"], ["-v", "-i", "A=1", "child"]]) {
 test(`env rejects admission before construction or dispatch: ${JSON.stringify(args)}`, async () => {
  let reads = 0, calls = 0, reserves = 0;
  const env = { get A() { reads++; return "parent"; } };
  const f = fixture(args, env);
  const reason = new FsError("EFBIG", { message: "shared memory denied" });
  await assert.rejects(async () => createEnvCommand({ execute: async () => {
   calls++; return { exitCode: 0 };
  } }).execute({ ...f.context, memoryBudget: { reserve() { reserves++; throw reason; } } }), error => error === reason);
  assert.equal(reserves, 1);
  assert.equal(reads, 0);
  assert.equal(calls, 0);
  assert.deepEqual(f.output, { stdout: "", stderr: "" });
 });
}

test("env accounts for entry metadata and copied assignments, but shares inherited values", async () => {
 async function peak(args: readonly ShellValue[], env: Record<string, string> = {}) {
  const f = fixture([...args, "child"], env);
  const result = await createEnvCommand({ execute: async () => {
   assert.ok(f.memory.live > 0);
   return { exitCode: 0 };
  } }).execute(f.context);
  assert.equal(result.exitCode, 0);
  assert.equal(f.memory.live, 0);
  assert.equal(f.memory.releases, f.memory.reservations);
  return f.memory.peak;
 }
 const base = await peak([]);
 const entry = await peak([], { A: "x" });
 assert.ok(entry > base);
 assert.equal(await peak([], { A: "x".repeat(1000) }), entry);
 assert.ok(await peak([], { A: "x", B: "y" }) > entry);
 assert.ok(await peak(["A=" + "x".repeat(1000)]) > await peak(["A=x"]));
 const raw = (size: number) => shellValueFromBytes(Uint8Array.of(65, 61, ...new Array<number>(size).fill(255)));
 assert.ok(await peak([raw(1000)]) > await peak([raw(1)]));
 const inherited: Record<string, string> = {};
 setEnvironmentValue(inherited, "A", shellValueFromBytes(Uint8Array.of(255)));
 const small = await peak([], inherited);
 setEnvironmentValue(inherited, "A", shellValueFromBytes(new Uint8Array(1000).fill(255)));
 assert.equal(await peak([], inherited), small);
 assert.equal(await peak(["-i"], inherited), base);
});

for (const capability of ["invoke", "execute"] as const) {
 for (const outcome of ["success", "failure", "cancel"] as const) {
  test(`env retains admission through ${capability} ${outcome} settlement`, async () => {
   const f = fixture(["2=b", "1=a", "child"]);
   const reason = new Error("child stopped");
   let started!: () => void, settle!: () => void;
   const entered = new Promise<void>(resolve => { started = resolve; });
   const pending = new Promise<void>(resolve => { settle = resolve; });
   const child = async () => {
    started();
    assert.ok(f.memory.live > 0);
    await pending;
    assert.ok(f.memory.live > 0);
    if (outcome !== "success") throw reason;
    return { exitCode: 23 };
   };
   const work = createEnvCommand({ execute: child }).execute({ ...f.context, ...(capability === "invoke" ? { invoke: child } : {}) });
   await entered;
   if (outcome === "cancel") f.controller.abort(reason);
   assert.ok(f.memory.live > 0, "abort must not release an unsettled child's environment");
   settle();
   if (outcome === "cancel") await assert.rejects(async () => work, error => error === reason);
   else assert.equal((await work).exitCode, outcome === "success" ? 23 : 1);
   assert.equal(f.memory.live, 0);
   assert.equal(f.memory.releases, f.memory.reservations);
  });
 }
}

test("env releases memory on setup, launch, and output failures", async () => {
 for (const args of [["A=x", "child"], ["A=x"]]) {
  const f = fixture(args);
  const result = await createEnvCommand({ execute() { throw new FsError("ENOENT"); } }).execute({
   ...f.context, stdout: { async write() { assert.ok(f.memory.live > 0); throw new FsError("EPIPE"); } },
  });
  assert.equal(result.exitCode, args.length === 1 ? 141 : 127);
  assert.ok(f.memory.peak > 0);
  assert.equal(f.memory.live, 0);
  assert.equal(f.memory.releases, f.memory.reservations);
 }
 const f = fixture(["-0", "A=x", "child"]);
 const result = await createEnvCommand().execute(f.context);
 assert.equal(result.exitCode, 125);
 assert.equal(f.memory.live, 0);
 assert.equal(f.memory.releases, f.memory.reservations);
});

test("env preserves parent bindings, assignment order, and prototype-safe names under admission", async () => {
 const parent = { A: "old", B: "parent" };
 const f = fixture(["-u", "B", "A=new", "__proto__=safe", "2=two", "1=one", "constructor=own", "A=last"], parent);
 assert.equal((await createEnvCommand({ limits: { maxArgumentBytes: Infinity }, envSplitLimits: { bytes: Infinity, arguments: Infinity, expansions: Infinity, work: Infinity } }).execute(f.context)).exitCode, 0);
 assert.equal(f.output.stdout, "A=last\n__proto__=safe\n2=two\n1=one\nconstructor=own\n");
 assert.deepEqual(parent, { A: "old", B: "parent" });
 assert.equal(f.memory.live, 0);
});


test("env releases admission when its owner cancels during reservation", async () => {
 const f = fixture(["-i", "A=value", "child"]);
 const reason = new Error("cancel admission");
 let calls = 0;
 await assert.rejects(async () => createEnvCommand({ execute: async () => {
  calls++; return { exitCode: 0 };
 } }).execute({ ...f.context, memoryBudget: { reserve(bytes) {
  const release = f.context.memoryBudget!.reserve(bytes);
  f.controller.abort(reason);
  return release;
 } } }), error => error === reason);
 assert.equal(calls, 0);
 assert.equal(f.memory.live, 0);
 assert.equal(f.memory.releases, 1);
 assert.deepEqual(f.output, { stdout: "", stderr: "" });
});
