import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { Budget } from "safe-bash-io-engine/commands/text-programs/shared";
import { AwkPipes } from "./awk-pipes.js";
import { AwkRetention } from "./awk-retention.js";

function fixture(invoke: NonNullable<CommandContext["invoke"]>, capacity = 128) {
  const controller = new AbortController();
  const context: CommandContext = {
    command: "awk", args: [], argumentValues: createCommandArguments([]), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} }, signal: controller.signal, invoke,
  };
  const retention = new AwkRetention(capacity);
  return { pipes: new AwkPipes(context, new Budget(context, {}), retention), retention, controller };
}

for (const parent of [false, true]) test(`coprocess cancellation releases both streams (parent=${parent})`, async () => {
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  let live = 0;
  const { pipes, retention, controller } = fixture(async (_command, _args, options) => {
    live++;
    started();
    try {
      for await (const chunk of options!.stdin!) await options!.stdout!.write(chunk);
      return { exitCode: 0 };
    } finally { live--; }
  });
  await pipes.write("echo", "first\n", true);
  await ready;
  assert.deepEqual(await pipes.read("echo", "\n", false, true), { record: "first", terminator: "\n" });
  const blocked = pipes.read("echo", "\n", false, true);
  const rejected = assert.rejects(blocked);
  if (parent) controller.abort();
  await pipes.closeAll(true);
  await rejected;
  assert.equal(live, 0);
  assert.equal(retention.retainedBytes, 0);
  await pipes.closeAll(true);
  assert.equal(retention.retainedBytes, 0);
});

for (const direction of ["input", "output"]) test(`coprocess ${direction} obeys retained-text limits`, async () => {
  const { pipes, retention } = fixture(async (_command, _args, options) => {
    if (direction === "output") await options!.stdout!.write(new Uint8Array(256));
    else for await (const ignoredChunk of options!.stdin!) { /* wait for cancellation */ }
    return { exitCode: 0 };
  });
  const operation = direction === "input" ? pipes.write("echo", "x".repeat(256), true) : pipes.read("echo", "\n", false, true);
  await assert.rejects(operation, /retained text limit/);
  await pipes.closeAll(true);
  assert.equal(retention.retainedBytes, 0);
});

test("cancelling a pending directional close also releases the other endpoint", async () => {
  const { pipes, retention } = fixture(async (_command, _args, options) => {
    for await (const ignoredChunk of options!.stdin!) { /* wait for EOF */ }
    return { exitCode: 0 };
  });
  await pipes.write("wait", "one\n", true);
  const closing = pipes.close("wait", "from");
  await Promise.resolve();
  await pipes.closeAll(true);
  await closing;
  assert.equal(retention.retainedBytes, 0);
});
