import assert from "node:assert/strict";
import { it } from "node:test";
import { image2Ast } from "./containers/adapters.js";

// Recorded 16x16 RGB images; decoding must not first allocate a 64x64 placeholder.
const images = {
  "jpeg": "ffd8ffdb00430006040506050406060506070706080a100a0a09090a140e0f0c1017141818171416161a1d251f1a1b231c1616202c20232627292a29191f2d302d283025282928ffdb0043010707070a080a130a0a13281a161a2828282828282828282828282828282828282828282828282828282828282828282828282828282828282828282828282828ffc00011080010001003012200021101031101ffc4001500010100000000000000000000000000000006ffc40014100100000000000000000000000000000000ffc40014010100000000000000000000000000000005ffc40014110100000000000000000000000000000000ffda000c03010002110311003f0098009027ffd9",
  "png": "89504e470d0a1a0a0000000d4948445200000010000000100802000000909168360000000970485973000003e8000003e801b57b526b0000001849444154789c637028682009318c6a28180d2587e19a34005e4f30106cdf76b00000000049454e44ae426082"
} as const;

for (const [format, hex] of Object.entries(images)) {
  for (const operation of ["parse", "probe"] as const) {
    it(`${operation} preserves ${format} dimensions without allocating a placeholder`, () => {
      const bytes = Buffer.from(hex, "hex");
      const plugin = image2Ast();
      const Native = globalThis.Uint8Array;
      const allocations: number[] = [];
      globalThis.Uint8Array = new Proxy(Native, { construct(target, args) {
        if (typeof args[0] === "number") allocations.push(args[0]);
        return Reflect.construct(target, args);
      } });
      try {
        if (operation === "parse") {
          const track = plugin.parse(bytes).tracks[0]!;
          assert.equal(track.width, 16);
          assert.equal(track.height, 16);
          assert.equal(track.decodedVideoFrames![0]!.data.byteLength, 16 * 16 * 4);
          assert.ok(track.decodedVideoFrames![0]!.data.some(value => value !== 180));
        } else {
          const stream = plugin.probe(bytes, { limits: { maxMemoryBytes: 1023 } }).streams[0]!;
          assert.equal(stream.width, 16);
          assert.equal(stream.height, 16);
        }
      } finally {
        globalThis.Uint8Array = Native;
      }
      assert.equal(allocations.includes(64 * 64 * 4), false, "unused 64x64 RGBA placeholder");
    });
  }
}

it("retains the placeholder for an undecodable image", () => {
  const track = image2Ast().parse(Uint8Array.of(0xff, 0xd8, 0xff, 0xd9)).tracks[0]!;
  assert.equal(track.width, 64);
  assert.equal(track.height, 64);
  assert.deepEqual(track.decodedVideoFrames![0]!.data, new Uint8Array(64 * 64 * 4).fill(180));
});
