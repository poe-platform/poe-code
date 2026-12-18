import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { type CommandContext } from "safe-bash-contracts";
import { createFactorCommand } from "./index.js";

function context(terminal: boolean | undefined): CommandContext {
  return {
    command: "factor", args: [], cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() { yield new TextEncoder().encode("12\n"); } },
    stdout: { async write() {} }, stderr: { async write() { assert.fail("unexpected diagnostic"); } },
    ...(terminal === undefined ? {} : { shellPredicates: {
      variable: () => false, reference: () => false, option: () => false, terminal: (fd: number) => terminal && fd === 1,
    } }),
  };
}

for (const terminal of [true, false, undefined]) {
  test(`factor delivers completed records before the next read only for terminal stdout: ${terminal}`, async () => {
    let finishInput!: (value: IteratorResult<Uint8Array>) => void, onRead!: () => void;
    const eof = new Promise<IteratorResult<Uint8Array>>(resolve => { finishInput = resolve; });
    const waiting = new Promise<void>(resolve => { onRead = resolve; });
    const chunks: Uint8Array[] = [];
    const queries: number[] = [];
    let reads = 0;
    const input = context(terminal);
    const execution = createFactorCommand().execute({
      ...input,
      ...(terminal === undefined ? {} : { shellPredicates: {
        ...input.shellPredicates!, terminal(fd: number) { queries.push(fd); return terminal && fd === 1; },
      } }),
      stdin: { [Symbol.asyncIterator]() { return {
        async next() {
          reads++;
          if (reads === 1) return { done: false as const, value: new TextEncoder().encode("12\n15\n") };
          onRead();
          return eof;
        },
      }; } },
      stdout: { async write() { assert.fail("expected owned output"); }, ownedOutput: {
        consumerClosed: new AbortController().signal,
        async write(bytes) { chunks.push(bytes); },
      } },
    });
    try {
      await Promise.race([waiting, execution]);
      assert.equal(reads, 2);
      assert.deepEqual(chunks.map(chunk => new TextDecoder().decode(chunk)), terminal ? ["12: 2 2 3\n", "15: 3 5\n"] : []);
      assert.deepEqual(queries, terminal === undefined ? [] : [1]);
    } finally { finishInput({ done: true, value: undefined }); }
    assert.equal((await execution).exitCode, 0);
    assert.deepEqual(chunks.map(chunk => new TextDecoder().decode(chunk)), terminal ? ["12: 2 2 3\n", "15: 3 5\n"] : ["12: 2 2 3\n15: 3 5\n"]);
  });
}

for (const outcome of ["success", "write failure", "cancellation"] as const) {
  test(`factor terminal writes await backpressure and release memory: ${outcome}`, async () => {
    let finishWrite!: () => void, failWrite!: (reason: Error) => void, onWrite!: () => void;
    const pending = new Promise<void>((resolve, reject) => { finishWrite = resolve; failWrite = reject; });
    const writing = new Promise<void>(resolve => { onWrite = resolve; });
    const controller = new AbortController();
    const reason = new Error(outcome);
    let reads = 0, returns = 0, live = 0;
    const execution = createFactorCommand().execute({
      ...context(true), signal: controller.signal,
      memoryBudget: { reserve(size) {
        live += size;
        let released = false;
        return () => { assert.equal(released, false); released = true; live -= size; };
      } },
      stdin: { [Symbol.asyncIterator]() { return {
        async next() {
          reads++;
          if (reads === 1) return { done: false as const, value: new TextEncoder().encode("12\n") };
          return { done: true as const, value: undefined };
        },
        async return() { returns++; return { done: true as const, value: undefined }; },
      }; } },
      stdout: { async write(bytes) {
        assert.equal(new TextDecoder().decode(bytes), "12: 2 2 3\n");
        assert.ok(live >= 1024 + bytes.length, "output copy remains admitted while writing");
        onWrite();
        await pending;
      } },
    });
    const result = outcome === "success" ? execution : assert.rejects(async () => execution, error => error === reason);
    try {
      await Promise.race([writing, result]);
      assert.equal(reads, 1, "do not advance stdin while a terminal write is pending");
      assert.equal(returns, 0);
      if (outcome === "cancellation") controller.abort(reason);
    } finally {
      if (outcome === "write failure") failWrite(reason);
      else finishWrite();
    }
    await result;
    assert.equal(reads, outcome === "success" ? 2 : 1);
    assert.equal(returns, outcome === "success" ? 0 : 1);
    assert.equal(live, 0);
  });
}

for (const [limit, maximum, message] of [
  ["maxOutputBytes", 8, "output bytes"],
  ["maxWork", 1, "work"],
  ["maxBufferedBytes", 1200, "buffered bytes"],
] as const) {
  test(`factor terminal output retains ${limit}`, async () => {
    let writes = 0, live = 0, stderr = "";
    const result = await createFactorCommand({ limits: { [limit]: maximum } }).execute({
      ...context(true),
      memoryBudget: { reserve(size) { live += size; return () => { live -= size; }; } },
      stdout: { async write() { writes++; } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(stderr, `factor: ${message} limit exceeded\n`);
    assert.equal(writes, 0);
    assert.equal(live, 0);
  });
}
