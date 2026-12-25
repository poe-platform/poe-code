import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { ByteSink, CommandContext } from "safe-bash-contracts";
import { createPathchkCommand } from "./index.js";

function context(args: string[], sink: ByteSink, signal: AbortSignal): CommandContext {
  return {
    command: "pathchk", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: sink, stderr: sink, signal,
  };
}

for (const args of [["-p", "a b"], [], ["--invalid"], ["--help"]]) {
  test(`pathchk cancels pending output for ${JSON.stringify(args)}`, { timeout: 1000 }, async () => {
    const controller = new AbortController();
    const reason = new Error("cancelled diagnostic");
    let started!: () => void;
    const writing = new Promise<void>(resolve => { started = resolve; });
    let rejectWrite!: (reason: unknown) => void;
    const pending = new Promise<void>((_resolve, reject) => { rejectWrite = reject; });
    let writes = 0;
    const run = context(args, {
      write() { writes++; started(); return pending; },
    }, controller.signal);
    const execution = assert.rejects(async () => createPathchkCommand().execute(run), error => error === reason);
    try {
      await writing;
      controller.abort(reason);
      await execution;
      assert.equal(writes, 1);
    } finally {
      // The caller still owns its pending write; a late failure must be observed.
      rejectWrite(new Error("late sink failure"));
      await setImmediate();
      await run.fs.destroy();
    }
  });
}

test("pathchk preserves diagnostic bytes and backpressure across text chunks", async () => {
  const name = "a ".repeat(20_000);
  let started!: () => void;
  const writing = new Promise<void>(resolve => { started = resolve; });
  let finishWrite!: () => void;
  const pending = new Promise<void>(resolve => { finishWrite = resolve; });
  const chunks: Uint8Array[] = [];
  const run = context(["-p", name], {
    write(chunk) {
      chunks.push(chunk);
      started();
      return chunks.length === 1 ? pending : Promise.resolve();
    },
  }, new AbortController().signal);
  let settled = false;
  const execution = Promise.resolve(createPathchkCommand().execute(run)).finally(() => { settled = true; });
  try {
    await writing;
    await setImmediate();
    assert.equal(settled, false);
    assert.equal(chunks.length, 1);
    finishWrite();
    assert.equal((await execution).exitCode, 1);
    assert.ok(chunks.length > 1);
    assert.ok(chunks.every(chunk => chunk.length <= 48 * 1024));
    assert.equal(Buffer.concat(chunks).toString(), `pathchk: non-portable character ' ' in file name '${name}'\n`);
  } finally {
    finishWrite();
    await run.fs.destroy();
  }
});

test("pathchk preserves sink failures and skips output when already cancelled", async () => {
  const controller = new AbortController();
  const failure = new Error("sink failed");
  let writes = 0;
  const run = context(["-p", "a b"], {
    async write() { writes++; throw failure; },
  }, controller.signal);
  try {
    await assert.rejects(async () => createPathchkCommand().execute(run), error => error === failure);
    controller.abort(false);
    await assert.rejects(async () => createPathchkCommand().execute(run), error => error === false);
    assert.equal(writes, 1);
  } finally {
    await run.fs.destroy();
  }
});
