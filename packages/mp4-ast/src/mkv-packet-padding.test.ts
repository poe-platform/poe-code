import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseMkv, probeMkv } from "./containers/mkv.js";
import { buildProbeResultFromDoc } from "./mp4.js";
import { MediaBudgetTracker } from "./types.js";

// Recorded FFprobe 5.1.4 packet rows; OpusHead pre-skip is not packet side data in Matroska.
for (const [file, count, padding] of [
  ["opus-delay.webm", 51, 648],
  ["opus-padding-mono.webm", 51, 648],
  ["opus-padding-surround.webm", 51, 648],
  ["opus-remux.mkv", 38, 168]
] as const) {
  it(`reports final packet padding for ${file} within bounded probe limits`, () => {
    const bytes = readFileSync(new URL(`./fixtures/${file}`, import.meta.url));
    const budget = new MediaBudgetTracker({
      maxMemoryBytes: 8388608, maxInputBytes: bytes.length, maxOutputBytes: 65536, maxCpuMs: 1000, maxFrames: 0
    });
    const probe = probeMkv(bytes, { showPackets: true, budget });
    const packets = probe.packets!.filter(packet => packet.codec_type === "audio");
    assert.deepEqual(packets.map(({ pts, side_data_list }) => ({ pts, side_data_list })),
      Array.from({ length: count }, (_, index) => ({
        pts: index === 0 ? -7 : index * 20 - 6,
        side_data_list: index === count - 1 ? [{ side_data_type: "Skip Samples",
          skip_samples: 0, discard_padding: padding, skip_reason: 0, discard_reason: 0 }] : undefined
      })));
    assert.equal(budget.getStats().decodedFrames, 0);
  });
}

it("converts signed padding to whole samples and retains other packet side data", () => {
  const bytes = readFileSync(new URL("./fixtures/opus-padding-mono.webm", import.meta.url));
  const doc = parseMkv(bytes, { decodeAudio: false });
  const track = doc.tracks.find(track => track.type === "audio")!;
  for (const [ns, skip, discard] of [
    [0, 0, 0], [1, 0, 0], [31250, 0, 2], [-31250, 2, 0], [-13500000, 648, 0]
  ] as const) {
    const probe = buildProbeResultFromDoc({ ...doc, tracks: [{ ...track, samples: [{
      ...track.samples[0]!, discardPaddingNs: ns,
      blockAdditions: new Uint8Array([0xa6, 0x83, 0xa5, 0x81, 0x00])
    }] }] }, bytes.length, "in.webm", { showPackets: true });
    assert.deepEqual(probe.packets![0]!.side_data_list, [
      { side_data_type: "Matroska BlockAdditional" },
      ...(ns ? [{ side_data_type: "Skip Samples", skip_samples: skip, discard_padding: discard,
        skip_reason: 0, discard_reason: 0 }] : [])
    ]);
  }
});

it("charges padding side data to the packet memory budget", () => {
  const bytes = readFileSync(new URL("./fixtures/opus-remux.mkv", import.meta.url));
  const doc = parseMkv(bytes, { decodeAudio: false });
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 127 });
  assert.throws(() => buildProbeResultFromDoc(doc, bytes.length, "in.mkv", {
    showPackets: true, budget
  }), { name: "MediaLimitExceededError" });
});
