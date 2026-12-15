import { deflateSync } from "node:zlib";
import { expect, it } from "vitest";
import { apngSteps, type ApngFrame } from "./codecs/apng-input.js";
import { makeChunk, PNG_SIGNATURE } from "./codecs/png-chunks.js";
import { decodeImage } from "./index.js";

function animation() {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(128); header.writeUInt32BE(128, 4); header[8] = 8; header[9] = 6;
  const control = Buffer.alloc(8); control.writeUInt32BE(2);
  const chunks: Uint8Array[] = [PNG_SIGNATURE, makeChunk("IHDR", header), makeChunk("acTL", control)];
  const ranges: { start: number; end: number }[] = [];
  for (let index = 0; index < 2; index++) {
    const frame = Buffer.alloc(26);
    frame.writeUInt32BE(index); frame.writeUInt32BE(128, 4); frame.writeUInt32BE(128, 8);
    chunks.push(makeChunk("fcTL", frame));
    const raw = Buffer.alloc(128 * (128 * 4 + 1));
    for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) {
      const offset = y * (128 * 4 + 1) + 1 + x * 4;
      raw[offset + index * 2] = 255; raw[offset + 3] = 255;
    }
    const pixels = deflateSync(raw, { level: 0 });
    const start = chunks.reduce((size, chunk) => size + chunk.length, 0) + 8 + index * 4;
    ranges.push({ start, end: start + pixels.length });
    chunks.push(makeChunk(index ? "fdAT" : "IDAT", index ? Buffer.concat([Buffer.from([0, 0, 0, 2]), pixels]) : pixels));
  }
  chunks.push(makeChunk("IEND", new Uint8Array()));
  return { bytes: Buffer.concat(chunks), ranges };
}

it.each([false, true])("preserves APNG frames while skipping encoded reads only in metadata mode (%s)", metadataOnly => {
  const { bytes, ranges } = animation(), steps = apngSteps(bytes.length, metadataOnly);
  const frames: ApngFrame[] = [], payloadReads: number[] = [];
  let next = steps.next(), chunks: Uint8Array[] = [];
  while (!next.done) {
    const step = next.value;
    if (step.kind === "read") {
      if (ranges.some(range => step.position < range.end && step.position + step.length > range.start)) payloadReads.push(step.length);
      next = steps.next(bytes.subarray(step.position, step.position + step.length));
      continue;
    }
    if (step.kind === "chunk") chunks.push(step.bytes);
    else {
      if (!metadataOnly) {
        const decoded = decodeImage(Buffer.concat(chunks));
        const expected = Buffer.alloc(128 * 128 * 4);
        for (let offset = 0; offset < expected.length; offset += 4) {
          expected[offset + step.frame.index * 2] = 255; expected[offset + 3] = 255;
        }
        expect(decoded.data).toEqual(new Uint8Array(expected));
      }
      frames.push(step.frame); chunks = [];
    }
    next = steps.next(new Uint8Array());
  }
  expect(frames).toMatchObject([{ index: 0, width: 128, height: 128, pages: 2 }, { index: 1, width: 128, height: 128, pages: 2 }]);
  expect(payloadReads.reduce((sum, length) => sum + length, 0)).toBe(metadataOnly ? 0 : ranges.reduce((sum, range) => sum + range.end - range.start, 0));
});
