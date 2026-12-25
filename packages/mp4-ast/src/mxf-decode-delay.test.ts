import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { mxfAst } from "./containers/mxf.js";

for (const lowDelay of [false, true]) {
  it(`retains MXF MPEG-2 sequence decode delay across edit units (low_delay=${Number(lowDelay)})`, () => {
    // Only the first of three pictures has a sequence extension. Later
    // picture-coding extensions must not replace its low_delay setting.
    const input = readFileSync(new URL("./fixtures/probe-containers/mpeg.mxf", import.meta.url));
    input[7209] = lowDelay ? input[7209]! | 0x80 : input[7209]! & 0x7f;
    const document = mxfAst().parse(input);
    const video = document.tracks.find(track => track.type === "video")!;
    const audio = document.tracks.find(track => track.type === "audio")!;
    assert.equal(video.timescale, 25);
    assert.equal(video.duration, 3);
    assert.deepEqual(video.samples.map(({ pts, dts, cts, duration }) => [pts, dts, cts, duration]),
      [0, 1, 2].map(pts => [pts, pts - Number(!lowDelay), Number(!lowDelay), 1]));
    assert.ok(audio.samples.every(sample => sample.dts === sample.pts && sample.cts === 0));
    for (const sample of video.samples) {
      assert.equal(sample.data.buffer, input.buffer);
      assert.deepEqual(sample.data, input.subarray(sample.offset! + 20, sample.offset! + 20 + sample.size));
    }
  });
}
