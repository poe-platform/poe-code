import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseMkv, probeMkv } from "./containers/mkv.js";
import { MediaBudgetTracker } from "./types.js";

// Recorded FFprobe 5.1.4 results, with the third packet flag from FFprobe 7.
it("uses ReferenceBlock for VP9 alpha packet and frame key flags", () => {
  const bytes = readFileSync(new URL("./fixtures/vp9-alpha.webm", import.meta.url));
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 4194304, maxCpuMs: 1000 });
  const probe = probeMkv(bytes, { showFrames: true, showPackets: true, budget });
  assert.deepEqual(probe.packets?.map(({ pts, pos, size, flags }) => ({ pts, pos, size, flags })), [
    { pts: 0, pos: "502", size: "39", flags: "K__" },
    { pts: 500, pos: "587", size: "15", flags: "___" }
  ]);
  assert.deepEqual(probe.frames?.map(({ pts, key_frame, width, height }) => ({ pts, key_frame, width, height })), [
    { pts: 0, key_frame: 1, width: 16, height: 16 },
    { pts: 500, key_frame: 0, width: 16, height: 16 }
  ]);
  const track = parseMkv(bytes).tracks[0]!;
  assert.deepEqual(track.samples.map(sample => sample.isKeyframe), [true, false]);
  assert.deepEqual(track.samples.map(sample => sample.blockAdditions?.byteLength), [35, 22]);
  assert.equal(track.codecDescriptions[0]!.alphaMode, 1);
  assert.equal(budget.getStats().decodedFrames, 0);
});

it("keeps SimpleBlock key bits independent of BlockGroup references", () => {
  const bytes = readFileSync(new URL("./fixtures/mkv-keyframes.webm", import.meta.url));
  assert.deepEqual(parseMkv(bytes).tracks[0]!.samples.map(sample => sample.isKeyframe), [true, false, true, false, true, false, true, false]);
});

it("treats zero and forward ReferenceBlock values as dependencies", () => {
  const bytes = readFileSync(new URL("./fixtures/vp9-alpha.webm", import.meta.url));
  const reference = bytes.indexOf(Buffer.from([0xfb, 0x82, 0xfe, 0x0c]));
  assert.ok(reference > 0);
  for (const offset of [0, 500]) {
    bytes.writeInt16BE(offset, reference + 2);
    assert.deepEqual(parseMkv(bytes).tracks[0]!.samples.map(sample => sample.isKeyframe), [true, false]);
  }
});
