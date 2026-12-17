import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createPrintenvCommand } from "./index.js";

function invocation(args: string[]) {
 const argumentValues = createCommandArguments(args);
 const output = { stdout: "", stderr: "", writes: 0 };
 const controller = new AbortController();
 const context = {
  command: "printenv", args: argumentValues.args, argumentValues, cwd: "/", env: { VALUE: "visible" },
  fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: controller.signal,
  stdout: { async write(bytes) { output.writes++; output.stdout += new TextDecoder().decode(bytes); } },
  stderr: { async write(bytes) { output.stderr += new TextDecoder().decode(bytes); } },
 } satisfies CommandContext;
 return { context, output, controller };
}

// GNU coreutils printenv 9.7: a failed stdout write reports a diagnostic and status 2.
for (const args of [[], ["VALUE"], ["VALUE", "MISSING"], ["--help"], ["--version"]]) {
 test(`printenv reports output failure for ${JSON.stringify(args)}`, async () => {
  const { context, output } = invocation(args);
  context.stdout = { async write() { output.writes++; throw new FsError("ENOSPC", { message: "No space left on device" }); } };
  assert.equal((await createPrintenvCommand().execute(context)).exitCode, 2);
  assert.deepEqual(output, { stdout: "", stderr: "printenv: write error: ENOSPC: No space left on device\n", writes: 1 });
  assert.deepEqual(context.env, { VALUE: "visible" });
 });
}

test("printenv retains successful output and missing-name status", async () => {
 const { context, output } = invocation(["VALUE", "MISSING"]);
 assert.equal((await createPrintenvCommand().execute(context)).exitCode, 1);
 assert.deepEqual(output, { stdout: "visible\n", stderr: "", writes: 1 });
});

test("printenv stops after a later output chunk fails", async () => {
 const { context, output } = invocation(["VALUE"]);
 context.env.VALUE = "x".repeat(32768);
 const first = context.stdout;
 context.stdout = { async write(bytes) {
  if (output.writes === 0) await first.write(bytes);
  else { output.writes++; throw new FsError("EIO", { message: "Input/output error" }); }
 } };
 assert.equal((await createPrintenvCommand().execute(context)).exitCode, 2);
 assert.deepEqual(output, { stdout: "x".repeat(16384), stderr: "printenv: write error: EIO: Input/output error\n", writes: 2 });
});

test("printenv keeps unexpected sink details private", async () => {
 const { context, output } = invocation(["VALUE"]);
 const failure = new Error("private host details");
 const internal: unknown[] = [];
 context.stdout = { write() { throw failure; } };
 assert.equal((await createPrintenvCommand().execute({ ...context, onInternalError: error => { internal.push(error); } })).exitCode, 2);
 assert.equal(output.stderr, "printenv: write error: internal error\n");
 assert.deepEqual(internal, [failure]);
});

test("printenv preserves sink resource failures", async () => {
 const { context, output } = invocation(["VALUE"]);
 const failure = new FsError("EFBIG");
 context.stdout = { async write() { throw failure; } };
 await assert.rejects(async () => createPrintenvCommand().execute(context), error => error === failure);
 assert.equal(output.stderr, "");
});

test("printenv preserves cancellation during a write", async () => {
 const { context, output, controller } = invocation(["VALUE"]);
 const reason = new Error("cancelled");
 context.stdout = { async write() { controller.abort(reason); throw new FsError("EIO"); } };
 await assert.rejects(async () => createPrintenvCommand().execute(context), error => error === reason);
 assert.equal(output.stderr, "");
});

test("printenv propagates a failed diagnostic sink", async () => {
 const { context } = invocation(["VALUE"]);
 const failure = new Error("stderr failed");
 context.stdout = { async write() { throw new FsError("EIO"); } };
 context.stderr = { async write() { throw failure; } };
 await assert.rejects(async () => createPrintenvCommand().execute(context), error => error === failure);
});
