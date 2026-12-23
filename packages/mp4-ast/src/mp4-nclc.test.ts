import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, parseMp4Boxes, probeMp4, probeMp4Source } from "./index.js";
import { applyCodecMetadata, finishCodecMetadata, sampleEntryHeader } from "./mp4-codec-metadata.js";
import fixture from "./fixtures/mp4-nclc.json" with { type: "json" };
import fullRange from "./fixtures/h264-full-range.json" with { type: "json" };

// Recorded FFprobe color fields for one H.264 movie with different QuickTime colr values.
for (const reader of ["resident", "source"]) {
  for (const { name, color, expected } of fixture.cases) {
    it(`reads QuickTime ${name} color through the ${reader} reader`, async () => {
      const bytes = Buffer.from(fixture.inputBase64, "base64");
      const offset = bytes.indexOf("nclc");
      color.forEach((value, index) => bytes.writeUInt16BE(value, offset + 4 + index * 2));
      const sync = new Set<number>();
      const budget = new MediaBudgetTracker({ maxMemoryBytes: 16384 });
      const mdat = parseMp4Boxes(bytes).find(box => box.type === 'mdat')!;
      const probe = reader === "resident" ? probeMp4(bytes) : await probeMp4Source({
        size: bytes.length,
        async read(offset, length) {
          assert.ok(length <= 16384);
          assert.ok(offset + length <= mdat.offset + mdat.headerSize || offset >= mdat.offset + mdat.size);
          return bytes.subarray(offset, offset + Math.min(length, 7));
        }
      }, { budget, syncSamples: () => ({ add: n => { sync.add(n); }, has: n => sync.has(n) }) });
      const streams = [];
      for await (const stream of probe.streams) {
        streams.push(Object.fromEntries(Object.entries(stream).filter(([key, value]) =>
          ["pix_fmt", "color_range", "color_space", "color_transfer", "color_primaries"].includes(key) && value !== undefined)));
      }
      assert.deepEqual(streams, [expected]);
      assert.equal(budget.getStats().currentMemoryBytes, 0);
    });
  }
  it(`preserves full codec range for nclc with trailing bytes through the ${reader} reader`, async () => {
    const bytes = Buffer.from(fullRange.nclx, "hex");
    const offset = bytes.indexOf("nclx");
    bytes.write("nclc", offset);
    bytes.writeUInt16BE(1, offset + 4);
    bytes[offset + 10] = 0; // Padding is not an nclx limited-range flag.
    const probe = reader === "resident" ? probeMp4(bytes) : await probeMp4Source({
      size: bytes.length,
      async read(offset, length) { return bytes.subarray(offset, offset + length); }
    });
    for await (const stream of probe.streams) {
      assert.equal(stream.color_primaries, "bt709");
      assert.equal(stream.color_range, "pc");
      assert.equal(stream.pix_fmt, "yuvj444p");
    }
  });
}

for (const payload of ["", "6e636c", "6e636c630001000100", "6e636c78000100010001", "70726f6600010001000100"]) {
  it(`ignores incomplete or unsupported colr payload ${payload}`, () => {
    const state = sampleEntryHeader("avc1", new Uint8Array(78));
    state.metadata.colorRange = "pc";
    applyCodecMetadata(state, { type: "colr", payload: Buffer.from(payload, "hex") });
    const metadata = finishCodecMetadata(state);
    assert.equal(metadata.colorRange, "pc");
    assert.equal(metadata.colorPrimaries, undefined);
  });
}

for (const colorRange of ["tv", "pc"] as const) {
  it(`keeps ${colorRange} codec range when nclc precedes the codec metadata`, () => {
    const state = sampleEntryHeader("avc1", new Uint8Array(78));
    applyCodecMetadata(state, { type: "colr", payload: Buffer.from("6e636c63000100010001", "hex") });
    state.metadata.colorRange = colorRange;
    state.metadata.colorSpace = "bt2020nc";
    const metadata = finishCodecMetadata(state);
    assert.equal(metadata.colorRange, colorRange);
    assert.equal(metadata.colorSpace, "bt2020nc");
  });
}
