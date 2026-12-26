import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, type CommandContext } from "safe-bash-contracts";
import { createNprocCommand } from "./index.js";

function context(overrides: Partial<CommandContext> = {}): CommandContext {
  return {
    command: "nproc", args: [], cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: createBytePipe().readable,
    stdout: { async write() {} }, stderr: { async write() {} },
    signal: new AbortController().signal,
    ...overrides,
  };
}

test("nproc refuses encoded stdout and diagnostics before allocation or publication", async t => {
  const refusal = new Error("memory refused");
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  for (const args of [[], ["--unknown"], ["--help"], ["--version"], ["--all=x"],
    ["--ignore"], ["--ignore=abc"], ["--ignore=18446744073709551616"], ["operand"]]) {
    let reservations = 0;
    let writes = 0;
    const sink = { async write() { writes++; } };
    const invocation = context({ args, stdout: sink, stderr: sink,
      memoryBudget: { reserve() { reservations++; throw refusal; } },
    });
    encode.mock.resetCalls();
    await assert.rejects(Promise.resolve(createNprocCommand().execute(invocation)), error => error === refusal);
    assert.equal(reservations, 1);
    assert.equal(encode.mock.callCount(), 0);
    assert.equal(writes, 0);
  }
  await assert.rejects(Promise.resolve(createNprocCommand({ limits: { maxArgumentBytes: 1 } }).execute(context({
    args: ["--help"], memoryBudget: { reserve() { throw refusal; } },
  }))), error => error === refusal);
});

test("nproc charges only encoded bytes and retires them once on success and writer failure", async t => {
  const failure = new Error("writer failed");
  for (const mode of ["success", "throw", "reject"] as const) {
    for (const args of [[], ["--unknown"], ["--help"], ["--version"], ["é😀\ud800"]]) {
      let live = 0;
      let releases = 0;
      let reserved = 0;
      let output = "";
      const invocation = context({ args, memoryBudget: { reserve(bytes) {
        assert.equal(live, 0);
        live = bytes;
        reserved += bytes;
        return () => { releases++; live -= bytes; };
      } } });
      const originalEncode = TextEncoder.prototype.encode;
      const encode = t.mock.method(TextEncoder.prototype, "encode", function (this: TextEncoder, text: string) {
        assert.equal(live, Buffer.byteLength(text));
        return originalEncode.call(this, text);
      });
      const sink = { write(chunk: Uint8Array) {
        assert.equal(live, chunk.byteLength);
        output += new TextDecoder().decode(chunk);
        if (mode === "throw") throw failure;
        return mode === "reject" ? Promise.reject(failure) : Promise.resolve();
      } };
      const pending = Promise.resolve(createNprocCommand().execute({ ...invocation, stdout: sink, stderr: sink }));
      if (mode === "success") {
        assert.equal((await pending).exitCode, args.length === 0 || args[0] === "--help" || args[0] === "--version" ? 0 : 1);
      } else {
        await assert.rejects(pending, error => error === failure);
      }
      assert.equal(live, 0);
      assert.equal(releases, 1);
      assert.equal(reserved, Buffer.byteLength(output));
      assert.equal(encode.mock.callCount(), 1);
      if (args.length === 0) assert.equal(output, "4\n");
      if (args[0] === "--unknown") assert.equal(output, "nproc: unrecognized option '--unknown'\nTry 'nproc --help' for more information.\n");
      encode.mock.restore();
    }
  }
});

test("nproc streams admitted diagnostic chunks without corrupting split surrogate pairs", async () => {
  const operand = "a".repeat(16_383 - "nproc: extra operand '".length) + "😀é\ud800".repeat(8);
  const chunks: Uint8Array[] = [];
  let live = 0;
  let reservations = 0;
  let releases = 0;
  const result = await createNprocCommand().execute(context({
    args: [operand],
    memoryBudget: { reserve(bytes) {
      assert.equal(live, 0);
      live = bytes;
      reservations++;
      return () => { live -= bytes; releases++; };
    } },
    stderr: { async write(chunk) {
      assert.equal(live, chunk.byteLength);
      assert.ok(chunk.byteLength <= 3 * 16_384);
      chunks.push(chunk);
    } },
  }));
  assert.equal(result.exitCode, 1);
  const expected = `nproc: extra operand '${operand}'\nTry 'nproc --help' for more information.\n`;
  assert.deepEqual(Buffer.concat(chunks), Buffer.from(expected));
  assert.ok(chunks.length > 1);
  assert.equal(live, 0);
  assert.equal(releases, reservations);
});

