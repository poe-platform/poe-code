import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { readStreamedJpegHeader } from "./streamed-jpeg-header.js";

it.each([1, 2, 3, 7, 4096])("reads long JPEG APP headers across %s-byte chunks without retaining the prefix", async chunkBytes => {
  const original = new Uint8Array(readFileSync(new URL("../fixtures/jpeg-RGB-0-0-17.jpg", import.meta.url)));
  const bytes = new Uint8Array(original.length + 65540);
  // Leading junk, fill marker and a maximum-length APP segment exercise overlaps/skips.
  bytes.set([0, 0, 255, 216, 255, 255, 225, 255, 255]);
  bytes.set(original.subarray(2), 65542);
  let consumed = 0;
  async function* input() {
    for (let at = 0; at < bytes.length; at += chunkBytes) {
      const chunk = bytes.subarray(at, at + chunkBytes); consumed += chunk.length; yield chunk;
    }
  }
  expect(await readStreamedJpegHeader(input(), bytes.length, Infinity)).toEqual({ size: bytes.length, header: { width: 17, height: 13, components: 3 } });
  expect(consumed).toBe(bytes.length);
});

it("requires the entire scan header and falls back for malformed headers", async () => {
  const bytes = new Uint8Array(readFileSync(new URL("../fixtures/jpeg-RGB-0-0-17.jpg", import.meta.url)));
  const scan = Buffer.from(bytes).indexOf(Uint8Array.of(255, 218));
  const scanEnd = scan + 2 + bytes[scan + 2]! * 256 + bytes[scan + 3]!;
  for (const input of [bytes.subarray(0, scanEnd - 1), Uint8Array.of(255, 216, 255, 224, 255, 255)]) {
    expect(await readStreamedJpegHeader((async function* () { yield input; })(), Infinity, Infinity)).toEqual({ size: input.length, header: undefined });
  }
});
