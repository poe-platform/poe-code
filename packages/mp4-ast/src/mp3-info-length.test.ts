import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { encodeId3 } from "@poe-code/audio-ast";
import { decodeMp3Track, mp3Ast } from "./index.js";
import { readMp3Frames, readMp3SourceFrames, readMp3StreamFrames } from "./containers/mp3-frames.js";

// Recorded FFmpeg 7.0.2 fixture: five 576-sample packets, 1105 start skip,
// 175 end padding. The Info frame declares 576 bytes, excluding leading ID3.
const baseline = readFileSync(new URL("./fixtures/mp3-rounding.mp3", import.meta.url));
const mpeg = baseline.subarray(44);
const plugin = mp3Ast();

for (const version of [3, 4] as const) for (const padding of [0, 17]) {
  for (const corrected of [false, true]) {
    it(`validates Info length with ID3v2.${version}, ${padding} padding bytes, corrected=${corrected}`, async () => {
      const id3 = encodeId3({ title: "Title", artist: "Artist", comment: "Comment" }, [], [], version);
      const header = Buffer.concat([id3, Buffer.alloc(padding)]);
      const tagSize = header.length - 10;
      header.set([tagSize >>> 21, tagSize >>> 14 & 127, tagSize >>> 7 & 127, tagSize & 127], 6);
      const trailer = Buffer.alloc(128);
      trailer.write("TAG");
      trailer.write("Title", 3);
      const bytes = Buffer.concat([header, mpeg, trailer]);
      if (corrected) bytes.writeUInt32BE(704, header.length + 25);
      const expectedSamples = corrected ? 1600 : 1775;
      for (const frames of [readMp3Frames(bytes), await readMp3SourceFrames({
        size: bytes.length,
        async read(offset, length) { return bytes.subarray(offset, offset + Math.min(length, 7)); }
      })]) {
        assert.equal(frames.reduce((sum, frame) => sum + frame.skipSamples, 0), 1105);
        assert.equal(frames.reduce((sum, frame) => sum + frame.discardPadding, 0), corrected ? 175 : 0);
        assert.equal(frames.reduce((sum, frame) => sum + frame.samples - frame.skipSamples - frame.discardPadding, 0), expectedSamples);
        const hash = createHash("sha256");
        for (const frame of frames) hash.update(bytes.subarray(frame.offset, frame.offset + frame.size));
        assert.equal(hash.digest("hex"), "8ace4c0752ec6a087a12e02a9a5f61bc79bb8b75817850fb714c9b7928db68c8");
      }
      const audio = decodeMp3Track(plugin.parse(bytes).tracks[0]!);
      assert.equal(audio.sampleRate, 8000);
      assert.equal(audio.channelData[0]!.length, expectedSamples);
      assert.deepEqual(audio.channelData[0]!.subarray(0, 1600), decodeMp3Track(plugin.parse(baseline).tracks[0]!).channelData[0]);
    });
  }
}

for (const [declaredSize, discarded] of [[538, 0], [539, 175], [576, 175], [1000, 175], [0, 175]] as const) {
  it(`uses the strict 1/16 excess-length threshold for Info size ${declaredSize}`, () => {
    const bytes = Buffer.from(baseline);
    bytes.writeUInt32BE(declaredSize, 44 + 25);
    // Physical bytes after the MPEG header: 572. 572-539 equals 539>>4;
    // 572-538 exceeds 538>>4. Oversized and zero declarations remain usable.
    assert.equal(readMp3Frames(bytes).reduce((sum, frame) => sum + frame.discardPadding, 0), discarded);
  });
}

it("retains gapless padding when the source length is unknown at the Info frame", async () => {
  const trailer = Buffer.alloc(128);
  trailer.write("TAG");
  const bytes = Buffer.concat([baseline, trailer]);
  const { frames } = await readMp3StreamFrames({ async *[Symbol.asyncIterator]() {
    for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
  } });
  assert.equal(frames.reduce((sum, frame) => sum + frame.skipSamples, 0), 1105);
  assert.equal(frames.reduce((sum, frame) => sum + frame.discardPadding, 0), 175);
});
