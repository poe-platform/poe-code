import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const [format, black] of [["yuv420p10le", 64], ["gray16le", 0]] as const) {
  it(`bundled blackdetect distinguishes adjacent ${format} luma samples`, async () => {
    const samples = [black, black + 1, black].flatMap(value =>
      format === "yuv420p10le" ? [value, value, value, value, 512, 512] : [value, value, value, value]);
    const input = Buffer.alloc(samples.length * 2);
    samples.forEach((value, i) => input.writeUInt16LE(value, i * 2));
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-hide_banner", "-nostats", "-v", "info", "-f", "rawvideo", "-pixel_format", format,
          "-video_size", "2x2", "-framerate", "4", "-i", "/in",
          "-vf", "blackdetect=d=0:pix_th=0:pic_th=1,metadata=print:file=/metadata",
          "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/metadata")),
        "frame:0    pts:0       pts_time:0\nlavfi.black_start=0\n" +
        "frame:1    pts:1       pts_time:0.25\nlavfi.black_end=0.25\n" +
        "frame:2    pts:2       pts_time:0.5\nlavfi.black_start=0.5\n");
      assert.ok(stderr.includes("black_start:0 black_end:0.25 black_duration:0.25"), stderr);
      assert.ok(stderr.includes("black_start:0.5 black_end:0.5 black_duration:0"), stderr);
    } finally {
      await fs.destroy();
    }
  });
}
