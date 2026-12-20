import assert from "node:assert/strict";
import { it } from "node:test";
import { crc32 } from "node:zlib";
import { image2Ast } from "./containers/adapters.js";
import { MediaBudgetTracker } from "./types.js";
import cases from "./fixtures/png-significant-bits.json" with { type: "json" };

// Recorded PNG inputs; expectations follow FFmpeg n7.0.2 pngdec.c's sBIT handling.
for (const { name, inputHex, precision } of cases) {
  it(`reports PNG ${name} significant bits with and without frame metadata`, () => {
    for (const showFrames of [false, true]) {
      const result = image2Ast().probe(Buffer.from(inputHex, "hex"), { showFrames });
      assert.equal(result.streams[0]!.width, 2);
      assert.equal(result.streams[0]!.bits_per_raw_sample, precision);
    }
  });
}

function chunk(type: string, data: Uint8Array): Buffer {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length);
  bytes.write(type, 4);
  bytes.set(data, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

for (const color of [0, 2, 3, 4, 6]) {
  const base = Buffer.from(cases.find(entry => entry.name === `${color}/8/mixed`)!.inputHex, "hex");
  const end = 45 + base.readUInt32BE(33);
  it(`preserves PNG color type ${color} without sBIT`, () => {
    const bytes = Buffer.concat([base.subarray(0, 33), base.subarray(end)]);
    assert.equal(image2Ast().probe(bytes).streams[0]!.bits_per_raw_sample, undefined);
  });
  if (color === 0 || color === 2 || color === 3) {
    for (const before of [true, false]) {
      it(`suppresses sBIT for PNG color type ${color} with tRNS ${before ? "before" : "after"} sBIT`, () => {
        const at = before ? 33 : color === 3 ? end + 18 : end;
        const bytes = Buffer.concat([base.subarray(0, at), chunk("tRNS", Buffer.alloc(color === 0 ? 2 : color === 2 ? 6 : 1)), base.subarray(at)]);
        for (const showFrames of [false, true]) {
          assert.equal(image2Ast().probe(bytes, { showFrames }).streams[0]!.bits_per_raw_sample, undefined);
        }
      });
    }
  }
}

const base = Buffer.from(cases.find(entry => entry.name === "2/8/mixed")!.inputHex, "hex");
for (const bits of [[], [5], [5, 5], [5, 5, 7, 7], [0, 0, 0], [5, 5, 9]]) {
  it(`ignores invalid PNG sBIT ${JSON.stringify(bits)}`, () => {
    const bytes = Buffer.concat([base.subarray(0, 33), chunk("sBIT", Uint8Array.from(bits)), base.subarray(48)]);
    assert.equal(image2Ast().probe(bytes).streams[0]!.bits_per_raw_sample, undefined);
  });
}

it("bounds truncated PNG sBIT and ignores chunks after IDAT", () => {
  assert.equal(image2Ast().probe(base.subarray(0, 47)).streams[0]!.bits_per_raw_sample, undefined);
  const bytes = Buffer.concat([base.subarray(0, 33), base.subarray(48, -12), base.subarray(33, 48), base.subarray(-12)]);
  assert.equal(image2Ast().probe(bytes).streams[0]!.bits_per_raw_sample, undefined);
});

it("reads PNG precision without pixel decoding and honors the CPU budget", () => {
  const doc = image2Ast().parse(base, { decodeFrames: false, limits: { maxMemoryBytes: 1024 } });
  assert.equal(doc.tracks[0]!.decodedVideoFrames, undefined);
  assert.equal(doc.tracks[0]!.codecDescriptions[0]!.bitsPerSample, 7);
  const budget = new MediaBudgetTracker();
  budget.checkCpu = () => { throw new Error("PNG CPU budget"); };
  assert.throws(() => image2Ast().parse(base, { decodeFrames: false, budget }), /PNG CPU budget/);
});
