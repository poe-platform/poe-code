import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { readJpegHeader } from "./jpeg-header.js";

const jpeg = new Uint8Array(readFileSync(new URL("../fixtures/jpeg-RGB-0-0-17.jpg", import.meta.url)));
function header(bytes: Uint8Array, maximum = Infinity) {
  const program = readJpegHeader(bytes.length, maximum);
  let step = program.next();
  while (!step.done) {
    expect(step.value.length).toBeLessThanOrEqual(6);
    step = program.next(bytes.slice(step.value.offset, step.value.offset + step.value.length));
  }
  return step.value;
}

it("skips large APP segments without retaining their contents or reading entropy", () => {
  const scan = Buffer.from(jpeg).indexOf(Uint8Array.of(0xff, 0xda));
  const end = scan + 2 + jpeg[scan + 2]! * 256 + jpeg[scan + 3]!;
  const bytes = new Uint8Array(65537 + end);
  bytes.set([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff]); bytes.set(jpeg.subarray(2, end), 65539);
  expect(header(bytes)).toEqual({ width: 17, height: 13, components: 3 });
  expect(() => header(bytes, 17 * 13 * 4 - 1)).toThrow("output byte limit");
});

it("leaves truncated headers and legacy marker recovery to the pixel decoder", () => {
  const scan = Buffer.from(jpeg).indexOf(Uint8Array.of(0xff, 0xda));
  for (const end of [0, 1, 2, 3, scan, scan + 5]) expect(header(jpeg.subarray(0, end))).toBeUndefined();
  const padded = new Uint8Array(jpeg.length + 100);
  padded.set([255, 216, 255, 254, 0, 4]); padded.set(jpeg.subarray(2), 102);
  expect(header(padded)).toBeUndefined();
});
