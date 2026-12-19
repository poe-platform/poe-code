import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseMkv, probeMkv } from "./containers/mkv.js";
import { buildProbeResultFromDoc } from "./mp4.js";
import { MediaBudgetTracker } from "./types.js";

it("exposes VP9 alpha packet side data without decoding or copying alpha payloads", () => {
  const bytes = readFileSync(new URL("./fixtures/vp9-alpha.webm", import.meta.url));
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 4194304, maxInputBytes: bytes.length, maxCpuMs: 1000, maxFrames: 0 });
  const probe = probeMkv(bytes, { showPackets: true, showFrames: true, budget });
  assert.deepEqual(probe.packets?.map(({ pts, pos, size, flags, side_data_list }) => ({ pts, pos, size, flags, side_data_list })), [
    { pts: 0, pos: "502", size: "39", flags: "K__", side_data_list: [{ side_data_type: "Matroska BlockAdditional" }] },
    { pts: 500, pos: "587", size: "15", flags: "___", side_data_list: [{ side_data_type: "Matroska BlockAdditional" }] }
  ]);
  assert.deepEqual(probe.frames?.map(({ pts, width, height }) => ({ pts, width, height })), [
    { pts: 0, width: 16, height: 16 }, { pts: 500, width: 16, height: 16 }
  ]);
  assert.ok(probe.frames!.every(frame => frame.side_data_list === undefined));
  assert.equal(budget.getStats().decodedFrames, 0);
  const sample = parseMkv(bytes).tracks[0]!.samples[0]!;
  assert.equal(sample.blockAdditions!.buffer, bytes.buffer);
});

it("keeps packets without additions unchanged and emits one row per BlockMore", () => {
  const bytes = readFileSync(new URL("./fixtures/vp9-alpha.webm", import.meta.url));
  const doc = parseMkv(bytes);
  const track = doc.tracks[0]!;
  const { blockAdditions, ...sample } = track.samples[0]!;
  for (const [additions, count] of [
    [undefined, 0],
    [new Uint8Array(), 0],
    [Buffer.from([0xec, 0x80]), 0],
    [Buffer.from([0xa6, 0x80]), 0],
    [Buffer.from([0xa6, 0x82, 0xa5, 0x80]), 0],
    [Buffer.from([0xa6, 0x82, 0xa5, 0x90]), 0],
    [Buffer.concat([blockAdditions!, Buffer.from([0xec, 0x80]), blockAdditions!]), 2],
    [Buffer.from([0xa6, 0xff]), 0],
    [Buffer.from([0xa6, 0x90, 0xa5]), 0]
  ] as const) {
    const probe = buildProbeResultFromDoc({ ...doc, tracks: [{ ...track, samples: [
      { ...sample, ...(additions === undefined ? {} : { blockAdditions: additions }) }
    ] }] }, bytes.length, "in.webm", { showPackets: true });
    assert.deepEqual(probe.packets![0]!.side_data_list,
      count ? Array.from({ length: count }, () => ({ side_data_type: "Matroska BlockAdditional" })) : undefined);
  }
});

it("charges side-data rows to the packet memory budget", () => {
  const bytes = readFileSync(new URL("./fixtures/vp9-alpha.webm", import.meta.url));
  const doc = parseMkv(bytes);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 127 });
  assert.throws(() => buildProbeResultFromDoc(doc, bytes.length, "in.webm", {
    showPackets: true, budget
  }), { name: "MediaLimitExceededError" });
  assert.equal(budget.getStats().decodedFrames, 0);
});
