import assert from "node:assert/strict";
import test from "node:test";
import { FsError, type ByteSource } from "safe-bash-contracts";
import { deferred, run } from "./helpers.js";

test("filename lists bound empty chunks and close the producer on step exhaustion", async () => {
  let pulled = 0, closed = false;
  const stdin = (async function* () {
    try {
      for (let index = 0; index < 40; index++) {
        pulled++;
        yield new Uint8Array();
      }
    } finally { closed = true; }
  })();
  const result = await run(["-f", "-"], { limits: { maxSteps: 8 } }, { stdin });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /step limit exceeded/);
  assert.equal(result.stdout, "");
  assert.ok(pulled > 0 && pulled < 40);
  assert.equal(closed, true);
});

test("filename lists charge chunk work in addition to payload bytes", async () => {
  let reachedEof = false;
  const stdin = (async function* () {
    yield Buffer.from("entry");
    reachedEof = true;
  })();
  const result = await run(["-f", "-"], { limits: { maxSteps: 8 } }, { stdin });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /step limit exceeded/);
  assert.equal(result.stdout, "");
  assert.equal(reachedEof, false);
});

test("empty filename lists succeed at EOF with or without empty chunks", async () => {
  for (const count of [0, 2]) {
    const stdin = (async function* () {
      for (let index = 0; index < count; index++) yield new Uint8Array();
    })();
    const result = await run(["-f", "-"], { limits: { maxSteps: 8 } }, { stdin });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
  }
});

test("filename-list cancellation closes a pending read and preserves its reason", async () => {
  const started = deferred(), controller = new AbortController();
  const reason = new FsError("ENOENT", { message: "cancel filename list" });
  let returned = false, rejectRead!: (reason: unknown) => void;
  const stdin: ByteSource = { [Symbol.asyncIterator]() { return {
    next() { started.resolve(); return new Promise((_resolve, reject) => { rejectRead = reject; }); },
    async return() { returned = true; return { done: true, value: undefined }; },
  }; } };
  const running = run(["-f", "-"], {}, { stdin, signal: controller.signal });
  const check = assert.rejects(running, error => error === reason);
  await started.promise;
  controller.abort(reason);
  await check;
  rejectRead(new Error("late filename-list read failure"));
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(returned, true);
});
