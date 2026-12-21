import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 standalone maps for gray 8x6, 2x2 blocks, seed 42.
// Checking each direction separately prevents an identity filter passing the round trip.
for (const [mode, forward, inverse] of [
  ["horizontal", "04050607020300010c0d0e0f0a0b080914151617121310111c1d1e1f1a1b181924252627222320212c2d2e2f2a2b2829",
    "06070405000102030e0f0c0d08090a0b16171415101112131e1f1c1d18191a1b26272425202122232e2f2c2d28292a2b"],
  ["vertical", "101112131415161718191a1b1c1d1e1f000102030405060708090a0b0c0d0e0f202122232425262728292a2b2c2d2e2f",
    "101112131415161718191a1b1c1d1e1f000102030405060708090a0b0c0d0e0f202122232425262728292a2b2c2d2e2f"],
  ["block", "24251617141504052c2d1e1f1c1d0c0d02030607202110110a0b0e0f28291819000126271213222308092e2f1a1b2a2b",
    "2021101106071213282918190e0f1a1b16172425040502031e1f2c2d0c0d0a0b14152627000122231c1d2e2f08092a2b"]
] as const) {
  it(`bundled ffmpeg shuffles and reconstructs ${mode} pixels across four frames`, async () => {
    const input = Buffer.from(Array.from({ length: 192 }, (_, i) =>
      (13 * (i % 8) + 29 * (Math.floor(i / 8) % 6) + 37 * Math.floor(i / 48)) % 256));
    const filter = `shufflepixels=mode=${mode}:width=2:height=2:seed=42`;
    for (const [filters, map] of [
      [`${filter}:direction=forward`, forward],
      [`${filter}:direction=inverse`, inverse],
      [`${filter}:direction=forward,${filter}:direction=inverse`, undefined]
    ] as const) {
      const fs = createMemoryFuseFileSystem();
      const errors: Uint8Array[] = [];
      try {
        await writeFuseFile(fs, "/in.raw", input);
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray",
            "-video_size", "8x6", "-framerate", "4", "-i", "/in.raw", "-vf", filters,
            "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out.raw"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { errors.push(bytes.slice()); } }
        });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        assert.equal(Buffer.concat(errors).toString(), "");
        const indices = map === undefined ? undefined : Buffer.from(map, "hex");
        const expected = indices ? Buffer.from(Array.from(input, (_, i) => input[Math.floor(i / 48) * 48 + indices[i % 48]!]!)) : input;
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), expected);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), input);
      } finally {
        await fs.destroy();
      }
    }
  });
}
