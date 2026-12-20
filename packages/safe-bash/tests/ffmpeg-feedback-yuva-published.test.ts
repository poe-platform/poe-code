import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const filter of ["null", "hflip"]) {
  it(`bundled ffmpeg retains YUVA444 color and alpha through feedback ${filter}`, async () => {
    const input = Buffer.from(Array.from({ length: 512 }, (_, i) =>
      (7 * (i % 8) + 11 * (Math.floor(i / 8) % 8) + 19 * Math.floor(i / 256) + 47 * (Math.floor(i / 64) % 4)) % 256));
    const expected = Buffer.from(input);
    if (filter === "hflip") {
      for (let plane = 0; plane < 8; plane++) for (let y = 2; y < 6; y++) {
        expected.subarray(plane * 64 + y * 8 + 2, plane * 64 + y * 8 + 6).reverse();
      }
    }
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      const errors: Uint8Array[] = [];
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuva444p",
          "-video_size", "8x8", "-framerate", "4", "-i", "/in", "-filter_complex",
          `[0:v][loop]feedback=x=2:y=2:w=4:h=4[out][crop];[crop]${filter}[loop]`,
          "-map", "[out]", "-fps_mode", "passthrough", "-pix_fmt", "yuva444p", "-bitexact", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally { await fs.destroy(); }
  });
}
