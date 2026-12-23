import assert from "node:assert/strict";
import { it } from "node:test";
import { parseY4m, serializeY4m } from "./containers/adapters.js";
import { encodeH264PresetTrack } from "./h264-preset.js";
import { parseMp4, probeMp4, serializeMp4 } from "./mp4.js";
import { MediaBudgetTracker } from "./types.js";

// FFmpeg 7.0.2: 10x8 YUV444 at 4 fps, libx264 -qp 0 -bf 0.
for (const [sar, dar] of [["3:2", "15:8"], ["2:3", "5:6"], ["1:1", "5:4"], ["0:0", undefined]] as const) {
  it(`retains ${sar} sample aspect through H.264 MP4 encoding and decoding`, () => {
    const pixels = Buffer.from(Array.from({ length: 240 }, (_, i) => 16 + i % 220));
    const input = Buffer.concat([Buffer.from(`YUV4MPEG2 W10 H8 F4:1 Ip A${sar} C444 XYSCSS=444\nFRAME\n`),
      pixels, Buffer.from("FRAME\n"), pixels]);
    const budget = new MediaBudgetTracker({ maxInputBytes: 4096, maxOutputBytes: 8192, maxMemoryBytes: 1048576, maxCpuMs: 1000 });
    const doc = parseY4m(input, { budget });
    const track = encodeH264PresetTrack(doc.tracks[0]!, "medium", budget, undefined, 0, 0);
    const encoded = serializeMp4({ ...doc, tracks: [track] }, { budget });
    const probe = probeMp4(encoded, { showFrames: true });
    const { width, height, pix_fmt, sample_aspect_ratio, display_aspect_ratio } = probe.streams[0]!;
    assert.deepEqual({ width, height, pix_fmt, sample_aspect_ratio, display_aspect_ratio }, {
      width: 10, height: 8, pix_fmt: "yuv444p", sample_aspect_ratio: dar ? sar : undefined, display_aspect_ratio: dar
    });
    assert.deepEqual(probe.frames!.map(frame => frame.sample_aspect_ratio), [dar ? sar : undefined, dar ? sar : undefined]);
    const decoded = parseMp4(encoded, { decodeFrames: true });
    const y4m = Buffer.from(serializeY4m(decoded));
    assert.deepEqual(y4m.subarray(y4m.indexOf(10) + 1), input.subarray(input.indexOf(10) + 1));
    if (dar) assert.deepEqual(y4m, input);
    // Remuxing must retain both the ratio and the encoded samples.
    const copied = parseMp4(serializeMp4(parseMp4(encoded)));
    assert.deepEqual(copied.tracks[0]!.samples.map(sample => sample.data), track.samples.map(sample => sample.data));
    assert.equal(copied.tracks[0]!.codecDescriptions[0]!.sarWidth, dar ? Number(sar.split(":")[0]) : undefined);
  });
}
