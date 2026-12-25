import assert from "node:assert/strict";
import { it } from "node:test";
import { createSyntheticMp4, hlsAst, parseMp4, probeMpegTs, serializeMpegTs } from "./index.js";

const source = parseMp4(createSyntheticMp4({ width: 16, height: 16, fps: 10, frameCount: 2, includeAudio: false }));
const video = source.tracks[0]!;

for (const origin of [126000, 0]) {
  const segments = [0, 1].map(segment => serializeMpegTs({ ...source, tracks: [{
    ...video, timescale: 90000, duration: 18000,
    samples: video.samples.map((sample, index) => ({
      ...sample, dts: origin + segment * 18000 + index * 9000,
      pts: origin + segment * 18000 + (index + 1) * 9000, cts: 9000, duration: 9000
    }))
  }] }, { mpegtsCopyTs: true }));

  for (const count of [0, 1, 2]) {
    it(`preserves H.264 PES timestamps from origin ${origin} through ${count ? `${count}-segment HLS` : "MPEG-TS"}`, () => {
      const probe = count === 0 ? probeMpegTs(segments[0]!, { showPackets: true })
        : hlsAst().probe(new TextEncoder().encode([
          "#EXTM3U", "#EXT-X-TARGETDURATION:1",
          ...segments.slice(0, count).flatMap((_, index) => ["#EXTINF:0.2,", `${index}.ts`]),
          "#EXT-X-ENDLIST", ""
        ].join("\n")), { showPackets: true, resolveResource: uri => segments[Number(uri.split(".")[0])]! });

      assert.equal(probe.streams[0]!.time_base, "1/90000");
      assert.equal(probe.streams[0]!.start_pts, origin + 9000);
      assert.deepEqual(probe.packets?.map(({ pts, dts, pts_time, dts_time, duration }) =>
        ({ pts, dts, pts_time, dts_time, duration })),
      Array.from({ length: Math.max(1, count) * 2 }, (_, index) => ({
        pts: origin + (index + 1) * 9000, dts: origin + index * 9000,
        pts_time: ((origin + (index + 1) * 9000) / 90000).toFixed(6),
        dts_time: ((origin + index * 9000) / 90000).toFixed(6), duration: 9000
      })));
    });
  }
}
