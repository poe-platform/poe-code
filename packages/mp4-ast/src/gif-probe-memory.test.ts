import assert from "node:assert/strict";
import { it } from "node:test";
import { gifAst } from "./containers/adapters.js";

const gif = Buffer.from("47494638396104000400f00000ff000000000021ff0b4e45545343415045322e30030100000021f904000a0000002c0000000004000400000204848f09050021f904005a0000002c0000000004000400800080000000000204848f09050021f904000a0000002c0000000004000400800000ff0000000204848f0905003b", "hex");

for (const count of [3, 6, 12]) {
  const bytes = new Uint8Array(Buffer.concat([
    gif.subarray(0, 38), ...Array(count / 3).fill(gif.subarray(38, -1)), gif.subarray(-1)
  ]));
  for (const showFrames of [false, true]) {
    it(`probes ${count} GIF frames with showFrames=${showFrames} without allocating pixels`, () => {
      const ast = gifAst();
      const expected = ast.probe(bytes, { showFrames, showPackets: true });
      const Native = globalThis.Uint8Array;
      try {
        globalThis.Uint8Array = new Proxy(Native, { construct(target, args) {
          if (typeof args[0] === "number") assert.ok(args[0] < 64, `unexpected pixel allocation: ${args[0]} bytes`);
          return Reflect.construct(target, args);
        } });
        assert.deepEqual(ast.probe(bytes, { showFrames, showPackets: true }), expected);
      } finally { globalThis.Uint8Array = Native; }
      assert.equal(expected.streams[0]!.nb_frames, String(count));
      assert.equal(expected.streams[0]!.bit_rate, undefined);
      assert.equal(expected.format.bit_rate, count === 3 ? "916" : count === 6 ? "775" : "704");
      if (showFrames) assert.deepEqual(expected.frames!.map(frame => [frame.pts, frame.duration, frame.width, frame.height]),
        Array.from({ length: count }, (_, index) => [Math.floor(index / 3) * 110 + [0, 10, 100][index % 3]!, [10, 90, 10][index % 3], 4, 4]));
    });
  }
}

it("honors decodeFrames=false for GIF parsing while retaining packet timing", () => {
  const ast = gifAst();
  const decoded = ast.parse(gif), metadata = ast.parse(gif, { decodeFrames: false });
  assert.equal(metadata.tracks[0]!.decodedVideoFrames, undefined);
  assert.deepEqual(metadata.tracks[0]!.samples, decoded.tracks[0]!.samples);
  assert.equal(metadata.durationSeconds, decoded.durationSeconds);
});
