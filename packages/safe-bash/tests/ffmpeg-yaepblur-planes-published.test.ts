import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-yaepblur-planes.json" with { type: "json" };

// FFmpeg 7.0.2: four 8x8 YUVA444P frames, clipped radius-one windows,
// sigma 128, and a mask selecting U, V and alpha while preserving luma.
for (const filter of ["null", "yaepblur=r=1:s=128:p=14", "yaepblur=radius=1:sigma=128:planes=14"]) {
  test(`bundled ${filter} preserves recorded YUVA444P samples`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(reference.input, "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let reserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuva444p",
        "-video_size", "8x8", "-framerate", "4", "-i", "/in", "-filter_complex", `[0:v]${filter}[v]`,
        "-map", "[v]", "-fps_mode", "passthrough", "-pix_fmt", "yuva444p", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 1024);
    assert.equal(output.toString("hex"), filter === "null" ? reference.input : reference.expected);
    for (let frame = 0; frame < 4; frame++) {
      assert.deepEqual(output.subarray(frame * 256, frame * 256 + 64), input.subarray(frame * 256, frame * 256 + 64));
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.equal(reserved, 0);
  });
}
