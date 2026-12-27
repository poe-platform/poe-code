import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./helpers.js";

const args = ["-f", "ISO-8859-1", "-t", "UTF-8"];

test("Latin1 conversion preserves every byte, including C1 controls, across output windows", async () => {
  for (const chunkSize of [1, 255, 16_384, 40_000]) {
    const input = Uint8Array.from({ length: chunkSize < 256 ? 256 : 40_000 }, (_, index) => index % 256);
    const expected = Buffer.from(Buffer.from(input).toString("latin1")).toString("hex");
    const result = await run(args, undefined, {}, {
      stdin: { async *[Symbol.asyncIterator]() {
        for (let offset = 0; offset < input.length; offset += chunkSize) yield input.subarray(offset, offset + chunkSize);
      } },
    });
    assert.deepEqual(result, { exitCode: 0, stdoutHex: expected, stderrHex: "" });
  }
});

test("Latin1 expansion admits the complete output chunk at the exact byte budget", async () => {
  const input = Uint8Array.of(0, 127, 128, 159, 233, 255);
  const expected = Buffer.from(Buffer.from(input).toString("latin1"));
  const result = await run(args, input, { limits: { maxOutputBytes: expected.length } });
  assert.deepEqual(result, { exitCode: 0, stdoutHex: expected.toString("hex"), stderrHex: "" });
  const limited = await run(args, input, { limits: { maxOutputBytes: expected.length - 1 } });
  assert.deepEqual(limited, { exitCode: 1, stdoutHex: "", stderrHex: Buffer.from("iconv: output bytes limit exceeded\n").toString("hex") });
});
