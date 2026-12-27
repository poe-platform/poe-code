import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { RecordBuffer } from "safe-bash-text-stream-engine/stream-inspection/shared";
import { createStringsCommand, type StringsLimits } from "./index.js";

async function run(bytes: Uint8Array, args: string[] = [], chunkSize = bytes.length || 1,
  limits: Partial<StringsLimits> = {}, signal = new AbortController().signal) {
  const output: Uint8Array[] = [];
  let stderr = "";
  const context: CommandContext = {
    command: "strings", args: createCommandArguments(args).args, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal,
    stdin: (async function* () {
      for (let offset = 0; offset < bytes.length; offset += chunkSize) yield bytes.subarray(offset, offset + chunkSize);
    })(),
    stdout: { async write(chunk) { output.push(chunk.slice()); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
  };
  const result = await createStringsCommand({ limits }).execute(context);
  return { ...result, stdout: Buffer.concat(output), stderr };
}

test("single-byte scans do not allocate promises in proportion to input bytes", async () => {
  for (const byte of [0, 65]) {
    const counts: number[] = [];
    for (const size of [64, 512]) {
      let promises = 0;
      const hook = createHook({ init(_id, type) { if (type === "PROMISE") promises++; } });
      hook.enable();
      try {
        const result = await run(new Uint8Array(size).fill(byte));
        assert.equal(result.exitCode, 0, result.stderr);
      } finally { hook.disable(); }
      counts.push(promises);
    }
    assert.ok(counts[1]! - counts[0]! < 100, `byte ${byte}: ${counts.join(" → ")} promises`);
  }
});

test("short qualifying runs do not allocate promises in proportion to record count", async () => {
  const counts: number[] = [];
  for (const count of [8, 80]) {
    let promises = 0;
    const hook = createHook({ init(_id, type) { if (type === "PROMISE") promises++; } });
    hook.enable();
    try {
      assert.deepEqual(await run(Buffer.from("hello\0".repeat(count))), {
        exitCode: 0, stdout: Buffer.from("hello\n".repeat(count)), stderr: "",
      });
    } finally { hook.disable(); }
    counts.push(promises);
  }
  assert.ok(counts[1]! - counts[0]! < 100, `${counts.join(" → ")} promises`);
});

test("ASCII, high bytes, whitespace, offsets, minimum lengths and separators survive chunk boundaries", async () => {
  const input = Buffer.from([0, 65, 66, 9, 67, 0x80, 0xff, 68, 127, 69, 10, 11, 12, 13, 70, 0, 71]);
  for (const [args, expected] of [
    [["-n", "1"], Buffer.from("AB\tC\nD\nE\nF\nG\n")],
    [["-e", "S", "-n", "1"], Buffer.from([65, 66, 9, 67, 128, 255, 68, 10, 69, 10, 70, 10, 71, 10])],
    [["-w", "-n", "2"], Buffer.from("AB\tC\nE\n\v\f\rF\n")],
    [["-f", "-t", "x", "-n", "2", "-s", ":"], Buffer.from("{standard input}:       1 AB\tC:")],
    [["-n", "5"], Buffer.alloc(0)],
  ] as const) {
    for (const chunkSize of [1, 3, input.length]) {
      assert.deepEqual(await run(input, [...args], chunkSize), { exitCode: 0, stdout: expected, stderr: "" });
    }
  }
});

test("Unicode modes retain incomplete and invalid sequences across chunk boundaries", async () => {
  const input = Buffer.from([65, 0xc3, 0xa9, 66, 0, 67, 0xe2, 0x82, 68, 0xf0, 0xc2, 0xa2, 69, 0x80, 70, 0xc3]);
  for (const [mode, expected] of [
    ["default", "      0 A|      3 B|      5 C|      8 D|      c E|      e F|"],
    ["invalid", "      0 A|      3 B|      5 C|      8 D|      c E|      e F|"],
    ["locale", "      0 AéB|      5 C|      8 D|      a ¢E|      e F|"],
    ["hex", "      0 A<0xc3a9>B|      5 C|      8 D|      a <0xc2a2>E|      e F|"],
    ["escape", "      0 A\\u00e9B|      5 C|      8 D|      a \\u00a2E|      e F|"],
    ["highlight", "      0 A\\u00e9B|      5 C|      8 D|      a \\u00a2E|      e F|"],
  ]) {
    for (const chunkSize of [1, 2, 3, input.length]) {
      assert.deepEqual(await run(input, ["-U", mode!, "-n", "1", "-t", "x", "-s", "|"], chunkSize), {
        exitCode: 0, stdout: Buffer.from(expected!), stderr: "",
      });
    }
  }
  assert.equal((await run(Buffer.from("éé\0ééé"), ["-U", "hex", "-n", "3"], 1)).stdout.toString(), "<0xc3a9>".repeat(3) + "\n");
});

test("single-byte fast paths retain finite input, record, output and step budgets", async () => {
  for (const [bytes, limits, label, stdout] of [
    [Buffer.alloc(16), { maxSteps: 16 }, "step", ""],
    [Buffer.alloc(16, 65), { maxSteps: 16 }, "step", "AAAA"],
    [Buffer.alloc(16), { maxInputBytes: 15 }, "input", ""],
    [Buffer.alloc(16, 65), { maxRecordBytes: 15 }, "record", "AAAA"],
    [Buffer.from("hello\0"), { maxOutputBytes: 4 }, "output", "hell"],
  ] as const) {
    const result = await run(bytes, [], bytes.length, limits);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout.toString(), stdout);
    assert.ok(result.stderr.includes(`${label} limit exceeded`), result.stderr);
  }
  assert.deepEqual(await run(Buffer.from("hello\0"), [], 2, { maxInputBytes: 6, maxRecordBytes: 5, maxOutputBytes: 6, maxChunkBytes: 2 }), {
    exitCode: 0, stdout: Buffer.from("hello\n"), stderr: "",
  });
});

test("binary and ASCII scans preserve cancellation at cooperative checkpoints", async () => {
  for (const byte of [0, 65]) {
    const controller = new AbortController();
    const reason = new Error("cancel scan");
    registerYieldCheckpoint(controller.signal, () => controller.abort(reason));
    await assert.rejects(run(Buffer.alloc(16384, byte), [], 16384, {}, controller.signal), error => error === reason);
  }
});


test("batched labels, records and separators survive small output buffers", async () => {
  assert.deepEqual(await run(Buffer.from("hello\0world"), ["-f", "-t", "x", "-s", "abcdefghijklmnopq"], 11, { maxChunkBytes: 11 }), {
    exitCode: 0,
    stdout: Buffer.from("{standard input}:       0 helloabcdefghijklmnopq{standard input}:       6 worldabcdefghijklmnopq"),
    stderr: "",
  });
});


test("qualifying printable runs copy spans instead of buffering every byte", async context => {
  const push = context.mock.method(RecordBuffer.prototype, "push");
  const input = Buffer.alloc(40000, 65);
  const result = await run(input, [], 16384);
  assert.deepEqual(result, { exitCode: 0, stdout: Buffer.concat([input, Buffer.from("\n")]), stderr: "" });
  assert.equal(push.mock.callCount(), 4);
});
