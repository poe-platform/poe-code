import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseMpegTs, probeMpegTs } from "./containers/mpegts.js";
import { createSyntheticMp4, parseMp4, serializeMpegTs } from "./index.js";

for (const name of ["mpegts-mpeg2", "mpegts-mpeg2-reordered"]) {
  const fixture = JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8"));
  const bytes = Buffer.from(fixture.input, "base64");

  it(`${name}: retains stream dimensions, original PES clocks, positions and packet bytes`, () => {
    const probe = probeMpegTs(bytes, { showPackets: true });
    assert.deepEqual(probe.streams.map(({ codec_name, width, height, time_base }) =>
      ({ codec_name, width, height, time_base })), fixture.streams);
    const track = parseMpegTs(bytes).tracks[0]!;
    assert.deepEqual(probe.packets?.map(({ pts, dts, duration, size, pos }, index) => ({
      pts, dts, duration, size, pos,
      flags: track.samples[index]!.isKeyframe ? "K__" : "___",
      data_hash: `SHA256:${createHash("sha256").update(track.samples[index]!.data).digest("hex")}`
    })), fixture.packets);
  });

  it(`${name}: uses the sequence frame rate when the stream has only one packet`, () => {
    const probe = probeMpegTs(bytes.subarray(0, 1504), { showPackets: true });
    assert.equal(probe.packets?.length, 1);
    assert.equal(probe.packets[0]!.duration, fixture.packets[0].duration);
  });
}

it("keeps H.264 and AAC tracks when demuxing MPEG-TS", () => {
  const input = parseMp4(createSyntheticMp4({ width: 32, height: 32, frameCount: 2, includeAudio: true }));
  const parsed = parseMpegTs(serializeMpegTs(input));
  assert.deepEqual(parsed.tracks.map(track => track.codecDescriptions[0]!.codecName), ["h264", "aac"]);
  assert.ok(parsed.tracks.every(track => track.samples.length > 0));
});
