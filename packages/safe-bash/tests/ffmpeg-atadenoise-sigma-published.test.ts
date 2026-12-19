import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Independent FFmpeg 5.1.4 recordings of twelve 8x6 frames at 24 fps.
const recordings = [
  {
    format: "gray", planes: 1,
    hashes: [
      "b06c5db3f9a0b9de5ef90b448f37766ccfc4544c40fae96d8f7eb01791df707e",
      "e06fb7b3faab5a7673d174e36881307b39c3fbba0632f88a1190693986e39e48"
    ]
  },
  {
    format: "yuv444p", planes: 3,
    hashes: [
      "28d2a725e51ad67c99ecf0ae29d11babf481afe836e40daed33532c168077ae8",
      "5fafa0696bbc49f1651e3c0c3427de7197914c792485c955f79b190f92b52568",
      "fcc7f0fdd392af20a202d00cedb1dc8194a7d09dbf1edcb7d100a554794d5d11",
      "20501aed6a5abb5647f738439bb00e96c9cf1a055c6f8d833125b6c11624f4fc"
    ]
  }
];

for (const { format, planes, hashes } of recordings) {
  test(`bundled atadenoise preserves default averaging and applies per-plane sigma on ${format}`, async () => {
    const noise = [0, 2, -3, 8, -1, 4, 0, -5, 2, 7, -2, 1];
    const input = Buffer.from(Array.from({ length: 12 * planes * 48 }, (_, index) => {
      const frame = Math.floor(index / (planes * 48));
      const plane = Math.floor(index / 48) % planes;
      const x = index % 8;
      const y = Math.floor(index % 48 / 8);
      return 45 + 45 * plane + (7 * x + 11 * y) % 70 + noise[(frame + plane + x % 3) % 12]!;
    }));
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      let baseline: Uint8Array | undefined;
      for (const [variant, hash] of hashes.entries()) {
        const selectedPlane = variant - 1;
        const filter = `atadenoise=s=5${variant === 0 ? "" : `:${selectedPlane}s=0.5`}`;
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format, "-video_size", "8x6",
            "-framerate", "24", "-i", "/in", "-vf", filter, "-vsync", "0", "-pix_fmt", format,
            "-f", "rawvideo", "/out"],
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const output = await readFuseFile(fs, "/out");
        assert.equal(output.length, input.length);
        assert.equal(createHash("sha256").update(output).digest("hex"), hash, filter);
        if (baseline) {
          const changes = Array<number>(planes).fill(0);
          for (const [index, value] of output.entries()) {
            if (value !== baseline[index]) changes[Math.floor(index / 48) % planes]!++;
          }
          assert.deepEqual(changes, Array.from({ length: planes }, (_, plane) =>
            plane === selectedPlane ? [126, 126, 144][plane] : 0), filter);
        } else {
          baseline = output;
        }
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally { await fs.destroy(); }
  });
}
