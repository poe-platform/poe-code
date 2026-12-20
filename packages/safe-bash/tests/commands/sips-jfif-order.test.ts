import assert from "node:assert/strict";
import { it } from "node:test";
import { encodeImage, readImageMetadata } from "@poe-code/image-ast/portable";
import { runSipsCli } from "../../src/commands/sips/index.js";

it("preserves leading JFIF metadata through the published sips SDK", async () => {
  const input = encodeImage({
    width: 1, height: 1, channels: 3, data: Uint8Array.of(255, 0, 0, 255),
    format: "jpeg", depth: "uchar", space: "srgb", density: 72, hasAlpha: false
  }, { format: "jpeg" }).data;
  assert.deepEqual(input.subarray(0, 11), Uint8Array.of(255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 0));
  const files = new Map([["/photo.jpg", input]]);
  for (const args of [["-s", "dpiWidth", "300"], ["-s", "dpiHeight", "150"]]) {
    const result = await runSipsCli([...args, "/photo.jpg"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/photo.jpg")!.subarray(0, 13), input.subarray(0, 13));
  }
  assert.deepEqual(readImageMetadata(files.get("/photo.jpg")!).resolution, { x: 300, y: 150, unit: "inch" });
});
