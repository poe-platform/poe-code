import assert from "node:assert/strict";
import test from "node:test";
import { boundedCodec } from "./bounded-codec.js";
import { CodecReader } from "./codec.js";
import { CompressedDataError } from "./errors.js";
import { createOptionsParser, formats } from "./options.js";
import { DecodedBudget, transform } from "./stream.js";

// XZ Utils 5.4.5: footer corruption still emits "hello\n", then exits 1.
const corrupt = Buffer.from("/Td6WFoAAATm1rRGAgAhARYAAAB0L+WjAQAFaGVsbG8KAAAApWCX8ZT2/eAAAR4GwS+kHR+2830BAAABAARZWg==", "base64");

for (const size of [corrupt.length, 7, 1]) {
  test(`XZ preserves decoded bytes before footer failure with ${size}-byte input chunks`, async () => {
    const signal = new AbortController().signal;
    const reader = new CodecReader((async function* () {
      for (let offset = 0; offset < corrupt.length; offset += size) yield corrupt.subarray(offset, offset + size);
      assert.fail("footer corruption must fail without requesting more input");
    })(), signal);
    const parts: Uint8Array[] = [];
    const failures: unknown[] = [];
    let live = 0;
    const output = boundedCodec(reader, {
      format: "xz", decompress: true, level: 6,
      onFailure: error => { failures.push(error); },
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
    }, signal);
    try {
      await assert.rejects(async () => {
        for await (const part of output) {
          assert.ok(live >= part.length);
          parts.push(part);
        }
      }, CompressedDataError);
      assert.equal(Buffer.concat(parts).toString(), "hello\n");
      assert.equal(failures.length, 1);
      assert.equal(live, 0);
    } finally { await reader.close(); }
  });
}

for (const outcome of ["abort", "return"] as const) {
  test(`XZ releases storage when the consumer ${outcome}s after decoded footer-error output`, async () => {
    const controller = new AbortController();
    const reason = new Error("stop reading");
    const reader = new CodecReader((async function* () { yield corrupt; assert.fail("unexpected input read"); })(), controller.signal);
    let live = 0;
    const output = boundedCodec(reader, {
      format: "xz", decompress: true, level: 6,
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
    }, controller.signal);
    try {
      const first = await output.next();
      assert.equal(Buffer.from(first.value!).toString(), "hello\n");
      assert.ok(live > 0);
      if (outcome === "abort") {
        controller.abort(reason);
        await assert.rejects(output.next(), error => error === reason);
      } else await output.return(undefined);
      assert.equal(live, 0);
    } finally { await output.return(undefined); await reader.close(); }
  });
}

test("XZ footer-error output still obeys the decoded byte budget", async () => {
  const parse = createOptionsParser([{ ...formats.xz, format: "xz", names: ["xz"] }]);
  const budget = new DecodedBudget(5);
  await assert.rejects(transform((async function* () { yield corrupt; })(), async output => {
    for await (const ignored of output) assert.fail("over-budget bytes must not reach the sink");
  }, parse("xz", ["-dc"]), new AbortController().signal, Infinity, budget), /decoded byte limit exceeded/);
  assert.equal(budget.exceeded, true);
});

test("XZ retains valid, concatenated and truncated stream behavior", async () => {
  const valid = Buffer.from(corrupt);
  valid[valid.length - 5]! ^= 1;
  for (const [bytes, expected, fails] of [
    [valid, "hello\n", false],
    [Buffer.concat([valid, valid]), "hello\nhello\n", false],
    [Buffer.concat([valid, corrupt]), "hello\nhello\n", true],
    [valid.subarray(0, -1), "hello\n", true],
  ] as const) {
    const signal = new AbortController().signal;
    const reader = new CodecReader((async function* () { yield bytes; })(), signal);
    const parts: Uint8Array[] = [];
    const collect = async () => {
      for await (const part of boundedCodec(reader, { format: "xz", decompress: true, level: 6 }, signal)) parts.push(part);
    };
    try {
      if (fails) await assert.rejects(collect(), CompressedDataError);
      else await collect();
      assert.equal(Buffer.concat(parts).toString(), expected);
    } finally { await reader.close(); }
  }
});
