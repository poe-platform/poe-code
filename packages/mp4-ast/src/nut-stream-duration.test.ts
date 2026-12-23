import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { nutAst } from "./containers/nut.js";
import type { MediaProbeStream } from "./types.js";

// FFmpeg 7.0.2: two 3x2 RGB24/BGR24 frames at 4 fps plus 6000 mono PCM16
// samples at 8 kHz, muxed with -c:v rawvideo -c:a pcm_s16le -f nut.
// FFprobe -show_entries stream=index,codec_type,time_base,duration_ts,duration
// -of json omits both duration fields, including for the audio-only control.
const fixtures = JSON.parse(gunzipSync(readFileSync(
  new URL("./fixtures/nut-stream-duration.json.gz", import.meta.url)
)).toString()) as Record<"rgb" | "bgr", string>;
const ast = nutAst();

for (const name of ["rgb", "bgr", "tone"] as const) {
  const bytes = name === "tone"
    ? readFileSync(new URL("./fixtures/tone.nut", import.meta.url))
    : Buffer.from(fixtures[name], "base64");

  it(`omits unavailable ${name} NUT stream duration keys from probe JSON`, () => {
    const streams = JSON.parse(JSON.stringify(ast.probe(bytes).streams)) as MediaProbeStream[];
    assert.deepEqual(streams.map(({ index, codec_type, time_base }) => ({ index, codec_type, time_base })),
      name === "tone" ? [{ index: 0, codec_type: "audio", time_base: "1/8000" }] : [
        { index: 0, codec_type: "video", time_base: "1/65536" },
        { index: 1, codec_type: "audio", time_base: "1/8000" }
      ]);
    for (const stream of streams) {
      assert.equal(Object.hasOwn(stream, "duration_ts"), false);
      assert.equal(Object.hasOwn(stream, "duration"), false);
    }
  });

  it(`retains ${name} NUT sample timing for decoding and audio copy`, () => {
    const doc = ast.parse(bytes);
    const audio = doc.tracks.find(track => track.type === "audio")!;
    const samples = name === "tone" ? 2000 : 6000;
    assert.equal(audio.duration, samples);
    assert.equal(audio.decodedAudio!.channelData[0]!.length, samples);
    assert.equal(doc.durationSeconds, samples / 8000);
    if (name !== "tone") {
      const video = doc.tracks[0]!;
      assert.equal(video.duration, 32768);
      assert.deepEqual(video.samples.map(({ pts, duration }) => [pts, duration]), [[0, 16384], [16384, 16384]]);
      assert.deepEqual(video.decodedVideoFrames!.map(({ ptsSeconds, durationSeconds }) =>
        [ptsSeconds, durationSeconds]), [[0, 0.25], [0.25, 0.25]]);
    }
    const copied = ast.parse(ast.serialize({ ...doc, tracks: [audio] }, { audioCodec: "copy" }), { decodeAudio: false }).tracks[0]!;
    assert.equal(copied.duration, samples);
    assert.deepEqual(Buffer.concat(copied.samples.map(sample => sample.data)), Buffer.concat(audio.samples.map(sample => sample.data)));
  });
}
