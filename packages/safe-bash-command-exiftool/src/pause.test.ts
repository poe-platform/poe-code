import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts/command";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import recorded from "./fixtures/pause.json" with { type: "json" };

async function setup(sample = recorded.cases[0]!, options?: ExiftoolCommandOptions) {
  const fs = createMemoryFuseFileSystem();
  for (const [name, hex] of Object.entries(sample.files)) await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
  const events: string[] = [];
  let stdout = "", stderr = "", live = 0;
  return { fs, events, get live() { return live; }, get stdout() { return stdout; }, get stderr() { return stderr; },
    async run(args: readonly string[] = sample.args, controls: Partial<Pick<CommandContext, "stdin" | "signal" | "checkBudget" | "memoryBudget">> = {}) {
      const result = await createExiftoolCommand(options).execute({
        command: "exiftool", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(1000),
        memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
        stdin: (async function* () { events.push("stdin"); yield new TextEncoder().encode(sample.stdin); throw new Error("Pause must not drain stdin"); })(),
        stdout: { async write(bytes) { events.push("stdout"); stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { events.push("stderr"); stderr += new TextDecoder().decode(bytes); } },
        ...controls,
      });
      return { ...result, stdout, stderr };
    },
    async unchanged() {
      assert.equal((await readFuseDirectory(fs, "/")).length, Object.keys(sample.files).length);
      for (const [name, hex] of Object.entries(sample.files)) assert.equal(Buffer.from(await readFuseFile(fs, "/" + name)).toString("hex"), hex);
      assert.equal(live, 0);
    },
  };
}

for (const sample of recorded.cases) test(sample.name + " matches the recorded prompt channels with supplied LF", { timeout: 2000 }, async () => {
  const call = await setup(sample);
  assert.deepEqual(await call.run(), sample.expected);
  assert.deepEqual(call.events, ["stdout", "stderr", "stdin"]);
  await call.unchanged();
});

test("SDK pause uses the asynchronous command and never the sync shortcut", async () => {
  const args = createExiftoolArguments({ files: ["image.jpg"], tags: ["ISO"], style: "values", pause: true }, { signal: AbortSignal.timeout(1000) }).args;
  assert.equal(evalSyncExiftool(undefined, args, () => { throw new Error("Unexpected synchronous read"); }), undefined);
  const call = await setup();
  assert.deepEqual(await call.run(args), recorded.cases[0]!.expected);
  await call.unchanged();
});

test("pause prompt quotas are admitted before metadata output or file writes", async () => {
  for (const limits of [{ maxOutputBytes: 17 }, { maxRetainedBytes: 0 }, { maxWork: 0 }]) {
    for (const args of [recorded.cases[0]!.args, ["-k", "-Artist=Changed", "image.jpg"]]) {
      const call = await setup(undefined, { limits });
      await assert.rejects(call.run(args), /budget exceeded/);
      assert.deepEqual(call.events, []);
      await call.unchanged();
    }
  }
});

test("cancellation interrupts stalled pause input and releases retained memory", { timeout: 2000 }, async () => {
  const call = await setup();
  const controller = new AbortController();
  const reason = new Error("cancel pause");
  let closed = false;
  const stdin = { [Symbol.asyncIterator]() { return {
    next() { queueMicrotask(() => controller.abort(reason)); return new Promise<IteratorResult<Uint8Array>>(() => {}); },
    async return() { closed = true; return { done: true as const, value: undefined }; },
  }; } };
  await assert.rejects(call.run(undefined, { stdin, signal: controller.signal }), error => error === reason);
  assert.equal(call.stdout, "100\n");
  assert.equal(call.stderr, recorded.cases[0]!.expected.stderr);
  assert.equal(closed, true);
  await call.unchanged();
});

test("pause input counts against the cumulative input quota", async () => {
  const sample = recorded.cases[0]!;
  const call = await setup(sample, { limits: { maxInputBytes: sample.files['image.jpg'].length / 2 } });
  await assert.rejects(call.run(), /input budget exceeded/);
  await call.unchanged();
});
