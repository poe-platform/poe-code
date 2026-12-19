import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import { Shell } from "../src/shell/index.js";

// Mapping the only grayscale plane to itself must preserve all three frames byte-for-byte.
for (const [format, size, hex] of [
  ["gray", "4x2", "075099e22b74bd0662abf43d86cf1861bd064f98e12a73bc"],
  ["gray16le", "4x2", "07003e247548ac6ce3901ab551d988fd2c2d63519a75d19908be3fe27606ad2a515a887ebfa2f6c62deb640f9b33d257"],
  ["gray8", "5x3", "00017f80feff030507090b0d0f111317191d1f25292b2f353b3d4347494f53596165676b6d717f83898b95979d"],
  ["gray16be", "5x1", "000100ff01007fff8000fffeffff12345678abcd1357246800028001ff01"]
] as const) {
  it(`bundled shuffleplanes preserves three ${format} frames at ${size}`, async () => {
    const input = Buffer.from(hex, "hex");
    const fs = createMemoryFuseFileSystem();
    const args = ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
      "-video_size", size, "-framerate", "4", "-i", "/in", "-vf", "shuffleplanes=0:0:0:0",
      "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"];
    try {
      await writeFuseFile(fs, "/in", input);
      const shell = new Shell({ fs }).use(ffmpegCommands());
      const result = await shell.exec(`ffmpeg ${args.join(" ")}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
      if (format === "gray16le") {
        let stderr = "";
        const sdk = await createFfmpegCommand().execute({
          command: "ffmpeg", args: [...args.slice(0, -1), "/sdk"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(sdk.exitCode, 0, stderr);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/sdk")), input);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await fs.destroy();
    }
  });
}
