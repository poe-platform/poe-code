import assert from "node:assert/strict";
import { it } from "node:test";
import { image2Ast } from "./containers/adapters.js";
import { MediaBudgetTracker } from "./types.js";
import cases from "./fixtures/exr-pixel-format.json" with { type: "json" };

// Recorded FFprobe results matching FFmpeg n7.0.2 libavcodec/exr.c.
for (const { name, inputHex, expected } of cases) {
  it(`preserves EXR stream and frame pixel formats: ${name}`, () => {
    const probe = image2Ast().probe(Buffer.from(inputHex, "hex"), { showFrames: true });
    assert.equal(probe.streams[0]!.pix_fmt, expected.streams[0]!.pix_fmt);
    assert.equal(probe.frames![0]!.pix_fmt, expected.frames[0]!.pix_fmt);
    assert.equal(probe.streams[0]!.width, 4);
    assert.equal(probe.streams[0]!.height, 2);
  });
}

it("preserves EXR memory, CPU and cancellation checkpoints", () => {
  const bytes = Buffer.from(cases.find(({ name }) => name.startsWith("Y/"))!.inputHex, "hex");
  assert.throws(() => image2Ast().probe(bytes, { limits: { maxMemoryBytes: 1 } }), /maxMemoryBytes/);
  assert.throws(() => image2Ast().probe(bytes, { limits: { maxCpuMs: -1 } }), /maxCpuMs/);
  const reason = new Error("probe cancelled");
  const budget = new class extends MediaBudgetTracker {
    override checkCpu() { throw reason; }
  }();
  assert.throws(() => image2Ast().probe(bytes, { budget }), reason);
});
