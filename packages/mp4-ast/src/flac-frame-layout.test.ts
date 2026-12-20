import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { writeAudioMetadata } from "@poe-code/audio-ast";
import { flacAst } from "./index.js";

// One 37-sample verbatim frame, 8000 Hz, no metadata tags. Expected layouts:
// FFmpeg n7.0.2 libavcodec/flac.c and libavutil/channel_layout.c.
const fixtures: { channels: number; bits: number; hex: string }[] = JSON.parse(
  readFileSync(new URL("./fixtures/flac-channel-layouts.json", import.meta.url), "utf8")
);
const layouts = ["mono", "stereo", "3.0", "quad", "5.0(side)", "5.1(side)", "6.1", "7.1"];
for (const { channels, bits, hex } of fixtures) {
  it(`carries the ${channels}-channel FLAC layout to ${bits}-bit audio frames`, async () => {
    const bytes = Buffer.from(hex, "hex"), plugin = flacAst();
    const options = { showFrames: true };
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
      assert.equal(frames.length, 1);
      assert.equal(frames[0]!.channels, channels);
      assert.equal(frames[0]!.nb_samples, 37);
      assert.equal(frames[0]!.sample_fmt, bits > 16 ? "s32" : "s16");
      assert.equal(frames[0]!.channel_layout, layouts[channels - 1]);
      assert.equal(result.streams[0]!.channel_layout, layouts[channels - 1]);
      assert.equal(result.streams[0]!.duration_ts, 37);
    }
  });
}

it("keeps attached FLAC pictures free of audio frame fields", () => {
  const picture = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAACXBIWXMAAAABAAAAAQBPJcTWAAAAEklEQVR4nGP8w4AdsOAQH6QSANBkARqrv8JBAAAAAElFTkSuQmCC", "base64"));
  const bytes = writeAudioMetadata(Buffer.from(fixtures[1]!.hex, "hex"), {}, {
    pictures: [{ type: 3, mime: "image/png", description: "Cover", data: picture }]
  });
  const result = flacAst().probe(bytes, { showFrames: true });
  const frames = Array.from(result.frames ?? []);
  assert.equal(frames.length, 2);
  assert.equal(frames[0]!.channel_layout, "stereo");
  assert.equal(frames[0]!.nb_samples, 37);
  assert.equal(frames[0]!.sample_fmt, "s16");
  assert.equal(frames[1]!.media_type, "video");
  for (const key of ["channel_layout", "channels", "nb_samples", "sample_fmt"] as const) assert.equal(frames[1]![key], undefined);
});
