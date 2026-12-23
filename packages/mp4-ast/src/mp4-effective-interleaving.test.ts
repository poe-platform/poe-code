import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { parseMp4, serializeMp4 } from "./index.js";

// Recorded native FFmpeg/FFprobe 7.0.2 stream copies: delayed H.264,
// duplicate video, and AAC priming at two different sample rates.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/mp4-effective-interleaving.json.gz", import.meta.url))).toString()) as {
  name: string; inputHex: string; map: number[];
  packets: { stream_index: number; pts: number; dts: number; data_hash: string }[];
}[];

for (const fixture of fixtures) for (const faststart of [false, true])
  for (const origin of fixture.name === "video reverse" ? [0, 12000] : [0]) {
  it(`interleaves effective decode timestamps: ${fixture.name}, faststart=${faststart}, origin=${origin}`, () => {
    const input = new Uint8Array(Buffer.from(fixture.inputHex, "hex"));
    const original = input.slice();
    const doc = parseMp4(input);
    const tracks = fixture.map.map((index, i) => ({ ...doc.tracks[index]!, id: i + 1 }));
    const shifted = tracks.map(track => ({ ...track,
      samples: track.samples.map(sample => ({ ...sample, dts: sample.dts + origin, pts: sample.pts + origin })),
      editList: track.editList?.map(edit => ({ ...edit, mediaTime: edit.mediaTime < 0 ? -1 : edit.mediaTime + origin }))
    }));
    const bytes = serializeMp4({ ...doc, tracks: shifted }, { faststart, limits: {
      maxCpuMs: 1000, maxMemoryBytes: 1024 * 1024, maxOutputBytes: 32768
    } });
    const output = parseMp4(bytes);
    const packets = output.tracks.flatMap((track, stream_index) => {
      // Sample tables start at zero; elst maps them onto the movie timeline.
      const media = track.editList?.find(edit => edit.mediaTime >= 0);
      const delay = track.editList?.slice(0, track.editList.indexOf(media!))
        .reduce((sum, edit) => sum + edit.segmentDuration, 0) ?? 0;
      const shift = Math.round(delay * track.timescale / output.timescale) - (media?.mediaTime ?? 0);
      assert.deepEqual(track.samples.map(sample => sample.data), tracks[stream_index]!.samples.map(sample => sample.data));
      assert.deepEqual(track.editList, tracks[stream_index]!.editList);
      assert.equal(track.language, tracks[stream_index]!.language);
      assert.equal(track.handlerName, tracks[stream_index]!.handlerName);
      return track.samples.map(sample => {
        assert.deepEqual(bytes.subarray(sample.offset!, sample.offset! + sample.size), sample.data);
        return { offset: sample.offset!, stream_index, pts: sample.pts + shift, dts: sample.dts + shift,
          data_hash: `SHA256:${createHash("sha256").update(sample.data).digest("hex")}` };
      });
    }).sort((a, b) => a.offset - b.offset);
    assert.deepEqual(packets.map(({ offset: _offset, ...packet }) => packet), fixture.packets);
    assert.deepEqual(input, original);
  });
}
