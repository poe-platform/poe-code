import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { Budget } from "safe-bash-table-text-engine/table-text/internal";
import { createJoinCommand } from "./index.js";

async function fixture(args: string[]) {
 const fs = createMemoryFuseFileSystem();
 await writeFuseFile(fs, "/left", new Uint8Array());
 await writeFuseFile(fs, "/right", new Uint8Array());
 let stderr = "";
 const context: CommandContext = {
  command: "join", args: [...args, "/left", "/right"], cwd: "/", env: { LC_ALL: "C" }, fs,
  stdin: toByteSource(""), signal: new AbortController().signal,
  stdout: { async write() { assert.fail("empty files must not produce output"); } },
  stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
 };
 return { context, errors: () => stderr };
}

for (const count of [4, 8, 16]) {
 test(`join accumulates ${count} repeated output options with linear work`, async t => {
  const { context, errors } = await fixture(Array.from({ length: count }, () => ["-o", "0"]).flat());
  let parsing = true, visits = 0, steps = 0;
  const lookup = context.fs.lookup.bind(context.fs);
  t.mock.method(context.fs, "lookup", (...args: Parameters<typeof lookup>) => {
   parsing = false;
   return lookup(...args);
  });
  const step = Budget.prototype.step;
  t.mock.method(Budget.prototype, "step", function (this: Budget) {
   if (parsing) steps++;
   return step.call(this);
  });
  const iterator = Array.prototype[Symbol.iterator];
  Array.prototype[Symbol.iterator] = function* (this: unknown[]): Generator<unknown, undefined, unknown> {
   for (const value of iterator.call(this)) {
    if (parsing && value !== null && typeof value === "object" && "file" in value && "index" in value) visits++;
    yield value;
   }
   return undefined;
  };
  try {
   const result = await createJoinCommand().execute(context);
   assert.equal(result.exitCode, 0, errors());
   assert.ok(visits <= count * 2, `${count} fields caused ${visits} field visits`);
   assert.ok(steps >= count && steps <= count * 8 + 2, `${count} fields charged ${steps} parser steps`);
  } finally { Array.prototype[Symbol.iterator] = iterator; }
 });

 test(`join rejects ${count} repeated output options when the parser exhausts its budget`, async t => {
  const { context, errors } = await fixture(Array.from({ length: count }, () => ["-o", "0"]).flat());
  const lookup = t.mock.method(context.fs, "lookup");
  const result = await createJoinCommand({ limits: { maxSteps: 8 } }).execute(context);
  assert.equal(result.exitCode, 1);
  assert.ok(errors().includes("step limit exceeded"), errors());
  assert.equal(lookup.mock.callCount(), 0);
 });
}

for (const args of [
 Array.from({ length: 1024 }, () => ["-o", "0"]).flat(),
 ["-o", Array<string>(1024).fill("0").join(",")],
 ["-o", "0", ...Array<string>(1024).fill("1.2")],
]) {
 test(`join yields during output parsing before opening operands (${args.length} arguments)`, async t => {
  const { context } = await fixture(args);
  const controller = new AbortController();
  const reason = new Error("cancel option parsing");
  const lookup = t.mock.method(context.fs, "lookup");
  const step = Budget.prototype.step;
  let quantum = false;
  let immediate: ReturnType<typeof setImmediate> | undefined;
  t.mock.method(Budget.prototype, "step", function (this: Budget) {
   if (this.steps === 1023) {
    quantum = true;
    // Queue cancellation before the parser's yield on the same host queue.
    immediate = setImmediate(() => controller.abort(reason));
   }
   return step.call(this);
  });
  try {
   await assert.rejects(async () => createJoinCommand().execute({ ...context, signal: controller.signal }), error => error === reason);
   assert.equal(quantum, true);
   assert.equal(lookup.mock.callCount(), 0);
  } finally { clearImmediate(immediate); }
 });
}

for (const limits of [{ maxSteps: 1 }, { maxFields: 3 }, { maxArgumentBytes: 8 }]) {
 test(`join retains parser limits ${JSON.stringify(limits)}`, async t => {
  const { context, errors } = await fixture(["-o", "0,1.2", "-o", "2.2,0"]);
  const lookup = t.mock.method(context.fs, "lookup");
  const result = await createJoinCommand({ limits }).execute(context);
  assert.equal(result.exitCode, 1);
  assert.ok(errors().includes("limit exceeded"), errors());
  assert.equal(lookup.mock.callCount(), 0);
 });
}
