import assert from "node:assert/strict";
import test from "node:test";
import {RustByteDecoder, CodecFormat, CodecStatus} from "./index.js";

test("PDF byte codecs share bounded transfers across split input and output", () => {
  for (const [format, input, expected] of [
    [CodecFormat.Hex, new TextEncoder().encode("00 Af9>ignored"), [0, 175, 144]],
    [CodecFormat.Ascii85, new TextEncoder().encode("z!!~ignored"), [0, 0, 0, 0, 0]],
    [CodecFormat.Ascii85, new TextEncoder().encode("uuuuu"), [8, 120, 14, 196]],
    [CodecFormat.RunLength, Uint8Array.of(0, 1, 254), [1, 0, 0, 0]],
    [CodecFormat.RunLength, Uint8Array.of(129, 65, 128), new Array<number>(128).fill(65)],
  ] as const) for (const size of [1, 7, 65536]) {
    const codec = new RustByteDecoder(format), actual: number[] = [];
    let at = 0;
    let finalize = false;
    try {
      for (;;) {
        const end = Math.min(input.length, at + 3), output = new Uint8Array(size);
        const step = codec.push(input.subarray(at, end), output, finalize || end === input.length);
        at += step.read; actual.push(...output.subarray(0, step.written));
        if (step.status === CodecStatus.End) break;
        finalize = step.status === CodecStatus.Finalize;
        assert.ok(finalize || step.status === CodecStatus.Input || step.status === CodecStatus.Output);
        assert.ok(step.read || step.written);
      }
      assert.deepEqual(actual, expected);
    } finally {codec.close();}
  }
});

test("PDF byte codecs finalize empty output and retain exact error status", () => {
  for (const [format, input, status] of [
    [CodecFormat.Hex, ">", CodecStatus.End],
    [CodecFormat.Hex, "x", CodecStatus.InvalidHex],
    [CodecFormat.Ascii85, "!~", CodecStatus.SingleDigit],
    [CodecFormat.Ascii85, "!z", CodecStatus.MisplacedZero],
    [CodecFormat.Ascii85, "v", CodecStatus.InvalidAscii85],
  ] as const) {
    const codec = new RustByteDecoder(format);
    try {
      assert.equal(codec.push(new TextEncoder().encode(input), new Uint8Array(), true).status, status);
      assert.deepEqual(codec.push(Uint8Array.of(255), new Uint8Array(), true), {read: 0, written: 0, status});
    } finally {codec.close();}
  }
});
