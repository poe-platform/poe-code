import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 results: a PPM source yields one frame even with -frames:v 2.
for (const [width, height, frames] of [[16, 16, 1], [32, 32, 1], [32, 32, 2]] as const) {
  test(`bundled movie reads ${width}x${height} PPM without -i (limit ${frames})`, async t => {
    const pixels = Buffer.from("1450b4".repeat(width * height), "hex");
    const input = Buffer.concat([Buffer.from(`P6\n${width} ${height}\n255\n`), pixels]);
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/picture.ppm", input);
    let stderr = "";
    let reserved = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-filter_complex", "movie=/picture.ppm[v]", "-map", "[v]", "-bitexact",
        "-frames:v", String(frames), "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), pixels);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/picture.ppm")), input);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
