import {expect, it} from "vitest";
import {decodeLzw, decodePdfFilter, decodePdfFilterPipeline, encodeLzw} from "./filters.js";

it.each(["LZWDecode", "LZW"])("bounds %s expansion before retaining decoded output", name => {
  const input = new Uint8Array(65536).fill(65), packed = encodeLzw(input);
  expect(packed.length).toBeLessThan(500);
  for (const limit of [0, 10, input.length - 1]) {
    expect(() => decodePdfFilter(name, packed, undefined, limit)).toThrow(expect.objectContaining({code: "E_LIMIT"}));
  }
  expect(decodePdfFilter(name, packed, undefined, input.length)).toEqual(input);
  expect(decodePdfFilterPipeline([name, name], encodeLzw(packed), undefined, input.length)).toEqual(input);
  expect(() => decodePdfFilterPipeline([name, name], encodeLzw(packed), undefined, 500))
    .toThrow(expect.objectContaining({code: "E_LIMIT"}));
});

it("retains empty, truncated-prefix and predictor recovery for LZW", () => {
  expect(decodePdfFilter("LZW", encodeLzw(new Uint8Array()), undefined, 0)).toEqual(new Uint8Array());
  expect(decodeLzw(new Uint8Array([32, 128]))).toEqual(new Uint8Array([65]));
  expect(() => decodeLzw(new Uint8Array([32, 255, 192]))).toThrow(expect.objectContaining({code: "E_CAPABILITY"}));
  const input = new Uint8Array([1, 17, 6, 1, 5, 2]);
  expect(decodePdfFilter("LZW", encodeLzw(input), {Predictor: 15, Columns: 2}, input.length))
    .toEqual(new Uint8Array([17, 23, 5, 7]));
});
