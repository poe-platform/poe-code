import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseAvi, probeAvi } from "./containers/avi.js";
import { probeMp4 } from "./mp4.js";

// Recorded AVI strh scale/rate/length; FFmpeg n7.0.2 avidec.c uses scale/rate
// for the stream clock, including empty video chunks (72 ticks, 36 VP9 pictures).
for (const [filename, rate, length, codec, width, height] of [
  ["vp9.avi", 24, 72, "vp9", 96, 64],
  ["bgr24.avi", 5, 4, "rawvideo", 3, 2],
  ["vprp-wide.avi", 600, 600, "h264", 64, 48]
] as const) {
  it(`reports encoded stream ticks for ${filename}`, () => {
    const bytes = readFileSync(new URL(`./fixtures/${filename}`, import.meta.url));
    const header = bytes.indexOf("strh") + 8;
    assert.deepEqual([20, 24, 32].map(offset => bytes.readUInt32LE(header + offset)), [1, rate, length]);
    const { streams: [stream], format } = probeAvi(bytes);
    assert.equal(stream!.time_base, `1/${rate}`);
    assert.equal(stream!.duration_ts, length);
    assert.equal(stream!.duration, (length / rate).toFixed(6));
    assert.equal(stream!.start_pts, 0);
    assert.equal(stream!.codec_name, codec);
    assert.equal(stream!.width, width);
    assert.equal(stream!.height, height);
    assert.equal(format.format_name, "avi");
    assert.equal(format.duration, (length / rate).toFixed(6));
    assert.equal(format.size, String(bytes.length));
    assert.equal(parseAvi(bytes).tracks[0]!.timescale, 90000);
  });
}

it("retains a non-unit AVI scale and the declared length independently of picture count", () => {
  const bytes = Buffer.from(readFileSync(new URL("./fixtures/bgr24.avi", import.meta.url)));
  const header = bytes.indexOf("strh") + 8;
  bytes.writeUInt32LE(1001, header + 20);
  bytes.writeUInt32LE(30000, header + 24);
  bytes.writeUInt32LE(7, header + 32);
  const stream = probeAvi(bytes).streams[0]!;
  assert.equal(stream.time_base, "1001/30000");
  assert.equal(stream.duration_ts, 7);
  assert.equal(stream.duration, "0.233567");
});

it("preserves the neighboring MP4 stream clock", () => {
  const bytes = readFileSync(new URL("./fixtures/packet-positions-faststart.mp4", import.meta.url));
  const stream = probeMp4(bytes).streams[0]!;
  assert.equal(stream.time_base, "1/10240");
  assert.equal(stream.duration_ts, 10240);
  assert.equal(stream.duration, "1.000000");
});
