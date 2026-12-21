import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 RGBA8 recordings, also checked against rational range mapping.
for (const [independence, strength, sha256] of [
  [null, 1, "ad5fc8112e2d81a19aa5744d727666861b418416036fc11a6616f1f09eb6cac8"],
  [0, 0.5, "77d7a5333cc9787916a3e08873b5502f0ff08d7073fdc2dc259d2e8a3a5e38fe"],
  [0, 1, "c118d8e23e1c1e0d4087d3e91e7772b6415416162fa18aad5cba92d73cc8b97c"],
  [0.5, 0.5, "af53a85b079ecdded4f094e4d1475942aa286a252e006b6d31b985b0994cf910"],
  [0.5, 1, "0c565576937663263d8cb1f530c1ae38b6d19f6d00354b8528a601115ce4a6a7"],
  [1, 0.5, "1376d6b67204de3157f0473ef2160d4867b4d9cf17a45b7ac123c619bfe09153"],
  [1, 1, "6099c3bc2591b9b737e75e84364bb8aaed43a7b5031644291ebef1bdee759ec3"]
] as const) {
  const filter = independence === null ? "null"
    : `normalize=smoothing=0:independence=${independence}:strength=${strength}`;
  it(`bundled ${filter} matches RGB bytes and preserves alpha`, async () => {
    const width = 8, height = 6, frames = 4;
    const input = Buffer.alloc(width * height * frames * 4);
    const expected = Buffer.alloc(input.length);
    for (let t = 0; t < frames; t++) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const offset = ((t * height + y) * width + x) * 4;
      for (const [channel, low] of [16, 48, 96].entries()) {
        const value = low + (x === 0 && y === 0 ? 0 : x === width - 1 && y === height - 1
          ? 64 : 1 + (13 * x + 29 * y + 37 * t + 17 * channel) % 63);
        input[offset + channel] = value;
        const lower = low * (independence ?? 1) + 16 * (1 - (independence ?? 1));
        const upper = (low + 64) * (independence ?? 1) + 160 * (1 - (independence ?? 1));
        const outputLow = low * (1 - strength);
        const outputHigh = 256 * strength + (low + 64) * (1 - strength);
        expected[offset + channel] = independence === null ? value
          : Math.min(255, Math.floor(outputLow + (value - lower) * (outputHigh - outputLow) / (upper - lower) + 0.5));
      }
      input[offset + 3] = expected[offset + 3] = (31 * x + 11 * y + 47 * t) % 256;
    }
    assert.equal(createHash("sha256").update(expected).digest("hex"), sha256);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      const errors: Uint8Array[] = [];
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs,
        args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "8x6",
          "-framerate", "4", "-i", "/in", "-vf", filter,
          "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-bitexact", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    } finally { await fs.destroy(); }
  });
}
