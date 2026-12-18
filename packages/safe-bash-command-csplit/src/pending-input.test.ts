import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, type ByteSource, type CommandContext } from "safe-bash-contracts";
import { createCsplitCommand } from "./index.js";

function producer(initial?: string) {
  let enter!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  let resolve!: (result: IteratorResult<Uint8Array>) => void;
  let reject!: (error: unknown) => void;
  const pending = new Promise<IteratorResult<Uint8Array>>((yes, no) => { resolve = yes; reject = no; });
  let reads = 0, returns = 0;
  const source: ByteSource = {
    [Symbol.asyncIterator]() {
      return {
        next() {
          reads++;
          if (initial !== undefined && reads === 1) return Promise.resolve({ done: false as const, value: new TextEncoder().encode(initial) });
          enter();
          return pending;
        },
        async return() { returns++; return { done: true as const, value: undefined }; },
      };
    },
  };
  return { source, entered, resolve, reject, get reads() { return reads; }, get returns() { return returns; } };
}

for (const keep of [false, true]) {
  for (const late of ["chunk", "failure"] as const) {
    test(`pending stdin cancellation preserves ownership with keep=${keep} and late ${late}`, async t => {
      const controller = new AbortController();
      const memory = createMemoryFuseFileSystem();
      const write = t.mock.fn(memory.write!);
      const fs = { ...memory, write };
      await writeFuseFile(fs, "/unrelated", new TextEncoder().encode("untouched"));
      const input = producer("a\nb\npartial");
      const cleanups: (() => void | Promise<void>)[] = [];
      const context: CommandContext = {
        command: "csplit", args: [...(keep ? ["-k"] : []), "-", "2"], cwd: "/", env: {},
        fs, stdin: input.source, signal: controller.signal,
        stdout: { async write() {} }, stderr: { async write() {} },
        registerCleanup: cleanup => { cleanups.push(cleanup); },
      };
      const baseline = getEventListeners(controller.signal, "abort");
      let settled = false;
      const reason = new Error("cancelled while waiting for stdin");
      const completion = Promise.resolve(createCsplitCommand().execute(context)).then(
        result => { settled = true; return result; },
        error => { settled = true; return error as unknown; },
      );
      await input.entered;
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/xx00")), "a\n");
      const writes = write.mock.callCount();
      controller.abort(reason);
      try {
        await setImmediate();
        assert.equal(settled, true, "the real regex session wrapper must settle before stdin");
        assert.equal(await completion, reason);
        assert.equal(input.returns, 1);
        assert.deepEqual(getEventListeners(controller.signal, "abort"), baseline);
        if (keep) {
          assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/xx00")), "a\n");
          assert.equal((await readFuseFile(fs, "/xx01")).length, 0);
        } else {
          await assert.rejects(readFuseFile(fs, "/xx00"), { code: "ENOENT" });
          await assert.rejects(readFuseFile(fs, "/xx01"), { code: "ENOENT" });
        }
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/unrelated")), "untouched");
      } finally {
        if (late === "chunk") input.resolve({ done: false, value: new TextEncoder().encode("late\n") });
        else input.reject(new Error("late producer failure"));
        await completion;
      }
      await setImmediate();
      for (const cleanup of cleanups) { await cleanup(); await cleanup(); }
      assert.equal(input.reads, 2);
      assert.equal(input.returns, 1);
      assert.equal(write.mock.callCount(), writes, "late results must not write output");
    });
  }
}

for (const end of ["failure", "eof"] as const) {
  test(`pending stdin ${end} settles normally and releases listeners`, async () => {
    const controller = new AbortController();
    const fs = createMemoryFuseFileSystem();
    const input = producer("a\nb\n");
    const baseline = getEventListeners(controller.signal, "abort");
    let stderr = "";
    const completion = createCsplitCommand().execute({
      command: "csplit", args: ["-", "2"], cwd: "/", env: {}, fs,
      stdin: input.source, signal: controller.signal,
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    await input.entered;
    if (end === "failure") input.reject(new FsError("EIO"));
    else input.resolve({ done: true, value: undefined });
    assert.equal((await completion).exitCode, end === "failure" ? 1 : 0);
    assert.equal(input.returns, end === "failure" ? 1 : 0);
    assert.deepEqual(getEventListeners(controller.signal, "abort"), baseline);
    if (end === "failure") {
      assert.match(stderr, /Input\/output error/);
      assert.deepEqual(await readFuseDirectory(fs, "/"), []);
    } else {
      assert.equal(stderr, "");
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/xx00")), "a\n");
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/xx01")), "b\n");
    }
  });
}
