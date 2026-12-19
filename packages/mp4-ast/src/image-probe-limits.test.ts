import assert from "node:assert/strict";
import { it } from "node:test";
import { image2Ast } from "./containers/adapters.js";
import { MediaBudgetTracker } from "./types.js";
import cases from "./fixtures/image-probe-limits.json" with { type: "json" };

for (const { name, inputHex, width, height } of cases) {
  it(`reads ${name} metadata without allocating decoded pixels`, () => {
    const bytes = Buffer.from(inputHex, "hex");
    const Native = globalThis.Uint8Array;
    const allocations: number[] = [];
    globalThis.Uint8Array = new Proxy(Native, { construct(target, args) {
      if (typeof args[0] === "number") allocations.push(args[0]);
      return Reflect.construct(target, args);
    } });
    try {
      const budget = new MediaBudgetTracker({ maxFrames: 0, maxPixelsPerFrame: 0 });
      const ast = image2Ast();
      const track = ast.parse(bytes, { decodeFrames: false, budget }).tracks[0]!;
      assert.equal(track.width, width);
      assert.equal(track.height, height);
      assert.equal(track.decodedVideoFrames, undefined);
      const probe = ast.probe(bytes, { budget, showFrames: true, showPackets: true });
      assert.equal(probe.streams[0]!.width, width);
      assert.equal(probe.streams[0]!.height, height);
      assert.equal(probe.frames!.length, 1);
      assert.equal(probe.packets!.length, 1);
      assert.equal(budget.getStats().decodedFrames, 0);
    } finally { globalThis.Uint8Array = Native; }
    assert.ok(!allocations.includes(width * height * 4), "allocated decoded RGBA pixels");
  });

  it(`preserves cancellation while probing ${name} metadata`, () => {
    const reason = new Error("probe cancelled");
    const budget = new class extends MediaBudgetTracker {
      override checkCpu() { throw reason; }
    }();
    assert.throws(() => image2Ast().probe(Buffer.from(inputHex, "hex"), { budget }), reason);
  });
}
