import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import { Shell } from "../src/shell/index.js";

// FFmpeg 5.1.4 WASM: two frames of Y=22 U=52 V=228 survive dimension changes exactly.
for (const [width, height] of [[2, 2], [8, 6]] as const) {
  it(`bundled ffmpeg preserves planar YUV at ${width}x${height} through shell and SDK`, async () => {
    const input = Buffer.from(("16".repeat(16) + "34".repeat(4) + "e4".repeat(4)).repeat(2), "hex");
    const expected = Buffer.from(("16".repeat(width * height) +
      "34".repeat(width * height / 4) + "e4".repeat(width * height / 4)).repeat(2), "hex");
    const fs = createMemoryFuseFileSystem();
    const args = ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv420p",
      "-video_size", "4x4", "-framerate", "4", "-i", "/in", "-vf", `scale=${width}:${height}:flags=neighbor`,
      "-fps_mode", "passthrough", "-pix_fmt", "yuv420p", "-f", "rawvideo", "/out"];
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
