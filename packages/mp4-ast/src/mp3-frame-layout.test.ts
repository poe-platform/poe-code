import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { mp3Ast } from "./index.js";

// Retained 0.12-second stereo tones at 48 kHz from the FFprobe audio corpus.
// FFmpeg n7.0.2 mpegaudiodec_template.c assigns mono/stereo to decoded frames.
for (const name of ["cbr", "vbr"]) {
  it(`preserves ${name.toUpperCase()} MP3 frame layouts, timing and trimming on every input path`, async () => {
    const bytes = readFileSync(new URL(`./fixtures/${name}.mp3`, import.meta.url));
    const plugin = mp3Ast(), options = { showFrames: true };
    for (const result of [
      plugin.probe(bytes, options),
      await plugin.probeMetadata!({ size: bytes.length, async read(offset, length) {
        return bytes.subarray(offset, offset + Math.min(length, 17));
      } }, options),
      await plugin.probeMetadataStream!({ async *[Symbol.asyncIterator]() {
        for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
      } }, options)
    ]) {
      const frames = Array.from(result.frames ?? []);
      assert.equal(frames.length, 6);
      assert.equal(result.streams[0]!.channels, 2);
      assert.equal(result.streams[0]!.channel_layout, "stereo");
      for (const frame of frames) {
        assert.equal(frame.channels, 2);
        assert.equal(frame.channel_layout, "stereo");
      }
      const samples = name === "vbr" ? [47, 1152, 1152, 1152, 1152, 1105] : [1152, 1152, 1152, 1152, 1152, 1152];
      assert.deepEqual(frames.map(frame => frame.nb_samples), samples);
      let pts = name === "vbr" ? 1105 * 294 : 0;
      for (const [index, frame] of frames.entries()) {
        assert.equal(frame.pts, pts);
        assert.equal(frame.duration, samples[index]! * 294);
        pts += samples[index]! * 294;
      }
    }
  });
}

it("uses each MP3 frame's channel count when its mode changes", () => {
  const bytes = new Uint8Array(384 * 2);
  bytes.set([255, 251, 148, 0]);
  bytes.set([255, 251, 148, 192], 384);
  const result = mp3Ast().probe(bytes, { showFrames: true });
  assert.deepEqual(result.frames!.map(frame => [frame.channels, frame.channel_layout]), [
    [2, "stereo"], [1, "mono"]
  ]);
});
