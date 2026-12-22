import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 default-CPU recordings, including both frames and all Y/U/V bytes.
// Horizontal, vertical, and checker patterns at 8x8, 16x16, and 24x24.
const references = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-scale-chroma-kernels.json.gz", import.meta.url
))).toString()) as {
  name: string; size: string; format: string; kernel: string; input: string; expected: string;
}[];

for (const reference of references) {
  test(`bundled FFmpeg applies unchanged-size chroma kernels: ${reference.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(reference.input, "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let reserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
        "-video_size", reference.size, "-framerate", "4", "-i", "/in",
        "-vf", `scale=iw:ih:flags=${reference.kernel}`, "-fps_mode", "passthrough",
        "-pix_fmt", reference.format, "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), reference.expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.equal(reserved, 0);
  });
}
