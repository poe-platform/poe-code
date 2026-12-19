import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { probeMkv } from "./containers/mkv.js";
import { MediaBudgetTracker } from "./types.js";

// Compact Matroska fixture with recorded FFprobe frame output.
const fixture = JSON.parse(readFileSync(new URL("./fixtures/mkv-png-cover.json", import.meta.url), "utf8"));
const bytes = Buffer.from(fixture.inputHex, "hex");
const limits = { maxMemoryBytes: 1048576, maxInputBytes: 535, maxOutputBytes: 4096, maxCpuMs: 1000 };

it("reports one decoded PNG cover frame and packet at the attachment's stream index", () => {
  const budget = new MediaBudgetTracker(limits);
  const probe = probeMkv(bytes, { showFrames: true, showPackets: true, budget });
  assert.deepEqual(probe.frames?.filter(frame => frame.stream_index === 3).map(({ stream_index, width, height, pix_fmt }) =>
    ({ stream_index, width, height, pix_fmt })), fixture.frames);
  const cover = probe.streams[3]!;
  assert.equal(cover.codec_type, "video");
  assert.equal(cover.codec_name, "png");
  assert.equal(cover.disposition?.attached_pic, 1);
  assert.equal(cover.nb_read_frames, "1");
  assert.equal(cover.nb_read_packets, "1");
  assert.deepEqual(cover.tags, { filename: "cover.png", mimetype: "image/png", title: "Sample 1" });
  assert.deepEqual(probe.packets?.map(packet => packet.stream_index), [3, 0]);
  assert.equal(budget.getStats().decodedFrames, 1);
});

it("does not decode PNG covers for metadata-only requests", () => {
  const budget = new MediaBudgetTracker({ ...limits, maxFrames: 0, maxPixelsPerFrame: 0 });
  const probe = probeMkv(bytes, { budget });
  assert.equal(probe.streams[3]?.tags?.filename, "cover.png");
  assert.equal(budget.getStats().decodedFrames, 0);
  assert.equal(probe.frames, undefined);
});

for (const extra of [{ maxFrames: 0 }, { maxPixelsPerFrame: 1 }, { maxMemoryBytes: 7 }, { maxStreams: 3 }]) {
  it(`admits PNG covers against ${Object.keys(extra)[0]} before decoding`, () => {
    assert.throws(() => probeMkv(bytes, { showFrames: true, limits: { ...limits, ...extra } }),
      new RegExp(Object.keys(extra)[0]!));
  });
}
