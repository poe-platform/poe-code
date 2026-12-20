import assert from "node:assert/strict";
import { it } from "node:test";
import { encodeImage } from "@poe-code/image-ast/portable";
import { runSipsCli } from "../../src/commands/sips/index.js";

it("reuses TIFF storage through the published sips SDK", async () => {
  const files = new Map([["/photo.tiff", encodeImage({
    width: 1, height: 1, channels: 3, data: Uint8Array.of(255, 0, 0, 255),
    format: "tiff", depth: "uchar", space: "srgb", density: 72, hasAlpha: false
  }, { format: "tiff" }).data]]);
  let size: number | undefined;
  for (const value of ["first", "final"]) {
    const result = await runSipsCli(["-s", "artist", value, "/photo.tiff"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const bytes = files.get("/photo.tiff")!;
    size ??= bytes.length;
    assert.equal(bytes.length, size);
    assert.equal((await runSipsCli(["-g", "artist", "/photo.tiff"], files)).stdout, `/photo.tiff\n  artist: ${value}\n`);
  }
});
