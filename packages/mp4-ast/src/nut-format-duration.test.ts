import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { crc32Be } from "safe-bash-checksum-engine/crc32-be";
import { nutAst } from "./containers/nut.js";
import { buildProbeResultFromDoc, concatMp4, sliceMp4 } from "./mp4.js";

// FFmpeg/FFprobe 7.0.2: two 3x2 RGB24/BGR24 frames at 4 fps, plus 6000
// mono PCM16 samples at 8 kHz. The indexed duration is 0.704000, although
// the final audio packet contains 368 samples and ends at 0.750000.
const fixtures = JSON.parse(gunzipSync(readFileSync(
  new URL("./fixtures/nut-stream-duration.json.gz", import.meta.url)
)).toString()) as Record<"rgb" | "bgr", string>;
const ast = nutAst();

for (const name of ["rgb", "bgr"] as const) {
  const bytes = Buffer.from(fixtures[name], "base64");

  it(`reports the indexed ${name} NUT duration without shortening decoded media`, () => {
    const doc = ast.parse(bytes);
    const audio = doc.tracks[1]!;
    assert.equal(doc.durationSeconds, 0.75);
    assert.equal(audio.duration, 6000);
    assert.equal(audio.samples.at(-1)!.data.length, 736);
    assert.equal(audio.samples.at(-1)!.pts, 5632);
    assert.equal(audio.samples.at(-1)!.duration, 368);
    assert.deepEqual([...audio.decodedAudio!.channelData[0]!],
      Array.from({ length: 6000 }, (_, i) => (i % 101 - 50) * 127 / 32768));
    assert.deepEqual(doc.tracks[0]!.decodedVideoFrames!.flatMap(frame => [...frame.data]),
      Array.from({ length: 48 }, (_, i) => i % 4 === 3 ? 255 : ((Math.floor(i / 4) * 3 + i % 4) * 19 + 7) % 256));

    const probe = ast.probe(bytes, { showPackets: true });
    assert.equal(probe.format.duration, "0.704000");
    assert.equal(probe.format.bit_rate, String(Math.round(bytes.length * 8 / 0.704)));
    assert.equal(buildProbeResultFromDoc(doc, bytes.length).format.duration, "0.704000");
    assert.equal(probe.packets!.at(-1)!.duration, 368);

    const copy = ast.serialize({ ...doc, tracks: [audio] }, { audioCodec: "copy" });
    assert.equal(ast.probe(copy).format.duration, "0.704000");
    const copied = ast.parse(copy).tracks[0]!;
    assert.deepEqual(copied.decodedAudio, audio.decodedAudio);
    assert.deepEqual(Buffer.concat(copied.samples.map(sample => sample.data)),
      Buffer.concat(audio.samples.map(sample => sample.data)));
  });
}

it("uses the video index timestamp rather than the inferred final frame end", () => {
  const bytes = readFileSync(new URL("./fixtures/rgb.nut", import.meta.url));
  assert.equal(ast.parse(bytes).durationSeconds, 0.8);
  assert.equal(ast.probe(bytes).format.duration, "0.600000");
});

it("keeps decoded duration limits independent of the shorter indexed extent", () => {
  const bytes = Buffer.from(fixtures.rgb, "base64");
  assert.throws(() => ast.probe(bytes, { limits: { maxDurationSeconds: 0.72 } }), /limit/i);
  assert.equal(ast.probe(bytes, { limits: { maxMemoryBytes: 1 } }).format.duration, "0.704000");
});

it("honors the index clock and zero extent independently of packet timestamps", () => {
  for (const [timestamp, duration] of [[256, "0.001953"], [0, "0.000000"]] as const) {
    const bytes = Buffer.from(fixtures.rgb, "base64");
    const start = bytes.length - Number(bytes.readBigUInt64BE(bytes.length - 12));
    // The compact index has a one-byte payload length and two-byte max_pts.
    bytes[start + 9] = 128 | timestamp >>> 7;
    bytes[start + 10] = timestamp & 127;
    bytes.writeUInt32BE(crc32Be(bytes.subarray(start + 9, bytes.length - 4)), bytes.length - 4);
    assert.equal(ast.probe(bytes).format.duration, duration);
    assert.equal(ast.parse(bytes).durationSeconds, 0.75);
    assert.equal(ast.probe(bytes, { seekable: false }).format.duration, "0.750000");
    assert.equal(ast.probe(bytes.subarray(0, start)).format.duration, "0.750000");
  }
});

it("discards the original container extent when slicing or concatenating media", () => {
  const doc = ast.parse(Buffer.from(fixtures.rgb, "base64"));
  const sliced = sliceMp4(doc, { durationSeconds: 0.25 });
  assert.equal(buildProbeResultFromDoc(sliced, 0).format.duration, sliced.durationSeconds.toFixed(6));
  const joined = concatMp4([doc, doc]);
  assert.equal(buildProbeResultFromDoc(joined, 0).format.duration, joined.durationSeconds.toFixed(6));
});
