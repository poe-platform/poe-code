import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { vocAst } from "./containers/voc.js";
import { MediaBudgetTracker } from "./types.js";

// FFprobe 5.1.4 recordings: frame=pts,nb_samples,pkt_pos,pkt_size.
const fixtures: {
  name: string; inputHex: string;
  frames: { pts: number; pkt_pos: string; pkt_size: string; nb_samples: number }[];
}[] = JSON.parse(readFileSync(new URL("./fixtures/voc-frame-positions.json", import.meta.url), "utf8"));

for (const { name, inputHex, frames } of fixtures) {
  it(`reports physical VOC frame offsets for ${name}`, () => {
    // A borrowed input view must still report file-relative positions.
    const bytes = Buffer.concat([Buffer.alloc(13), Buffer.from(inputHex, "hex")]).subarray(13);
    const result = vocAst().probe(bytes, { showFrames: true, showPackets: true });
    assert.deepEqual(Array.from(result.frames!, ({ pts, pkt_pos, pkt_size, nb_samples }) =>
      ({ pts, pkt_pos, pkt_size, nb_samples })), frames);
    assert.deepEqual(Array.from(result.packets!, ({ pts, pos, size, duration }) =>
      ({ pts, pkt_pos: pos, pkt_size: size, nb_samples: duration })), frames);
  });
}

it("preserves bounds and cancellation while probing VOC frame positions", () => {
  const bytes = Buffer.from(fixtures.find(fixture => fixture.name === "split")!.inputHex, "hex");
  for (const limits of [
    { maxInputBytes: bytes.length - 1 }, { maxSamplesPerTrack: 2 }, { maxMemoryBytes: 1 }
  ]) {
    assert.throws(() => vocAst().probe(bytes, { showFrames: true, limits }), /Resource limit exceeded/);
  }
  assert.throws(() => vocAst().probe(bytes.subarray(0, -2)), /Truncated VOC block/);
  const budget = new MediaBudgetTracker();
  const controller = new AbortController();
  const reason = new Error("cancel VOC packet iteration");
  let checks = 0;
  budget.checkCpu = () => {
    if (++checks === 3) controller.abort(reason);
    controller.signal.throwIfAborted();
  };
  assert.throws(() => vocAst().probe(bytes, { showFrames: true, budget }), error => error === reason);
  assert.equal(checks, 3);
});