test("nproc releases admitted output if encoding fails", async t => {
  const failure = new Error("encoding failed");
  const invocation = context();
  let releases = 0;
  t.mock.method(TextEncoder.prototype, "encode", () => { throw failure; });
  await assert.rejects(Promise.resolve(createNprocCommand().execute({
    ...invocation, memoryBudget: { reserve() { return () => { releases++; }; } },
  })), error => error === failure);
  assert.equal(releases, 1);
});

// Recorded API result: both the ordinary count and --unknown diagnostic used to
// wait for caller-owned sinks after abort, losing the original cancellation value.
for (const [stream, args, output] of [
  ["stdout", [], "4\n"],
  ["stderr", ["--unknown"], "nproc: unrecognized option '--unknown'\nTry 'nproc --help' for more information.\n"],
] as const) {
  for (const settlement of ["resolve", "reject"] as const) {
    test(`nproc preserves ${stream} backpressure until sink ${settlement}`, async () => {
      const failure = new Error("sink failed");
      let settle!: () => void;
      const sinkPending = new Promise<void>((resolve, reject) => {
        settle = settlement === "resolve" ? resolve : () => reject(failure);
      });
      let settled = false;
      let writes = 0;
      const pending = Promise.resolve(createNprocCommand().execute(context({
        args: [...args],
        [stream]: { write(chunk: Uint8Array) {
          writes++;
          assert.equal(new TextDecoder().decode(chunk), output);
          return sinkPending;
        } },
      })));
      void pending.then(() => { settled = true; }, () => { settled = true; });
      const checked = settlement === "reject"
        ? assert.rejects(pending, error => error === failure)
        : pending.then(result => { assert.equal(result.exitCode, stream === "stdout" ? 0 : 1); });
      try {
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(writes, 1);
        assert.equal(settled, false);
      } finally {
        settle();
        await checked;
      }
    });

    for (const abortDuringWrite of [false, true]) {
      test(`nproc aborts ${stream} promptly and retains borrowed output until sink ${settlement} (reentrant: ${abortDuringWrite})`, async () => {
        const controller = new AbortController();
        const reason = { cancelled: true };
        let settle!: () => void;
        const sinkPending = new Promise<void>((resolve, reject) => {
          settle = settlement === "resolve" ? resolve : () => reject(new Error("late sink failure"));
        });
        let started!: () => void;
        const writing = new Promise<void>(resolve => { started = resolve; });
        let live = 0;
        let releases = 0;
        const pending = Promise.resolve(createNprocCommand().execute(context({
          args: [...args],
          signal: controller.signal,
          memoryBudget: { reserve(bytes) {
            live += bytes;
            return () => { releases++; live -= bytes; };
          } },
          [stream]: { write(chunk: Uint8Array) {
            assert.equal(live, chunk.byteLength);
            assert.equal(new TextDecoder().decode(chunk), output);
            started();
            if (abortDuringWrite) controller.abort(reason);
            return sinkPending;
          } },
        })));
        const rejected = assert.rejects(pending, error => error === reason);
        await writing;
        controller.abort(reason);
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([rejected, new Promise<void>((_, reject) => {
            timer = setTimeout(() => reject(new Error("abort waited for sink settlement")), 500);
          })]);
          assert.equal(live, Buffer.byteLength(output));
          assert.equal(releases, 0);
        } finally {
          clearTimeout(timer);
          settle();
          await sinkPending.catch(() => {});
          await new Promise(resolve => setImmediate(resolve));
        }
        assert.equal(live, 0);
        assert.equal(releases, 1);
        await assert.rejects(pending, error => error === reason);
      });
    }
  }
}
