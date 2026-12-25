import assert from "node:assert/strict";
import { it } from "node:test";
import {
  concatBytes, createSyntheticMp4, dashAst, hlsAst, MediaLimitExceededError,
  parseMp4, parseMp4Boxes, probeMp4, serializeMp4
} from "./index.js";

const source = parseMp4(createSyntheticMp4({ width: 16, height: 16, fps: 4, frameCount: 1, includeAudio: true, sampleRate: 8000 }));

for (const count of [1, 3]) for (const mixed of [false, true]) {
  const tracks = source.tracks.filter(track => mixed || track.type === "audio");
  const resources = new Map<string, Uint8Array>();
  const controls = tracks.map(track => {
    const audio = track.type === "audio";
    const timescale = audio ? 8000 : 16384;
    const duration = audio ? 1024 : 4096;
    const fragments = Array.from({ length: count }, (_, fragment) => {
      const bytes = serializeMp4({ ...source, timescale, tracks: [{
        ...track, timescale,
        samples: Array.from({ length: 3 }, (_, index) => ({
          ...track.samples[0]!, dts: (fragment * 3 + index) * duration,
          pts: (fragment * 3 + index) * duration, cts: 0, duration
        })),
        editList: [{ segmentDuration: 0, mediaTime: duration, mediaRateInteger: 1, mediaRateFraction: 0 }]
      }] }, { fragmented: true });
      const offset = parseMp4Boxes(bytes).find(box => box.type === "moof")!.offset;
      if (fragment === 0) resources.set(`${track.id}-init.mp4`, bytes.subarray(0, offset));
      const media = bytes.subarray(offset);
      resources.set(`${track.id}-${fragment}.m4s`, media);
      return media;
    });
    return concatBytes([resources.get(`${track.id}-init.mp4`)!, ...fragments]);
  });

  it(`retains direct MP4 priming with ${count} fragments, mixed=${mixed}`, () => {
    for (const [index, bytes] of controls.entries()) {
      const audio = tracks[index]!.type === "audio";
      const info = probeMp4(bytes, { showPackets: true });
      assert.deepEqual(info.packets!.map(packet => [packet.pts, packet.dts, packet.duration]),
        Array.from({ length: count * 3 }, (_, i) => {
          const pts = (i - 1) * (audio ? 1024 : 4096);
          return [pts, pts, audio ? (i === 0 ? undefined : 1024) : 4096];
        }));
    }
  });

  for (const format of mixed ? ["dash"] as const : ["hls", "dash"] as const) {
    it(`preserves ${format} edit timing with ${count} fragments, mixed=${mixed}`, () => {
      const encode = (text: string) => new TextEncoder().encode(text);
      const manifest = format === "hls" ? encode([
        "#EXTM3U", `#EXT-X-MAP:URI="${tracks[0]!.id}-init.mp4"`,
        ...Array.from({ length: count }, (_, i) => `#EXTINF:1,\n${tracks[0]!.id}-${i}.m4s`), "#EXT-X-ENDLIST"
      ].join("\n"))
        : encode(`<MPD mediaPresentationDuration="PT${count}S"><Period>${tracks.map(track =>
          `<AdaptationSet><Representation id="${track.id}"><SegmentList><Initialization sourceURL="${track.id}-init.mp4"/>${Array.from({ length: count }, (_, i) => `<SegmentURL media="${track.id}-${i}.m4s"/>`).join("")}</SegmentList></Representation></AdaptationSet>`
        ).join("")}</Period></MPD>`);
      const reads: string[] = [];
      const resolveResource = (uri: string) => { reads.push(uri); return resources.get(uri)!; };
      const ast = format === "hls" ? hlsAst() : dashAst();
      const info = ast.probe(manifest, { resolveResource, showPackets: true });
      assert.equal(info.format.format_name, format);
      assert.equal(info.format.duration, `${count}.000000`);
      for (const [index, bytes] of controls.entries()) {
        const control = probeMp4(bytes, { showPackets: true });
        const type = tracks[index]!.type;
        const stream = info.streams.find(stream => stream.codec_type === type)!;
        assert.equal(stream.codec_name, control.streams[0]!.codec_name);
        assert.equal(stream.time_base, control.streams[0]!.time_base);
        const timing = (packet: NonNullable<typeof info.packets>[number]) =>
          [packet.pts, packet.dts, packet.duration, packet.size, packet.flags, packet.side_data_list];
        assert.deepEqual(info.packets!.filter(packet => packet.codec_type === type).map(timing), control.packets!.map(timing));
        const positions = format === "dash"
          ? Array.from({ length: count }, (_, fragment) => probeMp4(concatBytes([
            resources.get(`${tracks[index]!.id}-init.mp4`)!,
            resources.get(`${tracks[index]!.id}-${fragment}.m4s`)!
          ]), { showPackets: true }).packets!.map(packet => packet.pos)).flat()
          : control.packets!.map(packet => packet.pos);
        assert.deepEqual(info.packets!.filter(packet => packet.codec_type === type).map(packet => packet.pos), positions);
      }
      assert.equal(reads.filter(uri => uri.endsWith("-init.mp4")).length, tracks.length);
      assert.equal(reads.filter(uri => uri.endsWith(".m4s")).length, tracks.length * count);
      assert.throws(() => ast.probe(manifest, { resolveResource, limits: { maxInputBytes: 1 } }), MediaLimitExceededError);
    });
  }
}
