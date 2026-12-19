import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import { Shell } from "../src/shell/index.js";

// FFmpeg 5.1.4 WASM: two 4x4 frames of 0x6543 remain byte-exact after neighbor scaling.
for (const format of ["gray16le", "gray16be"]) {
  for (const [width, height] of [[2, 2], [8, 6]] as const) {
    it(`bundled ffmpeg preserves ${format} in ${width}x${height} frames through shell and SDK`, async () => {
      const sample = format === "gray16le" ? "4365" : "6543";
      const input = Buffer.from(sample.repeat(32), "hex");
      const expected = Buffer.from(sample.repeat(2 * width * height), "hex");
      const fs = createMemoryFuseFileSystem();
      const args = ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
        "-video_size", "4x4", "-framerate", "4", "-i", "/in", "-vf", `scale=${width}:${height}:flags=neighbor`,
        "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"];
      try {
        await writeFuseFile(fs, "/in", input);
        const shell = new Shell({ fs });
        shell.use(ffmpegCommands());
        const result = await shell.exec(`ffmpeg ${args.join(" ")}`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
        let stderr = "";
        const sdk = await createFfmpegCommand().execute({
          command: "ffmpeg", args: [...args.slice(0, -1), "/sdk"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(sdk.exitCode, 0, stderr);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/sdk")), expected);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      } finally {
        await fs.destroy();
      }
    });
  }
}
