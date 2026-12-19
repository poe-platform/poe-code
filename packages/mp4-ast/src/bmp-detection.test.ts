import assert from "node:assert/strict";
import { it } from "node:test";
import { allMediaAsts, createMediaAstRegistry, image2Ast } from "./containers/adapters.js";

// 7x5 uncompressed 24-bit BMP, independently verified with FFmpeg 5.1.4.
const bmp = Buffer.from("Qk2uAAAAAAAAADYAAAAoAAAABwAAAAUAAAABABgAAAAAAHgAAAAAAAAAAAAAAAAAAAAAAAAADy5NbIuqyegHJkVkg6LB4P8ePVx7mrnY9xY1VHOSsdDvDi1Ma4qpyOcGJURjgqHA3/4dPFt6mbjX9hU0U3KRsM/uDSxLaomox+YFJENigaC/3v0cO1p5mLfW9RQzUnGQr87tDCtKaYinxuUEI0JhgJ++3fwbOll4", "base64");

for (const filename of [undefined, "a.bin", "a.bmp"]) {
  it(`detects BMP content with filename ${filename}`, () => {
    const plugin = createMediaAstRegistry(allMediaAsts()).detect(bmp, filename);
    assert.equal(plugin?.id, "image2");
    const result = plugin!.probe(bmp, { showFrames: true });
    assert.equal(result.streams[0]!.codec_name, "bmp");
    for (const record of [result.streams[0]!, result.frames![0]!]) {
      assert.equal(record.width, 7);
      assert.equal(record.height, 5);
    }
  });
}

it("requires the BMP signature and minimum header without reading image data", () => {
  const plugin = image2Ast();
  for (const length of [0, 1, 2, 14, 25]) {
    assert.equal(plugin.detect(bmp.subarray(0, length)), false);
  }
  assert.equal(plugin.detect(bmp.subarray(0, 26)), true);
  assert.equal(plugin.detect(new Uint8Array(26)), false);
  assert.equal(plugin.detect(bmp.subarray(1)), false);
});

it("preserves explicit format selection over BMP content", () => {
  assert.equal(createMediaAstRegistry(allMediaAsts()).detect(bmp, "a.bin", "wav")?.id, "wav");
});
