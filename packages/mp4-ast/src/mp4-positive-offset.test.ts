import assert from "node:assert/strict";
import { it } from "node:test";
import { createSyntheticMp4, parseMp4, serializeMp4 } from "./index.js";

for (const offset of [0, .25, .5, 1, 2]) {
  it(`keeps two seconds of video after a ${offset}-second timestamp offset`, () => {
    const source = parseMp4(createSyntheticMp4({ width: 16, height: 16, fps: 4, frameCount: 8, includeAudio: false }));
    const original = source.tracks[0]!;
    const shift = offset * original.timescale;
    const { editList: ignoredEdits, ...track } = original;
    const output = parseMp4(serializeMp4({ ...source, tracks: [{ ...track,
      samples: track.samples.map(sample => ({ ...sample, dts: sample.dts + shift, pts: sample.pts + shift }))
    }] }));
    const video = output.tracks[0]!;
    assert.equal(video.samples.length, 8);
    const visible = video.editList?.filter(edit => edit.mediaTime >= 0);
    assert.equal(visible?.reduce((sum, edit) => sum + edit.segmentDuration, 0) ?? output.duration, 2000);
    assert.equal(output.durationSeconds, offset + 2);
  });
}
