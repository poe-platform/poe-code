import assert from "node:assert/strict";
import { it } from "node:test";
import { image2Ast } from "./containers/adapters.js";
import { MediaBudgetTracker } from "./types.js";
import cases from "./fixtures/exr-uint.json" with { type: "json" };

// Recorded FFprobe WASM 5.1.4 results, matching FFmpeg n7.0.2 exr.c.
for (const { name, inputHex, expected } of cases) {
  it(`reports EXR channel types in stream and frame pixel formats: ${name}`, () => {
    const probe = image2Ast().probe(Buffer.from(inputHex, "hex"), { showFrames: true });
    assert.equal(probe.streams[0]!.pix_fmt, expected.streams[0]!.pix_fmt);
    assert.equal(probe.frames![0]!.pix_fmt, expected.frames[0]!.pix_fmt);
    assert.equal(probe.streams[0]!.width, 4);
    assert.equal(probe.streams[0]!.height, 2);
  });
}

it("keeps EXR memory, CPU and inherited cancellation checkpoints", () => {
  const bytes = Buffer.from(cases[0]!.inputHex, "hex");
  assert.throws(() => image2Ast().probe(bytes, { limits: { maxMemoryBytes: 607 } }), /maxMemoryBytes/);
  assert.throws(() => image2Ast().probe(bytes, { limits: { maxCpuMs: -1 } }), /maxCpuMs/);
  const reason = new Error("probe cancelled");
  const budget = new class extends MediaBudgetTracker {
    override checkCpu() { throw reason; }
  }();
  assert.throws(() => image2Ast().probe(bytes, { budget }), reason);
});
