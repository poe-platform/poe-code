import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./helpers.js";

const args = ["-f", "UTF-8", "-t", "UTF-8"];

test("writes converted bytes before requesting more input", async () => {
  const output: number[] = [];
  let closed = 0;
  const result = await run(args, undefined, {}, {
    stdin: { async *[Symbol.asyncIterator]() {
      try {
        yield Uint8Array.of(65);
        assert.deepEqual(output, [65]);
        yield Uint8Array.of(66);
      } finally { closed++; }
    } },
    stdout: { async write(bytes) { output.push(...bytes); } },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderrHex, "");
  assert.deepEqual(output, [65, 66]);
  assert.equal(closed, 1);
});

test("retained memory does not grow with the operand", async () => {
  let output = 0;
  const result = await run(args, undefined, { limits: { maxBufferedBytes: 40_000 } }, {
    stdin: { async *[Symbol.asyncIterator]() { for (let i = 0; i < 100; i++) yield new Uint8Array(1024).fill(65); } },
    stdout: { async write(bytes) { output += bytes.length; } },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(output, 102400);
  assert.equal(result.stderrHex, "");
});

for (const [encoding, hex] of [
  ["UTF-8", "41e282acf09f988042"],
  ["UTF-16", "feff0041d83dde000042"],
  ["UTF-32", "0000feff000000410001f60000000042"],
  ["EUC-JP", "418fa2af42"],
  ["SHIFT_JIS", "4182a042"],
] as const) test(`preserves ${encoding} conversion across every byte boundary`, async () => {
  const input = Buffer.from(hex, "hex");
  const options = ["-f", encoding, "-t", "UTF-16"];
  const expected = await run(options, input);
  for (let split = 1; split < input.length; split++) {
    assert.deepEqual(await run(options, undefined, {}, {
      stdin: { async *[Symbol.asyncIterator]() { yield input.subarray(0, split); yield new Uint8Array(); yield input.subarray(split); } },
    }), expected);
  }
});

test("reports absolute illegal byte position after earlier chunks", async () => {
  const result = await run(args, undefined, {}, {
    stdin: { async *[Symbol.asyncIterator]() { yield Uint8Array.of(65, 66); yield Uint8Array.of(67, 255); } },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdoutHex, "414243");
  assert.equal(Buffer.from(result.stderrHex, "hex").toString(), "iconv: illegal input sequence at position 3\n");
});

test("closes an endless producer when the output consumer cancels", async () => {
  const controller = new AbortController();
  const reason = new Error("consumer stopped");
  let reads = 0, closed = 0;
  await assert.rejects(run(args, undefined, {}, {
    stdin: { async *[Symbol.asyncIterator]() {
      try { for (;;) { reads++; yield Uint8Array.of(65); } }
      finally { closed++; }
    } },
    stdout: {
      async write() { throw new Error("owned output must be used"); },
      ownedOutput: { consumerClosed: controller.signal, async write() { controller.abort(reason); } },
    },
  }), error => error === reason);
  assert.equal(reads, 1);
  assert.equal(closed, 1);
});

test("reports a truncated character after emitting complete characters", async () => {
  const result = await run(args, undefined, {}, {
    stdin: { async *[Symbol.asyncIterator]() { yield Uint8Array.of(65, 0xe2); yield Uint8Array.of(0x82); } },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdoutHex, "41");
  assert.equal(Buffer.from(result.stderrHex, "hex").toString(), "iconv: incomplete character or shift sequence at end of buffer\n");
});

test("does not request more input after a fatal conversion error", async () => {
  let closed = 0;
  const result = await run(args, undefined, {}, {
    stdin: { async *[Symbol.asyncIterator]() {
      try { yield Uint8Array.of(65, 255); assert.fail("must not read past the illegal sequence"); }
      finally { closed++; }
    } },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdoutHex, "41");
  assert.equal(closed, 1);
});
