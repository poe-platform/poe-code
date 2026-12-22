import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings for masks 1/2/8, independently checked with weights
// 1/2/4/1, ties-to-even rounding, repeated initial history and oldest-frame copies.
// The same byte model supplies the full-plane controls (mask 15).
for (const [size, planes, expected] of [
  [8, 1, "37f9c3a2303278b5735c5c9a8bfe47698fed43f2212944b245eed4c36eff461e"],
  [8, 2, "272fba16496a21eb6d6c82d0f8b863a3e9ccaeb69e4bf864267e79aef39d807f"],
  [8, 8, "657fdab993205879e3cbd5422f0a5acd1d9fbb8029075eef9b9e4ead2b850ef3"],
  [8, 15, "50f8fcd1c962ef56a57e6020a8ac3f078e9ef700327b7cdeb7c52ba878ef9ede"],
  [16, 1, "23cee546a0f1b9eec30e5d25c9a0f96517d5939136d4d574e212fb2ee0c1a982"],
  [16, 2, "d44e6144086dd3ab7e1bb91a43232c2207c9ea1b1e9ae632fc4a46e099f42eb4"],
  [16, 8, "8f6c77555e63abdc3a21bbd5cf71ba5abf8b2b986e7a5718b40ed0539acfd3b1"],
  [16, 15, "fd853e464bfc7f0b588b284d6a93c103fe21e9e2bfc8abc7da6b0ee32b16a626"]
] as const) {
  it(`bundled tmix independently selects GBRAP planes=${planes}, ${size}x${size}`, async t => {
    const planeSize = size * size;
    const input = Buffer.from(Array.from({ length: planeSize * 4 * 6 }, (_, offset) => {
      const i = offset % planeSize;
      const p = Math.floor(offset / planeSize) % 4;
      const frame = Math.floor(offset / (planeSize * 4));
      return (11 + 37 * i + 43 * p + 17 * frame + 131 * frame * i + 107 * p * frame) % 256;
    }));
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let reserved = 0;
    let peak = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gbrap",
        "-video_size", `${size}x${size}`, "-framerate", "6", "-i", "/in",
        "-vf", `tmix=frames=4:weights=1|2|4|1:planes=${planes}`, "-fps_mode", "passthrough",
        "-pix_fmt", "gbrap", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, input.length);
    assert.equal(createHash("sha256").update(output).digest("hex"), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.ok(peak > input.length);
    assert.equal(reserved, 0);
  });
}
