import assert from "node:assert/strict";
import { it } from "node:test";
import { image2Ast } from "./containers/adapters.js";
import { MediaBudgetTracker } from "./types.js";
import images from "./fixtures/image-probe.json" with { type: "json" };

for (const [format, hex] of Object.entries(images)) {
  it(`probes ${format} without decoding pixels below the raster memory limit`, () => {
    const bytes = Buffer.from(hex, "hex");
    const Native = globalThis.Uint8Array;
    const allocations: number[] = [];
    globalThis.Uint8Array = new Proxy(Native, { construct(target, args) {
      if (typeof args[0] === "number") allocations.push(args[0]);
      return Reflect.construct(target, args);
    } });
    try {
      const result = image2Ast().probe(bytes, {
        limits: { maxMemoryBytes: 25599 }, showFrames: true, showPackets: true
      });
      assert.equal(result.streams[0]!.width, 80);
      assert.equal(result.streams[0]!.height, 80);
      assert.equal(result.streams[0]!.codec_name, format === "jpeg" ? "mjpeg" : "png");
      assert.equal(result.streams[0]!.pix_fmt, format === "jpeg" ? "yuvj420p" : "rgb24");
      assert.equal(result.frames!.length, 1);
      assert.equal(result.frames![0]!.width, 80);
      assert.equal(result.packets!.length, 1);
      assert.equal(result.packets![0]!.size, String(bytes.length));
    } finally {
      globalThis.Uint8Array = Native;
    }
    assert.ok(!allocations.includes(80 * 80 * 4), "probe allocated decoded RGBA pixels");
  });

  it(`keeps ${format} decoding available when frames are requested`, () => {
    const track = image2Ast().parse(Buffer.from(hex, "hex")).tracks[0]!;
    assert.equal(track.decodedVideoFrames![0]!.data.length, 80 * 80 * 4);
    assert.ok(image2Ast().parse(Buffer.from(hex, "hex"), { decodeFrames: false })
      .tracks[0]!.decodedVideoFrames === undefined);
  });

  it(`honors inherited checkpoints and CPU limits while probing ${format}`, () => {
    const bytes = Buffer.from(hex, "hex");
    const reason = new Error("probe stopped");
    const stopped = new class extends MediaBudgetTracker {
      override checkCpu() { throw reason; }
    }();
    assert.throws(() => image2Ast().probe(bytes, { budget: stopped }), reason);
    const budget = new MediaBudgetTracker({ maxCpuMs: -1 });
    assert.throws(() => image2Ast().probe(bytes, { budget }), /maxCpuMs/);
  });
}

it("does not allocate fallback pixels for a malformed JPEG metadata probe", () => {
  const track = image2Ast().parse(Uint8Array.of(0xff, 0xd8, 0xff, 0xd9), { decodeFrames: false }).tracks[0]!;
  assert.equal(track.width, 64);
  assert.ok(track.decodedVideoFrames === undefined);
});
