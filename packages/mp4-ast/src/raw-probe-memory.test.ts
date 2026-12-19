import assert from "node:assert/strict";
import { it } from "node:test";
import { rawAudioAsts } from "./containers/raw-audio.js";
import { MediaBudgetTracker } from "./types.js";

const plugin = rawAudioAsts().find(ast => ast.id === "u8")!;
const bytes = new Uint8Array(4113).fill(128);

it("probes raw packets without allocating decoded audio", () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 0 });
  const result = plugin.probe(bytes, { showPackets: true, budget });
  assert.deepEqual(result, plugin.probe(bytes, { showPackets: true, decodeAudio: true }));
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

it("preserves explicit raw decoding and frame reports", () => {
  for (const options of [{ decodeAudio: true }, { showFrames: true }]) {
    const budget = new MediaBudgetTracker();
    const result = plugin.probe(bytes, { ...options, budget });
    assert.equal(budget.getStats().peakMemoryBytes, 4113 * 8);
    assert.throws(() => plugin.probe(bytes, { ...options, limits: { maxMemoryBytes: 24576 } }), /maxMemoryBytes/);
    assert.deepEqual(result, plugin.probe(bytes, { ...options, decodeAudio: true }));
  }
  const doc = plugin.parse(bytes);
  assert.equal(doc.tracks[0]!.decodedAudio!.channelData[0]!.length, 4113);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 0 });
  const result = plugin.probe(bytes, { showFrames: true, decodeAudio: false, budget });
  assert.equal(result.frames!.length, 2);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});
