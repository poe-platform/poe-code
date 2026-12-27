import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, FsError, type CommandContext } from "safe-bash-contracts";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { createExpandCommand } from "./index.js";

function fixture(chunks: Uint8Array[], args: string[] = []) {
  const controller = new AbortController();
  const values = createCommandArguments(args);
  const output: number[] = [];
  const state = { reads: 0, returned: 0, writes: 0, stderr: "" };
  const context: CommandContext = {
    command: "expand", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C.UTF-8" },
    fs: createMemoryFuseFileSystem(), signal: controller.signal,
    stdin: { [Symbol.asyncIterator]() { return {
      async next() {
        const value = chunks[state.reads++];
        return value === undefined ? { done: true, value: undefined } : { done: false, value };
      },
      async return() { state.returned++; return { done: true, value: undefined }; },
    }; } },
    stdout: { async write(bytes) { state.writes++; output.push(...bytes); } },
    stderr: { async write(bytes) { state.stderr += new TextDecoder().decode(bytes); } },
  };
  return { context, controller, state, output };
}

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

test("expand charges input bytes and generated spaces while enforcing existing byte caps", async () => {
  for (const [limits, label] of [
    [{ maxSteps: 10 }, "step"], [{ maxOutputBytes: 8 }, "output"],
    [{ maxInputBytes: 3 }, "input"], [{ maxChunkBytes: 3 }, "chunk"],
  ] as const) {
    const f = fixture([encode("é\tX"), encode("unread")]);
    const result = await createExpandCommand({ limits }).execute(f.context);
    assert.equal(result.exitCode, 1);
    assert.ok(f.state.stderr.includes(`${label} limit exceeded`), f.state.stderr);
    assert.equal(f.state.reads, 1);
    assert.equal(f.state.returned, 1);
    assert.equal(f.state.writes, 0);
  }
  const f = fixture([encode("é\tX")]);
  assert.equal((await createExpandCommand({ limits: { maxOutputBytes: 10 } }).execute(f.context)).exitCode, 0);
  assert.deepEqual(Uint8Array.from(f.output), encode("é       X"));
});

test("expand streams an unterminated line with only incomplete UTF-8 carry", async () => {
  const input = encode("é\u0301\u3000\ufeff".repeat(20) + "\tX");
  const f = fixture(Array.from(input, byte => Uint8Array.of(byte)));
  assert.equal((await createExpandCommand({ limits: { maxRecordBytes: 1, maxChunkBytes: 1 } }).execute(f.context)).exitCode, 0);
  assert.deepEqual(Uint8Array.from(f.output), encode("é\u0301\u3000\ufeff".repeat(20) + "    X"));
  assert.equal(f.state.returned, 1);
});

test("expand awaits output before requesting another input chunk", async () => {
  const f = fixture([Uint8Array.of(0xc3), Uint8Array.of(0xa9, 9, 88)]);
  let started!: () => void, release!: () => void;
  const firstWrite = new Promise<void>(resolve => { started = resolve; });
  const released = new Promise<void>(resolve => { release = resolve; });
  f.context.stdout.write = async bytes => {
    f.output.push(...bytes);
    if (++f.state.writes === 1) { started(); await released; }
  };
  const running = createExpandCommand().execute(f.context);
  await firstWrite;
  assert.equal(f.state.reads, 1);
  assert.deepEqual(f.output, [0xc3]);
  release();
  assert.equal((await running).exitCode, 0);
  assert.deepEqual(Uint8Array.from(f.output), encode("é       X"));
});

test("expand stops and returns its iterator on downstream EPIPE", async () => {
  const f = fixture([Uint8Array.of(0xc3), Uint8Array.of(0xa9, 9, 88)]);
  f.context.stdout.write = async () => { throw new FsError("EPIPE"); };
  assert.equal((await createExpandCommand().execute(f.context)).exitCode, 141);
  assert.equal(f.state.reads, 1);
  assert.equal(f.state.returned, 1);
  assert.equal(f.state.stderr, "");
});

for (const expanding of [false, true]) {
  test(`expand cancels ${expanding ? "generated spaces" : "split UTF-8"} within one 4096-step quantum`, async () => {
    const f = fixture(expanding ? [Uint8Array.of(9)]
      : Array.from({ length: 8192 }, (_, index) => Uint8Array.of(index % 2 ? 0xa9 : 0xc3)), expanding ? ["-t", "1000000"] : []);
    const reason = new Error("cancel expand");
    let checkpoints = 0;
    registerYieldCheckpoint(f.controller.signal, () => { checkpoints++; f.controller.abort(reason); });
    await assert.rejects(async () => createExpandCommand({ limits: { maxChunkBytes: 1 } }).execute(f.context), error => error === reason);
    assert.equal(checkpoints, 1);
    assert.ok(f.state.writes > 0 && f.state.writes <= 4096, `${f.state.writes} writes`);
    assert.ok(f.state.reads <= 4096, `${f.state.reads} reads`);
    assert.equal(f.state.returned, 1);
    assert.equal(f.state.stderr, "");
  });
}

test("expand decodes each operand separately while retaining the column", async () => {
  const f = fixture([], ["/one", "/two"]);
  await writeFuseFile(f.context.fs, "/one", Uint8Array.of(0xc3));
  await writeFuseFile(f.context.fs, "/two", Uint8Array.of(0xa9, 9, 88));
  assert.equal((await createExpandCommand().execute(f.context)).exitCode, 0);
  assert.deepEqual(Uint8Array.from(f.output), encode("é      X"));
});

test("expand rejects unsupported encodings before reading, after information options", async () => {
  const f = fixture([encode("text")]);
  f.context.env.LC_ALL = "en_US.ISO-8859-1";
  assert.equal((await createExpandCommand().execute(f.context)).exitCode, 1);
  assert.equal(f.state.reads, 0);
  assert.ok(f.state.stderr.includes("Unavailable locale profile"));
  const info = fixture([], ["--help"]);
  info.context.env.LC_ALL = "en_US.ISO-8859-1";
  assert.equal((await createExpandCommand().execute(info.context)).exitCode, 0);
});

test("expand bounds ordinary ASCII column accounting without per-byte checks", async t => {
  const { Session } = await import("safe-bash-text-stream-engine/stream-inspection/shared");
  const check = t.mock.method(Session.prototype, "check");
  const input = encode("a ".repeat(8192) + "\tX\b\t\0\n");
  const f = fixture([input]);
  assert.equal((await createExpandCommand().execute(f.context)).exitCode, 0);
  assert.deepEqual(Uint8Array.from(f.output), encode("a ".repeat(8192) + "        X\b        \0\n"));
  assert.ok(check.mock.calls.filter(call => call.arguments[2] === "column").length < 16);
});

test("expand cancels an ordinary ASCII span at the existing work quantum", async () => {
  const f = fixture([encode("a".repeat(8192))]);
  const reason = new Error("cancel ASCII span");
  let checkpoints = 0;
  registerYieldCheckpoint(f.controller.signal, () => { checkpoints++; f.controller.abort(reason); });
  await assert.rejects(async () => createExpandCommand().execute(f.context), error => error === reason);
  assert.equal(checkpoints, 1);
  assert.equal(f.state.writes, 0);
  assert.equal(f.state.reads, 1);
  assert.equal(f.state.returned, 1);
});
