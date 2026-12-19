import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const [format, bytesPerPixel] of [
  ["rgb24", 3], ["rgba", 4], ["rgb48le", 6], ["rgba64le", 8]
] as const) {
  it(`bundled ffmpeg preserves packed ${format} with all-zero plane mappings`, async () => {
    const input = Buffer.from(Array.from({ length: 4 * 2 * bytesPerPixel * 3 },
      (_, index) => (index * 73 + 7) & 255));
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.raw", input);
      const errors: Uint8Array[] = [];
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
          "-video_size", "4x2", "-framerate", "4", "-i", "/in.raw",
          "-vf", "shuffleplanes=0:0:0:0", "-fps_mode", "passthrough",
          "-pix_fmt", format, "-f", "rawvideo", "/out.raw"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      assert.equal(Buffer.concat(errors).toString(), "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), input);
    } finally {
      await fs.destroy();
    }
  });
}
