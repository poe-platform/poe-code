import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const pixelFormat of ["gray", "yuv444p10le"]) {
  test(`bundled ffmpeg copy preserves ${pixelFormat} samples and gives fieldorder writable storage`, async () => {
    const fs = createMemoryFuseFileSystem();
    const sampleBytes = pixelFormat === "gray" ? 1 : 2;
    const planes = pixelFormat === "gray" ? 1 : 3;
    const stride = 2 * sampleBytes;
    const input = Buffer.alloc(2 * planes * 4 * stride);
    for (let i = 0; i < input.length / sampleBytes; i++) {
      if (sampleBytes === 1) input[i] = (19 + i * 13) % 256;
      else input.writeUInt16LE((19 + i * 67) % 1024, i * 2);
    }
    try {
      await writeFuseFile(fs, "/in", input);
      for (const filter of ["copy", "copy,setfield=bff,fieldorder=tff"]) {
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          args: ["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", pixelFormat, "-s", "2x4", "-r", "5", "-i", "/in",
            "-vf", filter, "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-f", "rawvideo", "/out"],
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        // Recorded writable rows from FFmpeg: the last row reads the shifted edge.
        const rows = filter === "copy" ? [0, 1, 2, 3] : [1, 2, 3, 2];
        const expected = Buffer.concat([0, 1].flatMap(frame => Array.from({ length: planes }, (_, plane) =>
          Buffer.concat(rows.map(row => {
            const start = (frame * planes * 4 + plane * 4 + row) * stride;
            return input.subarray(start, start + stride);
          })))));
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
      }
    } finally { await fs.destroy(); }
  });
}
