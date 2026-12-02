import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { readJpxHeader } from "./jpx-header.js";
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../fixtures/${name}`, import.meta.url)));
function header(bytes: Uint8Array, limit = Infinity) {
  const parser = readJpxHeader(bytes.length, limit); let step = parser.next();
  while (!step.done) {
    const {offset, length} = step.value;
    expect(length).toBeLessThanOrEqual(42);
    step = parser.next(bytes.subarray(offset, offset + length));
  }
  return step.value;
}
it.each(["rgb-lossless.jp2", "rgb-lossless.j2k", "rgb-tiled.jp2", "gray-lossless.jp2"])("reads boxed and bare headers: %s", name => {
  expect(header(fixture(name))).toEqual({width: 8, height: 6, components: name.startsWith("gray") ? 1 : 3, bitsPerComponent: 8});
});
it("reads component precision and rejects inconsistent or invalid component metadata", () => {
  const bytes = fixture("rgb-lossless.j2k");
  for (const at of [42, 45, 48]) bytes[at] = 11;
  expect(header(bytes).bitsPerComponent).toBe(12);
  bytes[45] = 7; expect(() => header(bytes)).toThrow("Mixed");
  bytes[45] = 11; bytes[43] = 0; expect(() => header(bytes)).toThrow("component header");
});
it("rejects truncated, missing, and invalid SIZ headers and oversized output", () => {
  const bytes = fixture("rgb-lossless.j2k");
  for (const end of [0, 1, 10, 41, 50]) expect(() => header(bytes.subarray(0, end))).toThrow("JPEG 2000");
  expect(() => header(bytes, 191)).toThrow("output byte limit");
  const invalid = bytes.slice(); invalid[3] = 0; expect(() => header(invalid)).toThrow("SIZ");
  new DataView(invalid.buffer).setUint32(24, 0); expect(() => header(invalid)).toThrow("SIZ");
});
it("validates JP2 box boundaries including extended and remaining lengths", () => {
  const bare = fixture("rgb-lossless.j2k");
  const bytes = new Uint8Array(16 + bare.length), view = new DataView(bytes.buffer);
  view.setUint32(0, 1); view.setUint32(4, 0x6a703263); view.setUint32(12, bytes.length); bytes.set(bare, 16);
  expect(header(bytes).components).toBe(3);
  view.setUint32(12, bytes.length + 1); expect(() => header(bytes)).toThrow("box length");
  view.setUint32(8, 0xffffffff); expect(() => header(bytes)).toThrow("box length");
  const remainder = new Uint8Array(8 + bare.length); new DataView(remainder.buffer).setUint32(4, 0x6a703263); remainder.set(bare, 8);
  expect(header(remainder).components).toBe(3);
  new DataView(remainder.buffer).setUint32(4, 0); expect(() => header(remainder)).toThrow("codestream missing");
});
