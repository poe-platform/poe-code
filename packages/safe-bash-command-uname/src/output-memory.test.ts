import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, type CommandContext } from "safe-bash-contracts";
import { createUnameCommand } from "./index.js";

function context(overrides: Partial<CommandContext> = {}): CommandContext {
  return {
    command: "uname", args: [], cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: createBytePipe().readable,
    stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write() { assert.fail("unexpected stderr"); } },
    signal: new AbortController().signal,
    ...overrides,
  };
}

for (const args of [[], ["--unknown"], ["--ker"], ["--machine=x"],
  ["-z"], ["operand"], ["--help"], ["--version"], ["--too-long"]]) {
  test(`uname admits encoded output before publishing ${JSON.stringify(args)}`, async () => {
    const refused = { refused: true };
    let reservations = 0;
    const invocation = context({ args, memoryBudget: {
      reserve() { reservations++; throw refused; },
    } });
    const command = createUnameCommand(args[0] === "--too-long"
      ? { limits: { maxArgumentBytes: 1 } } : {});
    await assert.rejects(async () => command.execute(invocation), error => error === refused);
    assert.equal(reservations, 1);
  });
}

test("uname refuses before allocating encoded bytes", async t => {
  const refused = { refused: true };
  const invocation = context({ memoryBudget: { reserve() { throw refused; } } });
  const encode = t.mock.method(TextEncoder.prototype, "encode", () => {
    assert.fail("encoding must follow admission");
  });
  await assert.rejects(async () => createUnameCommand().execute(invocation), error => error === refused);
  assert.equal(encode.mock.callCount(), 0);
});

for (const args of [[], ["--unknown"], ["--help"], ["--version"]]) {
  test(`uname accounts only encoded storage and releases it ${JSON.stringify(args)}`, async () => {
    let live = 0;
    let reservations = 0;
    let releases = 0;
    const sink = { async write(chunk: Uint8Array) {
      assert.equal(live, chunk.byteLength);
      assert.equal(chunk.buffer.byteLength, chunk.byteLength);
    } };
    await createUnameCommand({ kernelName: "é😀\ud800" }).execute(context({
      args, stdout: sink, stderr: sink,
      memoryBudget: { reserve(bytes) {
        live += bytes;
        reservations++;
        return () => { live -= bytes; releases++; };
      } },
    }));
    assert.equal(reservations, 1);
    assert.equal(releases, 1);
    assert.equal(live, 0);
  });
}

for (const synchronous of [false, true]) {
  test(`uname releases encoded storage on ${synchronous ? "synchronous" : "asynchronous"} write failure`, async () => {
    const failure = { writer: true };
    let releases = 0;
    await assert.rejects(async () => createUnameCommand().execute(context({
      memoryBudget: { reserve() { return () => { releases++; }; } },
      stdout: { write() {
        if (synchronous) throw failure;
        return Promise.reject(failure);
      } },
    })), error => error === failure);
    assert.equal(releases, 1);
  });
}

for (const reject of [false, true]) {
  for (const abortDuringWrite of [false, true]) {
    test(`uname cancels promptly and retains borrowed storage until ${reject ? "rejection" : "success"}, abort during write: ${abortDuringWrite}`, { timeout: 2000 }, async () => {
      const controller = new AbortController();
      const cancelled = { cancelled: true };
      let resolveWrite!: () => void;
      let rejectWrite!: (reason: unknown) => void;
      const pending = new Promise<void>((resolve, reject) => {
        resolveWrite = resolve;
        rejectWrite = reject;
      });
      let startWrite!: () => void;
      const started = new Promise<void>(resolve => { startWrite = resolve; });
      let live = 0;
      let releases = 0;
      let borrowed: Uint8Array | undefined;
      const running = createUnameCommand().execute(context({
        signal: controller.signal,
        memoryBudget: { reserve(bytes) {
          live += bytes;
          return () => { live -= bytes; releases++; };
        } },
        stdout: { write(chunk) {
          borrowed = chunk;
          startWrite();
          if (abortDuringWrite) controller.abort(cancelled);
          return pending;
        } },
      }));
      const rejected = assert.rejects(async () => running, error => error === cancelled);
      await started;
      assert.equal(live, 6);
      controller.abort(cancelled);
      try {
        await rejected;
        assert.equal(live, 6);
        assert.equal(releases, 0);
        assert.equal(new TextDecoder().decode(borrowed), "Linux\n");
      } finally {
        if (reject) rejectWrite({ lateFailure: true });
        else resolveWrite();
        await pending.catch(() => {});
      }
      assert.equal(live, 0);
      assert.equal(releases, 1);
    });
  }
}

test("uname keeps UTF-8 chunks bounded and intact across surrogate boundaries", async () => {
  const name = "x".repeat(16_383) + "😀é\ud800";
  const chunks: Uint8Array[] = [];
  let live = 0;
  let reservations = 0;
  let releases = 0;
  await createUnameCommand({ kernelName: name }).execute(context({
    memoryBudget: { reserve(bytes) {
      assert.equal(live, 0);
      live = bytes;
      reservations++;
      return () => { live = 0; releases++; };
    } },
    stdout: { async write(chunk) {
      assert.equal(live, chunk.byteLength);
      assert.ok(live <= 48 * 1024);
      chunks.push(chunk);
    } },
  }));
  assert.equal(reservations, 2);
  assert.equal(releases, 2);
  assert.equal(live, 0);
  assert.deepEqual(Buffer.concat(chunks), Buffer.from(name + "\n"));
});
