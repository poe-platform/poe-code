import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg configures the fps output time base before select/trim can discard frames.
// setpts clears the frame rate but preserves that configured time base.
for (const [rate, filter, retained] of [
  ["30000/1001", "fps=fps=5,select=0", []],
  ["30000/1001", "fps=fps=5,trim=end_frame=0", []],
  ["30000/1001", "fps=fps=5,trim=start_frame=1:end_frame=5,setpts=PTS-STARTPTS", []],
  ["4", "fps=fps=5,select=0", []],
  ["4", "fps=fps=5,trim=end_frame=0", []],
  ["30000/1001", "fps=fps=5,select=1", [2]],
  ["30000/1001", "fps=fps=5,trim=end_frame=1", [2]],
  ["30000/1001", "fps=fps=5,trim=start_frame=0:end_frame=5,setpts=PTS-STARTPTS", [2]]
] as const) {
  test(`bundled ffmpeg retains the fps clock at ${rate}: ${filter}`, async t => {
    const input = Buffer.from(Array.from({ length: 7 }, (_, n) =>
      [10 + 17 * n, 20 + 17 * n, 30 + 17 * n, 40 + 17 * n]).flat());
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    const errors: Uint8Array[] = [];
    const result = await createFfmpegCommand().execute({ command: "ffmpeg", fs,
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "2x2",
        "-framerate", rate, "-i", "/in", "-vf", filter, "-fps_mode", "passthrough",
        "-pix_fmt", "gray", "-f", "framehash", "/out"],
      cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(bytes.slice()); } }
    });
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    const lines = Buffer.from(await readFuseFile(fs, "/out")).toString().trim().split("\n");
    assert.equal(lines.find(line => line.startsWith("#tb 0:")), "#tb 0: 1/5");
    const packets = lines.filter(line => !line.startsWith("#"))
      .map(line => line.split(",").map(field => field.trim()));
    assert.deepEqual(packets, retained.map((frame, index) => [
      "0", String(index), String(index), "1", "4",
      createHash("sha256").update(input.subarray(frame * 4, frame * 4 + 4)).digest("hex")
    ]));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}
